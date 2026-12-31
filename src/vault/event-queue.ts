import type { VaultEvent } from "@/domain/types";

export type EventProcessor = (event: VaultEvent) => Promise<void>;

export type CancelTimer = () => void;
export type ScheduleTimer = (task: () => void, delayMs: number) => CancelTimer;

export class VaultEventQueue {
  private readonly pending = new Map<string, VaultEvent>();
  private cancelTimer: CancelTimer | undefined;
  private activeFlush: Promise<void> | undefined;
  private stopped = false;

  constructor(
    private readonly processor: EventProcessor,
    private readonly scheduleTimer: ScheduleTimer,
    private readonly debounceMs = 250,
  ) {}

  enqueue(event: VaultEvent): void {
    if (this.stopped) return;
    switch (event.kind) {
      case "upsert":
      case "delete":
        this.pending.set(event.path, event);
        break;
      case "rename":
        this.pending.delete(event.oldPath);
        this.pending.set(event.oldPath, { kind: "delete", path: event.oldPath });
        this.pending.set(event.newPath, { kind: "upsert", path: event.newPath });
        break;
    }
    this.scheduleFlush();
  }

  private scheduleFlush(): void {
    this.cancelTimer?.();
    this.cancelTimer = this.scheduleTimer(() => {
      this.cancelTimer = undefined;
      void this.flush();
    }, this.debounceMs);
  }

  get pendingCount(): number {
    return this.pending.size;
  }

  async flush(): Promise<void> {
    if (this.cancelTimer !== undefined) {
      this.cancelTimer();
      this.cancelTimer = undefined;
    }
    if (this.activeFlush !== undefined) {
      await this.activeFlush;
      if (this.pending.size === 0) return;
    }
    const batch = [...this.pending.values()];
    this.pending.clear();
    if (batch.length === 0) return;

    const run = async (): Promise<void> => {
      for (const item of batch) {
        if (this.stopped) break;
        await this.processor(item);
      }
    };
    this.activeFlush = run();
    try {
      await this.activeFlush;
    } finally {
      this.activeFlush = undefined;
    }
    if (this.pending.size > 0 && !this.stopped) {
      await this.flush();
    }
  }

  stop(): void {
    this.stopped = true;
    if (this.cancelTimer !== undefined) {
      this.cancelTimer();
      this.cancelTimer = undefined;
    }
    this.pending.clear();
  }
}
