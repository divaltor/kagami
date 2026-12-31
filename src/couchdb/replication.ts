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
  | { readonly status: "failed"; readonly error: Failure };

export interface Callbacks {
  readonly onPulled: (notes: readonly CouchDoc.Note[], chunkIds: readonly string[]) => void;
  readonly onProgress: (sent: number, received: number) => void;
  readonly onError: (error: Failure) => void;
}

const Cause = z
  .union([
    z.instanceof(Error).transform(fromError),
    z.string().transform((message): Failure => ({ kind: "protocol", message, cause: message })),
    z.looseObject({ status: z.number().optional(), message: z.string().optional() }).transform(fromHttp),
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
  readonly change: (direction: "push" | "pull", written: number, docs: readonly unknown[]) => void;
  readonly active: (direction: "push" | "pull") => void;
  readonly paused: (direction: "push" | "pull", error: Failure | null) => void;
  readonly complete: () => void;
  readonly error: (error: Failure) => void;
}

export class Runner {
  private active: Handle | null = null;
  private closeSession: (() => Promise<void>) | null = null;

  async run(
    mode: Mode,
    local: Pouch.Database,
    server: CouchRemote.Server,
    deviceId: string,
    callbacks: Callbacks,
  ): Promise<Outcome> {
    await this.stop();
    const session = await server.connect();
    this.closeSession = session.close;
    try {
      const outcome = await this.replicate(mode, local, session, deviceId, callbacks);
      if (outcome.status !== "started") await this.stop();
      return outcome;
    } catch (error) {
      await this.stop();
      return { status: "failed", error: resolveFailure(session, Cause.parse(error)) };
    }
  }

  async stop(): Promise<void> {
    const active = this.active;
    const close = this.closeSession;
    this.active = null;
    this.closeSession = null;
    active?.cancel();
    if (close !== null) await close();
  }

  private async replicate(
    mode: Mode,
    local: Pouch.Database,
    session: CouchRemote.Session,
    deviceId: string,
    callbacks: Callbacks,
  ): Promise<Outcome> {
    const checksLock = mode === "sync" || mode === "live";
    if (checksLock && (await CouchRemote.isLockedFor(session.pouch, deviceId))) return { status: "locked" };
    let sent = 0;
    let received = 0;
    const failed = new Set<"push" | "pull">();
    const recover = (direction: "push" | "pull") => {
      if (failed.delete(direction) && failed.size === 0) callbacks.onProgress(sent, received);
    };
    return await new Promise<Outcome>((resolve) => {
      this.active = start(mode, local, session.pouch, {
        change: (direction, written, docs) => {
          if (direction === "push") sent = written;
          if (direction === "pull") received = written;
          failed.delete(direction);
          if (direction === "pull") notifyPulled(docs, callbacks.onPulled);
          if (failed.size === 0) callbacks.onProgress(sent, received);
        },
        active: recover,
        paused: (direction, err) => {
          if (err === null) {
            recover(direction);
            return;
          }
          const resolved = resolveFailure(session, err);
          failed.add(direction);
          if (resolved.kind === "crypto" || resolved.kind === "auth") this.active?.cancel();
          callbacks.onError(resolved);
        },
        complete: () => {
          resolve({ status: "completed", sent, received });
        },
        error: (error) => {
          const resolved = resolveFailure(session, error);
          if (mode === "live") {
            this.active?.cancel();
            callbacks.onError(resolved);
          } else {
            resolve({ status: "failed", error: resolved });
          }
        },
      });
      if (mode === "live") resolve({ status: "started" });
    });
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
  const isNetwork = /fetch|network|timeout/iu.test(error.message);
  return { kind: isNetwork ? "network" : "protocol", message: error.message, cause: error };
}

function fromHttp(error: { readonly status?: number | undefined; readonly message?: string | undefined }): Failure {
  if (error.status === 401 || error.status === 403) {
    return { kind: "auth", message: "CouchDB rejected credentials (HTTP 401/403).", cause: error };
  }
  return { kind: "protocol", message: error.message ?? "Replication failed.", cause: error };
}
