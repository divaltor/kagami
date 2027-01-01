import { z } from "zod";
import { DocCodec } from "@/crypto/doc-codec";
import { Bytes } from "@/domain/bytes";
import { CouchDoc } from "@/domain/couch-doc";
import { Settings } from "@/domain/settings";
import { Pouch } from "@/storage/pouchdb";
import { CouchAuth } from "@/couchdb/auth";
import { Http } from "@/couchdb/http";

export * as CouchRemote from "@/couchdb/remote";

const DbInfo = z.looseObject({ doc_count: z.number().catch(0) });
const ServerUrl = z
  .string()
  .trim()
  .pipe(z.url({ protocol: /^https?$/u }));

export type ConnectionCheck =
  | { readonly ok: true; readonly docCount: number }
  | { readonly ok: false; readonly message: string };

export interface Session {
  readonly pouch: Pouch.Database;
  readonly close: () => Promise<void>;
  readonly takeCryptoError: () => Error | null;
}

export function isValidUrl(raw: string): boolean {
  return ServerUrl.safeParse(raw).success;
}

export class Server {
  private readonly auth: CouchAuth.Provider;
  private readonly customHeaders: readonly (readonly [string, string])[];

  constructor(
    readonly settings: Settings.Info,
    private readonly transport: Http.Transport,
  ) {
    this.auth = new CouchAuth.Provider(CouchAuth.fromSettings(settings));
    this.customHeaders = parseCustomHeaders(settings.couchDB_CustomHeaders);
  }

  readonly fetch: Http.Transport = async (input, init) => {
    const headers = Http.headers(input, init);
    for (const [key, value] of this.customHeaders) headers.set(key, value);
    const authorization = await this.auth.header();
    if (authorization !== null) headers.set("authorization", authorization);
    return await this.transport(input, { ...init, headers });
  };

  async test(options: { readonly create: boolean }): Promise<ConnectionCheck> {
    if (!isValidUrl(this.settings.couchDB_URI)) {
      return { ok: false, message: "Enter a valid http:// or https:// CouchDB server URL." };
    }
    if (this.settings.couchDB_DBNAME.trim().length === 0)
      return { ok: false, message: "Enter a CouchDB database name." };
    const url = Settings.databaseUrl(this.settings);
    try {
      let response = await this.fetch(url, { method: "GET" });
      if (response.status === Pouch.NOT_FOUND && options.create) {
        response = await this.fetch(url, { method: "PUT" });
        if (response.ok) response = await this.fetch(url, { method: "GET" });
      }
      if (!response.ok) {
        return { ok: false, message: `CouchDB returned HTTP ${response.status} ${response.statusText}.` };
      }
      return { ok: true, docCount: DbInfo.parse(await response.json()).doc_count };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  }

  async recreate(): Promise<void> {
    const url = Settings.databaseUrl(this.settings);
    const deleted = await this.fetch(url, { method: "DELETE" });
    if (!deleted.ok && deleted.status !== Pouch.NOT_FOUND) {
      throw new Error(`Failed to delete remote database (HTTP ${deleted.status}).`);
    }
    const created = await this.fetch(url, { method: "PUT" });
    if (!created.ok) throw new Error(`Failed to recreate remote database (HTTP ${created.status}).`);
  }

  async connect(): Promise<Session> {
    const raw = this.open();
    const encryption = Settings.encryption(this.settings);
    if (encryption.kind === "none") {
      const close = async () => {
        await raw.close();
      };
      return { pouch: raw, close, takeCryptoError: () => null };
    }
    let salt: Uint8Array<ArrayBuffer>;
    try {
      salt = await ensureSalt(raw);
    } catch (cause) {
      await raw.close();
      throw cause;
    }
    const encrypted = this.open();
    const takeCryptoError = encrypt(encrypted, {
      passphrase: encryption.passphrase,
      salt,
      acceptUnencryptedContent: encryption.acceptUnencryptedContent,
    });
    const close = async () => {
      await encrypted.close();
      await raw.close();
    };
    return { pouch: encrypted, close, takeCryptoError };
  }

  private open(): Pouch.Database {
    return Pouch.open(Settings.databaseUrl(this.settings), {
      skip_setup: true,
      fetch: async (input, init) => await this.fetch(input, init),
    });
  }
}

export async function ensureSalt(db: Pouch.Database): Promise<Uint8Array<ArrayBuffer>> {
  const existing =
    (await Pouch.getOrNull(db, CouchDoc.SYNC_PARAMS_ID, CouchDoc.SyncParams)) ??
    (await Pouch.getOrNull(db, CouchDoc.LEGACY_SYNC_PARAMS_ID, CouchDoc.SyncParams));
  if (existing !== null) return Bytes.fromBase64(existing.pbkdf2salt);
  const salt = crypto.getRandomValues(new Uint8Array(new ArrayBuffer(32)));
  await db.put({
    _id: CouchDoc.SYNC_PARAMS_ID,
    type: "sync-parameters",
    protocolVersion: 2,
    pbkdf2salt: Bytes.toBase64(salt),
  });
  return salt;
}

export function encrypt(db: Pouch.Database, options: DocCodec.Options): () => Error | null {
  const encoded = new WeakSet<object>();
  const decoded = new WeakSet<object>();
  let lastError: Error | null = null;
  const run = async (
    doc: CouchDoc.Any,
    seen: WeakSet<object>,
    codec: (value: CouchDoc.Any, codecOptions: DocCodec.Options) => Promise<CouchDoc.Any>,
  ) => {
    if (seen.has(doc)) return doc;
    const parsed = CouchDoc.Any.safeParse(doc);
    if (!parsed.success) return doc;
    try {
      const out = await codec(parsed.data, options);
      seen.add(out);
      return out;
    } catch (error) {
      if (error instanceof Error) lastError = error;
      throw error;
    }
  };
  db.transform({
    incoming: async (doc) => await run(doc, encoded, DocCodec.encode),
    outgoing: async (doc) => await run(doc, decoded, DocCodec.decode),
  });
  return () => {
    const captured = lastError;
    lastError = null;
    return captured;
  };
}

export async function readMilestone(db: Pouch.Database): Promise<CouchDoc.Milestone | null> {
  return await Pouch.getOrNull(db, CouchDoc.MILESTONE_ID, CouchDoc.Milestone.nullable().catch(null));
}

export async function isLockedFor(db: Pouch.Database, deviceId: string): Promise<boolean> {
  const milestone = await readMilestone(db);
  return milestone !== null && milestone.locked && !milestone.accepted_nodes.includes(deviceId);
}

export async function setLock(db: Pouch.Database, locked: boolean, deviceId: string): Promise<void> {
  const existing = await readMilestone(db);
  const doc: CouchDoc.Milestone = {
    _id: CouchDoc.MILESTONE_ID,
    type: "milestoneinfo",
    created: existing?.created ?? Date.now(),
    locked,
    cleaned: existing?.cleaned ?? false,
    accepted_nodes: [...new Set([...(existing?.accepted_nodes ?? []), deviceId])],
  };
  await db.put(existing?._rev === undefined ? doc : { ...doc, _rev: existing._rev });
}

export async function reclaimChunks(db: Pouch.Database): Promise<number> {
  const all = await db.allDocs({ include_docs: true, conflicts: true });
  const referenced = new Set<string>();
  const chunks: { readonly id: string; readonly rev: string }[] = [];
  for (const row of all.rows.filter((candidate) => !candidate.id.startsWith("_"))) {
    const doc = CouchDoc.Any.nullable().catch(null).parse(row.doc);
    if (doc !== null && CouchDoc.isNote(doc)) {
      for (const childId of await noteChildren(db, doc)) referenced.add(childId);
    }
    if (doc?.type === "leaf" && doc._id.startsWith(CouchDoc.CHUNK_PREFIX))
      chunks.push({ id: doc._id, rev: row.value.rev });
  }
  const unreachable = chunks.filter((chunk) => !referenced.has(chunk.id));
  for (const chunk of unreachable) await db.remove(chunk.id, chunk.rev);
  await db.compact();
  return unreachable.length;
}

async function noteChildren(db: Pouch.Database, note: CouchDoc.Note): Promise<string[]> {
  const conflicts = await Promise.all(
    (note._conflicts ?? []).map(async (rev) => await Pouch.getOrNull(db, note._id, CouchDoc.NoteOrNull, { rev })),
  );
  return [note, ...conflicts].flatMap((revision) => revision?.children ?? []);
}

function parseCustomHeaders(raw: string): (readonly [string, string])[] {
  return raw.split(/\r?\n/u).flatMap((line) => {
    const colon = line.indexOf(":");
    const name = line.slice(0, colon).trim();
    const value = line.slice(colon + 1).trim();
    return colon > 0 && name.length > 0 && value.length > 0 ? [[name, value] as const] : [];
  });
}
