// C710 display brightness (A16) is independent of the ambient light sensor (S14).
import { Brightness } from 'winix-api';
import { Device } from './device';

type Change = { on?: boolean; level?: number };
type Batch = Change & { waiters: { resolve: () => void; reject: (error: unknown) => void }[] };

function brightness(level: number): Brightness {
  if (level <= 0) {
    return Brightness.Off;
  }
  if (level <= 50) {
    return Brightness.Low;
  }
  return level < 85 ? Brightness.Medium : Brightness.High;
}

export class PanelLight {
  private pending?: Batch;
  private timer?: NodeJS.Timeout;
  private writing = false;

  constructor(
    private readonly device: Device,
    private readonly context: { winixLastLight?: number },
    private readonly update: (level: number) => void,
  ) {}

  sync(): void {
    if (this.writing || this.pending || !this.device.isReachable()) {
      return;
    }
    const level = this.device.panelBrightness();
    if (level === undefined) {
      return;
    }
    if (level > 0) {
      this.context.winixLastLight = level;
    }
    this.update(level);
  }

  read(): number {
    const level = this.device.panelBrightness();
    if (!this.device.isReachable() || level === undefined) {
      throw new Error('Winix panel brightness is unavailable');
    }
    return level;
  }

  // HomeKit can write On and Brightness together. Wait for one cloud acknowledgement.
  set(change: Change): Promise<void> {
    return new Promise((resolve, reject) => {
      this.pending ??= { waiters: [] };
      Object.assign(this.pending, change);
      this.pending.waiters.push({ resolve, reject });
      this.schedule();
    });
  }

  private schedule(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), 250);
  }

  private async flush(): Promise<void> {
    if (this.writing || !this.pending) {
      return;
    }
    this.writing = true;
    const batch = this.pending;
    this.pending = undefined;
    try {
      const current = this.read();
      const level = batch.on === false ? 0 : batch.level ?? (current || this.context.winixLastLight || 30);
      const target = brightness(level);
      if (Number(target) !== current) {
        await this.device.setPanelBrightness(target);
        if (target !== Brightness.Off) {
          this.context.winixLastLight = Number(target);
        }
      }
      batch.waiters.forEach(w => w.resolve());
    } catch (error) {
      batch.waiters.forEach(w => w.reject(error));
    } finally {
      this.writing = false;
      // Publish the snapped level after HAP has processed its original write.
      if (this.pending) {
        this.schedule();
      } else {
        setImmediate(() => this.sync());
      }
    }
  }
}
