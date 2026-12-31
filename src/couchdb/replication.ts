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
  readonly onPulled: (notes: readonly CouchDoc.Note[]) => void;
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
const ONCE = { live: false, retry: false, batch_size: 25, batches_limit: 4 };
const LIVE = { live: true, retry: true, batch_size: 25, batches_limit: 4, heartbeat: 30_000 };
const BULK = { live: false, retry: false, batch_size: 50, batches_limit: 4 };

interface Events {
  readonly change: (direction: "push" | "pull", written: number, docs: readonly unknown[]) => void;
  readonly complete: () => void;
  readonly error: (error: Failure) => void;
}

export class Runner {
  private active: { readonly cancel: () => void } | null = null;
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
      return { status: "failed", error: Cause.parse(session.takeCryptoError() ?? error) };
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
    const failure = (error: Failure): Failure => {
      const cryptoError = session.takeCryptoError();
      return cryptoError === null ? error : Cause.parse(cryptoError);
    };
    let sent = 0;
    let received = 0;
    return await new Promise<Outcome>((resolve) => {
      this.active = start(mode, local, session.pouch, {
        change: (direction, written, docs) => {
          if (direction === "push") sent = written;
          if (direction === "pull") received = written;
          const notes =
            direction === "pull" ? docs.map((doc) => CouchDoc.NoteOrNull.parse(doc)).filter((n) => n !== null) : [];
          if (notes.length > 0) callbacks.onPulled(notes);
          callbacks.onProgress(sent, received);
        },
        complete: () => {
          resolve({ status: "completed", sent, received });
        },
        error: (error) => {
          if (mode === "live") callbacks.onError(failure(error));
          else resolve({ status: "failed", error: failure(error) });
        },
      });
      if (mode === "live") resolve({ status: "started" });
    });
  }
}

function start(mode: Mode, local: Pouch.Database, remote: Pouch.Database, events: Events): { cancel: () => void } {
  if (mode === "sync" || mode === "live") {
    const sync = local.sync(remote, mode === "live" ? LIVE : ONCE);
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
