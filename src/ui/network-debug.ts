export class NetworkDebug {
  private visible = false;
  private connection = 'offline';
  private fps = 0;
  private snapshotsPerSecond = 0;
  private receiveKbps = 0;
  private rttMs: number | null = null;
  private snapshotJitterMs: number | null = null;
  private serverTickMs = 0;
  private lastSnapshotAt: number | null = null;
  private previousSnapshotAt: number | null = null;
  private windowStartedAt = performance.now();
  private framesInWindow = 0;
  private snapshotsInWindow = 0;
  private bytesInWindow = 0;
  private lastRenderedAt = 0;

  constructor(private readonly root: HTMLElement) {
    this.root.hidden = true;
  }

  setConnection(connection: string): void {
    this.connection = connection;
    this.render(performance.now(), 0);
  }

  recordSnapshot(bytes: number, serverTickMs: number): void {
    const now = performance.now();
    if (this.previousSnapshotAt !== null) {
      const deviation = Math.abs(now - this.previousSnapshotAt - 50);
      this.snapshotJitterMs = smooth(this.snapshotJitterMs, deviation, 0.15);
    }
    this.previousSnapshotAt = now;
    this.lastSnapshotAt = now;
    this.serverTickMs = serverTickMs;
    this.snapshotsInWindow++;
    this.bytesInWindow += bytes;
  }

  recordPong(sentAt: number): void {
    const sample = performance.now() - sentAt;
    if (sample < 0 || sample > 60_000) return;
    this.rttMs = smooth(this.rttMs, sample, 0.2);
  }

  frame(now: number, bufferedAmount: number): void {
    this.framesInWindow++;
    const elapsed = now - this.windowStartedAt;
    if (elapsed >= 1_000) {
      this.fps = (this.framesInWindow * 1_000) / elapsed;
      this.snapshotsPerSecond = (this.snapshotsInWindow * 1_000) / elapsed;
      this.receiveKbps = (this.bytesInWindow * 8) / elapsed;
      this.framesInWindow = 0;
      this.snapshotsInWindow = 0;
      this.bytesInWindow = 0;
      this.windowStartedAt = now;
    }
    if (now - this.lastRenderedAt >= 200) this.render(now, bufferedAmount);
  }

  toggle(): void {
    this.visible = !this.visible;
    this.root.hidden = !this.visible;
  }

  private render(now: number, bufferedAmount: number): void {
    this.lastRenderedAt = now;
    const age = this.lastSnapshotAt === null ? null : now - this.lastSnapshotAt;
    this.root.textContent =
      `NET ${this.connection}  ·  F3 hide\n` +
      `FPS ${whole(this.fps)}  RTT ${milliseconds(this.rttMs)}  Tick ${milliseconds(this.serverTickMs)}\n` +
      `Snapshots ${this.snapshotsPerSecond.toFixed(1)}/s  age ${milliseconds(age)}  jitter ${milliseconds(this.snapshotJitterMs)}\n` +
      `Decoded ${this.receiveKbps.toFixed(1)} kb/s  send queue ${formatBytes(bufferedAmount)}`;
  }
}

function smooth(current: number | null, sample: number, weight: number): number {
  return current === null ? sample : current + (sample - current) * weight;
}

function whole(value: number): string {
  return value > 0 ? String(Math.round(value)) : '--';
}

function milliseconds(value: number | null): string {
  return value === null ? '--' : `${Math.round(value)}ms`;
}

function formatBytes(value: number): string {
  if (value < 1_024) return `${value}B`;
  return `${(value / 1_024).toFixed(1)}KB`;
}
