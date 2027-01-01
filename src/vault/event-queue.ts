export * as EventQueue from "@/vault/event-queue";

const DEBOUNCE_MS = 250;

export type Event =
  | { readonly kind: "upsert"; readonly path: string }
  | { readonly kind: "delete"; readonly path: string }
  | { readonly kind: "rename"; readonly oldPath: string; readonly newPath: string };

export type Cancel = () => void;
export type Schedule = (task: () => void, delayMs: number) => Cancel;

type State =
  | { readonly status: "idle" }
  | { readonly status: "scheduled"; readonly cancelTimer: Cancel }
  | { readonly status: "flushing"; readonly done: Promise<void> }
  | { readonly status: "stopped" };

export class Queue {
  private readonly pending = new Map<string, Event>();
  private state: State = { status: "idle" };

  constructor(
    private readonly process: (event: Event) => Promise<void>,
    private readonly schedule: Schedule,
  ) {}

  enqueue(event: Event): void {
    switch (this.state.status) {
      case "stopped":
        return;
      case "flushing":
        this.record(event);
        return;
      case "scheduled":
        this.state.cancelTimer();
        break;
      case "idle":
        break;
    }
    this.record(event);
    this.scheduleFlush();
  }

  async flush(): Promise<void> {
    switch (this.state.status) {
      case "stopped":
        return;
      case "flushing":
        await this.state.done;
        return;
      case "scheduled":
        this.state.cancelTimer();
        this.state = { status: "idle" };
        break;
      case "idle":
        break;
    }
    if (this.pending.size === 0) return;
    const done = this.drain();
    this.state = { status: "flushing", done };
    await done;
  }

  stop(): void {
    if (this.state.status === "scheduled") this.state.cancelTimer();
    this.state = { status: "stopped" };
    this.pending.clear();
  }

  private record(event: Event): void {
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
  }

  private scheduleFlush(): void {
    const cancelTimer = this.schedule(() => {
      if (this.state.status !== "scheduled") return;
      this.state = { status: "idle" };
      void this.flush();
    }, DEBOUNCE_MS);
    this.state = { status: "scheduled", cancelTimer };
  }

  private async drain(): Promise<void> {
    await Promise.resolve();
    try {
      for (let next = this.takeNext(); next !== null; next = this.takeNext()) {
        await this.process(next);
      }
    } finally {
      this.settle();
    }
  }

  private takeNext(): Event | null {
    if (this.state.status !== "flushing") return null;
    const first = this.pending.entries().next();
    if (first.done === true) return null;
    const [path, event] = first.value;
    this.pending.delete(path);
    return event;
  }

  private settle(): void {
    if (this.state.status !== "flushing") return;
    this.state = { status: "idle" };
    if (this.pending.size > 0) this.scheduleFlush();
  }
}
