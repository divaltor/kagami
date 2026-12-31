import type PouchDB from "pouchdb-core";
import { z } from "zod";
import { UnencryptedContentError, UnsupportedCipherFormatError } from "@/crypto/hkdf";
import type { KagamiSettings } from "@/domain/settings";
import { couchDocSchema, isNoteDoc } from "@/domain/types";
import type { CouchDoc, NoteDoc, ReplicationOutcome, SyncError } from "@/domain/types";
import { openConfiguredRemotePouch, readRemoteMilestone } from "./client";
import type { ConfiguredRemotePouch } from "./client";
import type { FetchLike } from "./fetch";

export interface ReplicatorCallbacks {
  readonly onPulledDocs: (docs: readonly NoteDoc[]) => void;
  readonly onProgress: (sent: number, received: number) => void;
  readonly onError: (error: SyncError) => void;
}

const httpErrorPayloadSchema = z.looseObject({
  status: z.number().optional(),
  message: z.string().optional(),
});

const rawErrorSchema = z
  .union([z.instanceof(Error), z.string(), httpErrorPayloadSchema])
  .catch("Unknown replication error");

type RawErrorInput = z.infer<typeof rawErrorSchema>;

function isStringError(value: RawErrorInput): value is string {
  return typeof value === "string";
}

function classifyErrorInstance(error: Error): SyncError {
  if (error instanceof UnencryptedContentError || error instanceof UnsupportedCipherFormatError) {
    return { kind: "crypto", message: error.message, cause: error };
  }
  const lower = error.message.toLowerCase();
  const isNetwork = lower.includes("fetch") || lower.includes("network") || lower.includes("timeout");
  return { kind: isNetwork ? "network" : "protocol", message: error.message, cause: error };
}

export function classifySyncError(error: RawErrorInput): SyncError {
  if (error instanceof Error) return classifyErrorInstance(error);
  if (isStringError(error)) return { kind: "protocol", message: error, cause: error };
  if (error.status === 401 || error.status === 403) {
    return { kind: "auth", message: "CouchDB rejected credentials (HTTP 401/403).", cause: error };
  }
  return { kind: "protocol", message: error.message ?? "Replication failed.", cause: error };
}

function parseCaughtError(caught: RawErrorInput): SyncError {
  return classifySyncError(caught);
}

function classifyRemoteFailure(opened: ConfiguredRemotePouch, parsed: RawErrorInput): SyncError {
  const cryptoError = opened.takeCryptoError?.();
  return parseCaughtError(cryptoError ?? parsed);
}

function extractPulledNotes(rawDocs: readonly unknown[]): NoteDoc[] {
  const notes: NoteDoc[] = [];
  for (const raw of rawDocs) {
    const parsed = couchDocSchema.safeParse(raw);
    if (parsed.success && isNoteDoc(parsed.data)) notes.push(parsed.data);
  }
  return notes;
}

export class CouchReplicator {
  private activeSync: PouchDB.Replication.Sync<CouchDoc> | PouchDB.Replication.Replication<CouchDoc> | undefined;
  private activeClose: (() => Promise<void>) | undefined;

  isActive(): boolean {
    return this.activeSync !== undefined;
  }

  async stop(): Promise<void> {
    const sync = this.activeSync;
    const close = this.activeClose;
    this.activeSync = undefined;
    this.activeClose = undefined;
    if (sync !== undefined) sync.cancel();
    if (close !== undefined) await close();
  }

  async checkLocked(remote: PouchDB.Database<CouchDoc>, deviceId: string): Promise<boolean> {
    const milestone = await readRemoteMilestone(remote);
    if (milestone === undefined || !milestone.locked) return false;
    return !milestone.accepted_nodes.includes(deviceId);
  }

  async syncOnce(
    local: PouchDB.Database<CouchDoc>,
    settings: KagamiSettings,
    deviceId: string,
    callbacks: ReplicatorCallbacks,
    customFetch?: FetchLike,
  ): Promise<ReplicationOutcome> {
    await this.stop();
    const opened = await openConfiguredRemotePouch(settings, customFetch);
    this.activeClose = opened.close;

    try {
      if (await this.checkLocked(opened.remote, deviceId)) return { status: "locked" };
      return await this.runSyncPromise(local, opened, callbacks);
    } catch (error) {
      return { status: "failed", error: classifyRemoteFailure(opened, rawErrorSchema.parse(error)) };
    } finally {
      await this.stop();
    }
  }

  private async runSyncPromise(
    local: PouchDB.Database<CouchDoc>,
    opened: ConfiguredRemotePouch,
    callbacks: ReplicatorCallbacks,
  ): Promise<ReplicationOutcome> {
    let sent = 0;
    let received = 0;
    return await new Promise<ReplicationOutcome>((resolve) => {
      const sync = local.sync(opened.remote, { live: false, retry: false, batch_size: 25, batches_limit: 4 });
      this.activeSync = sync;
      void sync
        .on("change", (info) => {
          if (info.direction === "push") {
            sent = info.change.docs_written;
          } else {
            received = info.change.docs_written;
            const notes = extractPulledNotes(info.change.docs);
            if (notes.length > 0) callbacks.onPulledDocs(notes);
          }
          callbacks.onProgress(sent, received);
        })
        .on("complete", () => {
          resolve({ status: "completed", sent, received });
        })
        .on("denied", (err) => {
          resolve({ status: "failed", error: classifyRemoteFailure(opened, rawErrorSchema.parse(err)) });
        })
        .on("error", (err) => {
          resolve({ status: "failed", error: classifyRemoteFailure(opened, rawErrorSchema.parse(err)) });
        });
    });
  }

  async startLive(
    local: PouchDB.Database<CouchDoc>,
    settings: KagamiSettings,
    deviceId: string,
    callbacks: ReplicatorCallbacks,
    customFetch?: FetchLike,
  ): Promise<ReplicationOutcome> {
    await this.stop();
    const opened = await openConfiguredRemotePouch(settings, customFetch);
    this.activeClose = opened.close;

    try {
      if (await this.checkLocked(opened.remote, deviceId)) {
        await this.stop();
        return { status: "locked" };
      }
      let sent = 0;
      let received = 0;
      const sync = local.sync(opened.remote, {
        live: true,
        retry: true,
        batch_size: 25,
        batches_limit: 4,
        heartbeat: 30_000,
      });
      this.activeSync = sync;
      void sync
        .on("change", (info) => {
          if (info.direction === "push") {
            sent = info.change.docs_written;
          } else {
            received = info.change.docs_written;
            const notes = extractPulledNotes(info.change.docs);
            if (notes.length > 0) callbacks.onPulledDocs(notes);
          }
          callbacks.onProgress(sent, received);
        })
        .on("denied", (err) => {
          callbacks.onError(classifyRemoteFailure(opened, rawErrorSchema.parse(err)));
        })
        .on("error", (err) => {
          callbacks.onError(classifyRemoteFailure(opened, rawErrorSchema.parse(err)));
        });
      return { status: "completed", sent, received };
    } catch (error) {
      await this.stop();
      return { status: "failed", error: classifyRemoteFailure(opened, rawErrorSchema.parse(error)) };
    }
  }

  async pullAll(
    local: PouchDB.Database<CouchDoc>,
    settings: KagamiSettings,
    callbacks: ReplicatorCallbacks,
    customFetch?: FetchLike,
  ): Promise<ReplicationOutcome> {
    await this.stop();
    const opened = await openConfiguredRemotePouch(settings, customFetch);
    this.activeClose = opened.close;
    let received = 0;
    try {
      return await new Promise<ReplicationOutcome>((resolve) => {
        const rep = local.replicate.from(opened.remote, {
          live: false,
          retry: false,
          batch_size: 50,
          batches_limit: 4,
        });
        this.activeSync = rep;
        void rep
          .on("change", (info) => {
            received = info.docs_written;
            const notes = extractPulledNotes(info.docs);
            if (notes.length > 0) callbacks.onPulledDocs(notes);
            callbacks.onProgress(0, received);
          })
          .on("complete", () => {
            resolve({ status: "completed", sent: 0, received });
          })
          .on("denied", (err) => {
            resolve({ status: "failed", error: classifyRemoteFailure(opened, err) });
          })
          .on("error", (err) => {
            resolve({ status: "failed", error: classifyRemoteFailure(opened, err) });
          });
      });
    } finally {
      await this.stop();
    }
  }

  async pushAll(
    local: PouchDB.Database<CouchDoc>,
    settings: KagamiSettings,
    callbacks: ReplicatorCallbacks,
    customFetch?: FetchLike,
  ): Promise<ReplicationOutcome> {
    await this.stop();
    const opened = await openConfiguredRemotePouch(settings, customFetch);
    this.activeClose = opened.close;
    let sent = 0;
    try {
      return await new Promise<ReplicationOutcome>((resolve) => {
        const rep = local.replicate.to(opened.remote, { live: false, retry: false, batch_size: 50, batches_limit: 4 });
        this.activeSync = rep;
        void rep
          .on("change", (info) => {
            sent = info.docs_written;
            callbacks.onProgress(sent, 0);
          })
          .on("complete", () => {
            resolve({ status: "completed", sent, received: 0 });
          })
          .on("denied", (err) => {
            resolve({ status: "failed", error: classifyRemoteFailure(opened, err) });
          })
          .on("error", (err) => {
            resolve({ status: "failed", error: classifyRemoteFailure(opened, err) });
          });
      });
    } finally {
      await this.stop();
    }
  }
}
