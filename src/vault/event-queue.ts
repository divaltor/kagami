export * as EventQueue from "@/vault/event-queue";

const DEBOUNCE_MS = 250;

export type Event =
  | { readonly kind: "upsert"; readonly path: string }
  | { readonly kind: "delete"; readonly path: string }
  | { readonly kind: "rename"; readonly oldPath: string; readonly newPath: string };

export type Cancel = () => void;
export type Schedule = (task: () => void, delayMs: number) => Cancel;

export class Queue {
  private readonly pending = new Map<string, Event>();
  private cancelTimer: Cancel | null = null;
  private activeFlush: Promise<void> | null = null;
  private stopped = false;

  constructor(
    private readonly process: (event: Event) => Promise<void>,
    private readonly schedule: Schedule,
  ) {}

  enqueue(event: Event): void {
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
    this.cancelPendingTimer();
    this.cancelTimer = this.schedule(() => {
      this.cancelTimer = null;
      void this.flush();
    }, DEBOUNCE_MS);
  }

  async flush(): Promise<void> {
    this.cancelPendingTimer();
    if (this.activeFlush !== null) {
      await this.activeFlush;
      if (this.pending.size === 0) return;
    }
    const batch = [...this.pending.values()];
    this.pending.clear();
    if (batch.length === 0) return;
    this.activeFlush = this.processBatch(batch);
    try {
      await this.activeFlush;
    } finally {
      this.activeFlush = null;
    }
    if (this.pending.size > 0 && !this.stopped) await this.flush();
  }

  stop(): void {
    this.stopped = true;
    this.cancelPendingTimer();
    this.pending.clear();
  }

  private async processBatch(batch: readonly Event[]): Promise<void> {
    for (const event of batch) {
      if (this.stopped) return;
      await this.process(event);
    }
  }

  private cancelPendingTimer(): void {
    this.cancelTimer?.();
    this.cancelTimer = null;
  }
}
