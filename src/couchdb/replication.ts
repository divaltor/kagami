import { z } from "zod";
import { DocCodec } from "@/crypto/doc-codec";
import { CouchDoc } from "@/domain/couch-doc";
import type { Pouch } from "@/storage/pouchdb";
import { CouchRemote } from "@/couchdb/remote";

export * as Replication from "@/couchdb/replication";

export type Mode = "sync" | "live" | "pull" | "push";

export interface Failure {
  readonly kind: "network" | "auth" | "crypto" | "protocol";
  readonly message: string;
  readonly cause: unknown;
}

export type Outcome =
  | { readonly status: "completed"; readonly sent: number; readonly received: number }
  | { readonly status: "started" }
  | { readonly status: "locked" }
  | { readonly status: "cancelled" }
  | { readonly status: "failed"; readonly error: Failure };

export interface Callbacks {
  readonly onPulled: (notes: readonly CouchDoc.Note[], chunkIds: readonly string[]) => void;
  readonly onProgress: (sent: number, received: number) => void;
  readonly onError: (error: Failure) => void;
}

const NETWORK_PATTERNS = [
  /\bnet::err_[a-z0-9_]+\b/iu,
  /\b(?:econnrefused|econnreset|etimedout|enotfound|ehostunreach|enetunreach|eai_again|epipe)\b/iu,
  /fetch|load failed|network|timeout|timed[\s_-]?out|offline|socket hang up/iu,
] as const;

const TRANSIENT_HTTP_STATUSES = new Set([0, 502, 503, 504, 520, 521, 522, 523, 524]);

const ErrorFields = z.looseObject({
  status: z.number().optional(),
  name: z.string().optional(),
  message: z.string().optional(),
  reason: z.string().optional(),
});

const Cause = z
  .union([
    z.instanceof(Error).transform(fromError),
    z.string().transform((message) => fromMessage(message)),
    ErrorFields.transform((fields) => classifyFields(fields, fields)),
  ])
  .catch({ kind: "protocol", message: "Unknown replication error", cause: null });

const PausedError = z.union([z.undefined().transform(() => null), z.null(), Cause]);

const LIVE_TIMEOUT_MS = 25_000;
const LIVE_BACKOFF_INITIAL_MS = 1000;
const LIVE_BACKOFF_MAX_MS = 30_000;

const ONCE = { live: false, retry: false, batch_size: 25, batches_limit: 4 };
const LIVE: PouchDB.Replication.ReplicateOptions = {
  live: true,
  retry: true,
  batch_size: 25,
  batches_limit: 4,
  heartbeat: false,
  timeout: LIVE_TIMEOUT_MS,
  back_off_function: (delay) => (delay === 0 ? LIVE_BACKOFF_INITIAL_MS : Math.min(delay * 2, LIVE_BACKOFF_MAX_MS)),
};
const BULK = { live: false, retry: false, batch_size: 50, batches_limit: 4 };

interface Handle {
  readonly cancel: () => void;
}

interface Events {
  readonly change: (direction: Direction, written: number, docs: readonly unknown[]) => void;
  readonly active: (direction: "push" | "pull") => void;
  readonly paused: (direction: "push" | "pull", error: Failure | null) => void;
  readonly complete: () => void;
  readonly error: (error: Failure) => void;
}

type Direction = "push" | "pull";

type DirectionHealth = "ok" | "failed";

type RunnerState =
  | { readonly status: "idle" }
  | { readonly status: "connecting"; readonly id: number }
  | { readonly status: "checking-lock"; readonly id: number; readonly session: CouchRemote.Session }
  | {
      readonly status: "running";
      readonly id: number;
      readonly mode: Mode;
      readonly session: CouchRemote.Session;
      readonly handle: Handle;
      readonly cancelWait: (() => void) | null;
    };

interface Run {
  readonly id: number;
  readonly mode: Mode;
  readonly local: Pouch.Database;
  readonly session: CouchRemote.Session;
  readonly callbacks: Callbacks;
}

export class Runner {
  private state: RunnerState = { status: "idle" };
  private nextRunId = 0;

  async run(
    mode: Mode,
    local: Pouch.Database,
    server: CouchRemote.Server,
    deviceId: string,
    callbacks: Callbacks,
  ): Promise<Outcome> {
    await this.stop();
    this.nextRunId += 1;
    const id = this.nextRunId;
    this.state = { status: "connecting", id };
    let session: CouchRemote.Session | null = null;
    try {
      session = await server.connect();
      return await this.proceed({ id, mode, local, session, callbacks }, deviceId);
    } catch (error) {
      if (!this.isCurrentRun(id)) return { status: "cancelled" };
      const failure = Cause.parse(error);
      const resolved = session === null ? failure : resolveFailure(session, failure);
      await this.stopRun(id);
      return { status: "failed", error: resolved };
    }
  }

  async stop(): Promise<void> {
    const state = this.state;
    this.state = { status: "idle" };
    switch (state.status) {
      case "idle":
      case "connecting": {
        return;
      }
      case "checking-lock": {
        await state.session.close();
        return;
      }
      case "running": {
        state.handle.cancel();
        state.cancelWait?.();
        await state.session.close();
      }
    }
  }

  private async stopRun(id: number): Promise<void> {
    if (this.isCurrentRun(id)) await this.stop();
  }

  private isCurrentRun(id: number): boolean {
    return this.state.status !== "idle" && this.state.id === id;
  }

  private async proceed(run: Run, deviceId: string): Promise<Outcome> {
    const { id, mode, session } = run;
    if (!this.isCurrentRun(id)) {
      await session.close();
      return { status: "cancelled" };
    }
    this.state = { status: "checking-lock", id, session };
    const checksLock = mode === "sync" || mode === "live";
    const locked = checksLock ? await CouchRemote.isLockedFor(session.pouch, deviceId) : false;
    if (!this.isCurrentRun(id)) return { status: "cancelled" };
    if (locked) {
      await this.stopRun(id);
      return { status: "locked" };
    }
    const outcome = await this.replicate(run);
    if (outcome.status !== "started") await this.stopRun(id);
    return outcome;
  }

  private async replicate(run: Run): Promise<Outcome> {
    const { id, mode, local, session } = run;
    return await new Promise<Outcome>((resolve) => {
      const handle = start(mode, local, session.pouch, this.events(run, resolve));
      const cancelWait =
        mode === "live"
          ? null
          : () => {
              resolve({ status: "cancelled" });
            };
      this.state = { status: "running", id, mode, session, handle, cancelWait };
      if (mode === "live") resolve({ status: "started" });
    });
  }

  private events(run: Run, resolve: (outcome: Outcome) => void): Events {
    const { id, mode, session, callbacks } = run;
    const health: Record<Direction, DirectionHealth> = { push: "ok", pull: "ok" };
    let sent = 0;
    let received = 0;
    const healthy = () => health.push === "ok" && health.pull === "ok";
    const recover = (direction: Direction) => {
      if (health[direction] === "ok") return;
      health[direction] = "ok";
      if (healthy()) callbacks.onProgress(sent, received);
    };
    const current = () => this.isCurrentRun(id);
    return {
      change: (direction, written, docs) => {
        if (!current()) return;
        if (direction === "push") sent = written;
        if (direction === "pull") received = written;
        health[direction] = "ok";
        if (direction === "pull") notifyPulled(docs, callbacks.onPulled);
        if (healthy()) callbacks.onProgress(sent, received);
      },
      active: (direction) => {
        if (current()) recover(direction);
      },
      paused: (direction, error) => {
        if (!current()) return;
        if (error === null) {
          recover(direction);
          return;
        }
        const resolved = resolveFailure(session, error);
        health[direction] = "failed";
        if (resolved.kind === "crypto" || resolved.kind === "auth") void this.stopRun(id);
        callbacks.onError(resolved);
      },
      complete: () => {
        if (current()) resolve({ status: "completed", sent, received });
      },
      error: (error) => {
        if (!current()) return;
        const resolved = resolveFailure(session, error);
        if (mode !== "live") {
          resolve({ status: "failed", error: resolved });
          return;
        }
        void this.stopRun(id);
        callbacks.onError(resolved);
      },
    };
  }
}

function start(mode: Mode, local: Pouch.Database, remote: Pouch.Database, events: Events): Handle {
  if (mode === "live") return startLive(local, remote, events);
  if (mode === "sync") {
    const sync = local.sync(remote, ONCE);
    void sync
      .on("change", (info) => {
        events.change(info.direction, info.change.docs_written, info.change.docs);
      })
      .on("complete", events.complete)
      .on("denied", (error) => {
        events.error(Cause.parse(error));
      })
      .on("error", (error) => {
        events.error(Cause.parse(error));
      });
    return sync;
  }
  const replication = mode === "pull" ? local.replicate.from(remote, BULK) : local.replicate.to(remote, BULK);
  void replication
    .on("change", (info) => {
      events.change(mode, info.docs_written, info.docs);
    })
    .on("complete", events.complete)
    .on("denied", (error) => {
      events.error(Cause.parse(error));
    })
    .on("error", (error) => {
      events.error(Cause.parse(error));
    });
  return replication;
}

function startLive(local: Pouch.Database, remote: Pouch.Database, events: Events): Handle {
  const push = local.replicate.to(remote, LIVE);
  const pull = local.replicate.from(remote, LIVE);
  const wire = (direction: "push" | "pull", replication: PouchDB.Replication.Replication<CouchDoc.Any>) => {
    void replication
      .on("change", (info) => {
        events.change(direction, info.docs_written, info.docs);
      })
      .on("active", () => {
        events.active(direction);
      })
      .on("paused", (error) => {
        events.paused(direction, PausedError.parse(error));
      })
      .on("denied", (error) => {
        events.error(Cause.parse(error));
      })
      .on("error", (error) => {
        events.error(Cause.parse(error));
      });
  };
  wire("push", push);
  wire("pull", pull);
  return {
    cancel: () => {
      push.cancel();
      pull.cancel();
    },
  };
}

function notifyPulled(docs: readonly unknown[], onPulled: Callbacks["onPulled"]): void {
  const notes: CouchDoc.Note[] = [];
  const chunkIds: string[] = [];
  for (const doc of docs) {
    const note = CouchDoc.NoteOrNull.parse(doc);
    if (note !== null) {
      notes.push(note);
      continue;
    }
    const chunk = CouchDoc.Chunk.safeParse(doc);
    if (chunk.success && chunk.data._id.startsWith(CouchDoc.CHUNK_PREFIX)) chunkIds.push(chunk.data._id);
  }
  if (notes.length > 0 || chunkIds.length > 0) onPulled(notes, chunkIds);
}

function resolveFailure(session: CouchRemote.Session, error: Failure): Failure {
  const cryptoError = session.takeCryptoError();
  if (cryptoError === null) return error;
  return { ...Cause.parse(cryptoError), kind: "crypto" };
}

function fromError(error: Error): Failure {
  if (error instanceof DocCodec.UnencryptedContentError || error instanceof DocCodec.UnsupportedCipherFormatError) {
    return { kind: "crypto", message: error.message, cause: error };
  }
  const fields = ErrorFields.safeParse(error);
  if (fields.success) {
    return classifyFields({ ...fields.data, message: nonEmpty(error.message) ?? fields.data.message }, error);
  }
  return fromMessage(error.message, error);
}

function classifyFields(fields: z.infer<typeof ErrorFields>, cause: unknown): Failure {
  const name = fields.name?.toLowerCase();
  if (fields.status === 401 || fields.status === 403 || name === "unauthorized" || name === "forbidden") {
    return { kind: "auth", message: "CouchDB rejected credentials (HTTP 401/403).", cause };
  }
  const message = nonEmpty(fields.message) ?? nonEmpty(fields.reason) ?? "Replication failed.";
  if (isNetworkFailure(fields.status, message)) return { kind: "network", message, cause };
  return { kind: "protocol", message, cause };
}

function fromMessage(message: string, cause: unknown = message): Failure {
  const text = message.length > 0 ? message : "Replication failed.";
  return { kind: isNetworkMessage(text) ? "network" : "protocol", message: text, cause };
}

function isNetworkFailure(status: number | undefined, message: string): boolean {
  return (status !== undefined && TRANSIENT_HTTP_STATUSES.has(status)) || isNetworkMessage(message);
}

function isNetworkMessage(message: string): boolean {
  return NETWORK_PATTERNS.some((pattern) => pattern.test(message));
}

function nonEmpty(value: string | undefined): string | undefined {
  return value !== undefined && value.length > 0 ? value : undefined;
}
