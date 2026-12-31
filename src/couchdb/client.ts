import type PouchDB from "pouchdb-core";
import { z } from "zod";
import { decryptDocFromRemote, encryptDocForRemote } from "@/crypto/hkdf";
import type { HkdfCodecOptions } from "@/crypto/hkdf";
import { getCouchDbUrl, resolveCouchAuth, resolveEncryptionConfig, stripTrailingSlashes } from "@/domain/settings";
import type { KagamiSettings } from "@/domain/settings";
import {
  CHUNK_PREFIX,
  REMOTE_MILESTONE_DOC_ID,
  REMOTE_SYNC_PARAMS_DOC_ID,
  couchDocSchema,
  isNoteDoc,
  milestoneDocSchema,
  syncParamsDocSchema,
} from "@/domain/types";
import type { CouchDoc, MilestoneDoc, NoteDoc, SyncParamsDoc } from "@/domain/types";
import { base64ToBytes, bytesToBase64 } from "@/storage/chunker";
import { PouchDB as PouchCtor } from "@/storage/pouchdb";
import { createCouchFetch } from "./fetch";
import type { FetchLike } from "./fetch";

export interface ServerConfigCheckItem {
  readonly key: string;
  readonly section: string;
  readonly option: string;
  readonly expected: string;
  readonly actual: string;
  readonly ok: boolean;
  readonly message: string;
}

export type ConnectionCheckResult =
  | { readonly ok: true; readonly docCount: number }
  | { readonly ok: false; readonly message: string };

const dbInfoSchema = z.looseObject({ doc_count: z.number().default(0) });
const nodeListSchema = z.looseObject({ local_nodes: z.array(z.string()).default(["_local"]) });
const statusErrorSchema = z.looseObject({ status: z.number() });

const REQUIRED_COUCH_CONFIG: readonly { section: string; option: string; expected: string; label: string }[] = [
  { section: "chttpd", option: "require_valid_user", expected: "true", label: "Require valid user" },
  { section: "chttpd_auth", option: "require_valid_user", expected: "true", label: "Auth require valid user" },
  { section: "httpd", option: "WWW-Authenticate", expected: 'Basic realm="couchdb"', label: "WWW-Authenticate" },
  { section: "httpd", option: "enable_cors", expected: "true", label: "Enable CORS" },
  { section: "chttpd", option: "enable_cors", expected: "true", label: "chttpd Enable CORS" },
  { section: "chttpd", option: "max_http_request_size", expected: "4294967296", label: "Max HTTP request size" },
  { section: "couchdb", option: "max_document_size", expected: "50000000", label: "Max document size" },
  { section: "cors", option: "credentials", expected: "true", label: "CORS credentials" },
  {
    section: "cors",
    option: "origins",
    expected: "app://obsidian.md,capacitor://localhost,http://localhost",
    label: "CORS origins",
  },
];

function isNotFoundStatus(status: number | undefined): boolean {
  return status === 404;
}

export function isValidCouchUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

export function createRemoteFetch(settings: KagamiSettings): FetchLike {
  return createCouchFetch(resolveCouchAuth(settings), settings.couchDB_CustomHeaders, settings.useRequestAPI);
}

export function openRawRemotePouch(settings: KagamiSettings, customFetch?: FetchLike): PouchDB.Database<CouchDoc> {
  const url = getCouchDbUrl(settings);
  const fetcher = customFetch ?? createRemoteFetch(settings);
  return new PouchCtor<CouchDoc>(url, {
    skip_setup: true,
    fetch: async (input, init) => await fetcher(input, init),
  });
}

export async function ensureRemoteSalt(remote: PouchDB.Database<CouchDoc>): Promise<Uint8Array<ArrayBuffer>> {
  try {
    const raw = await remote.get(REMOTE_SYNC_PARAMS_DOC_ID);
    const parsed = syncParamsDocSchema.parse(raw);
    return base64ToBytes(parsed.pbkdf2salt);
  } catch (error) {
    const status = statusErrorSchema.safeParse(error);
    if (!status.success || !isNotFoundStatus(status.data.status)) throw error;
    const salt = new Uint8Array(new ArrayBuffer(32));
    globalThis.crypto.getRandomValues(salt);
    const doc: SyncParamsDoc = {
      _id: REMOTE_SYNC_PARAMS_DOC_ID,
      type: "sync-parameters",
      protocolVersion: 3,
      pbkdf2salt: bytesToBase64(salt),
    };
    await remote.put(doc);
    return salt;
  }
}

export interface ConfiguredRemotePouch {
  readonly remote: PouchDB.Database<CouchDoc>;
  readonly close: () => Promise<void>;
  readonly takeCryptoError?: () => Error | undefined;
}

export function attachHkdfTransform(db: PouchDB.Database<CouchDoc>, codec: HkdfCodecOptions): () => Error | undefined {
  const encrypted = new WeakSet<object>();
  const decrypted = new WeakSet<object>();
  let lastError: Error | undefined;
  const runCodec = async (
    doc: CouchDoc,
    seen: WeakSet<object>,
    transformDoc: (value: CouchDoc, options: HkdfCodecOptions) => Promise<CouchDoc>,
  ): Promise<CouchDoc> => {
    if (seen.has(doc)) return doc;
    const parsed = couchDocSchema.safeParse(doc);
    if (!parsed.success) return doc;
    try {
      const out = await transformDoc(parsed.data, codec);
      seen.add(out);
      return out;
    } catch (error) {
      if (error instanceof Error) lastError = error;
      throw error;
    }
  };
  db.transform({
    incoming: async (doc) => await runCodec(doc, encrypted, encryptDocForRemote),
    outgoing: async (doc) => await runCodec(doc, decrypted, decryptDocFromRemote),
  });
  return () => {
    const captured = lastError;
    lastError = undefined;
    return captured;
  };
}

export async function openConfiguredRemotePouch(
  settings: KagamiSettings,
  customFetch?: FetchLike,
): Promise<ConfiguredRemotePouch> {
  const rawRemote = openRawRemotePouch(settings, customFetch);
  const encryption = resolveEncryptionConfig(settings);
  if (encryption.kind === "none") {
    return {
      remote: rawRemote,
      close: async () => {
        await rawRemote.close();
      },
    };
  }
  const initialSalt = await ensureRemoteSalt(rawRemote);
  const transformedRemote = openRawRemotePouch(settings, customFetch);
  const takeCryptoError = attachHkdfTransform(transformedRemote, {
    passphrase: encryption.passphrase,
    getSalt: async () => await Promise.resolve(initialSalt),
    acceptUnencryptedContent: encryption.acceptUnencryptedContent,
  });
  return {
    remote: transformedRemote,
    close: async () => {
      await transformedRemote.close();
      await rawRemote.close();
    },
    takeCryptoError,
  };
}

export async function testCouchConnection(
  settings: KagamiSettings,
  createIfMissing = false,
): Promise<ConnectionCheckResult> {
  if (!isValidCouchUrl(settings.couchDB_URI)) {
    return { ok: false, message: "Enter a valid http:// or https:// CouchDB server URL." };
  }
  if (settings.couchDB_DBNAME.trim().length === 0) {
    return { ok: false, message: "Enter a CouchDB database name." };
  }
  const fetcher = createRemoteFetch(settings);
  const dbUrl = getCouchDbUrl(settings);
  try {
    let response = await fetcher(dbUrl, { method: "GET" });
    if (response.status === 404 && createIfMissing) {
      response = await fetcher(dbUrl, { method: "PUT" });
      if (response.ok) response = await fetcher(dbUrl, { method: "GET" });
    }
    if (!response.ok) {
      return { ok: false, message: `CouchDB returned HTTP ${response.status} ${response.statusText}.` };
    }
    const info = dbInfoSchema.parse(await response.json());
    return { ok: true, docCount: info.doc_count };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}

async function resolveCouchNode(baseUrl: string, fetcher: FetchLike): Promise<string> {
  const res = await fetcher(`${baseUrl}/_membership`, { method: "GET" });
  if (!res.ok) return "_local";
  const parsed = nodeListSchema.safeParse(await res.json());
  return parsed.success && parsed.data.local_nodes[0] !== undefined ? parsed.data.local_nodes[0] : "_local";
}

export async function checkCouchServerConfig(settings: KagamiSettings): Promise<ServerConfigCheckItem[]> {
  const baseUrl = stripTrailingSlashes(settings.couchDB_URI.trim());
  const fetcher = createRemoteFetch(settings);
  const node = await resolveCouchNode(baseUrl, fetcher);
  const res = await fetcher(`${baseUrl}/_node/${encodeURIComponent(node)}/_config`, { method: "GET" });
  if (!res.ok) {
    return [
      {
        key: "admin",
        section: "admin",
        option: "access",
        expected: "200",
        actual: String(res.status),
        ok: false,
        message: `Could not read CouchDB configuration (HTTP ${res.status}). Admin privileges are required.`,
      },
    ];
  }
  const configObj = z
    .record(z.string(), z.record(z.string(), z.string()))
    .catch({})
    .parse(await res.json());
  return REQUIRED_COUCH_CONFIG.map((item) => {
    const actual = configObj[item.section]?.[item.option] ?? "";
    const ok =
      item.section === "cors" && item.option === "origins"
        ? actual.includes("app://obsidian.md")
        : actual === item.expected;
    return {
      key: `${item.section}/${item.option}`,
      section: item.section,
      option: item.option,
      expected: item.expected,
      actual,
      ok,
      message: ok ? `${item.label}: OK` : `${item.label}: expected "${item.expected}", found "${actual || "(unset)"}"`,
    };
  });
}

export async function fixCouchServerConfig(
  settings: KagamiSettings,
  items: readonly ServerConfigCheckItem[],
): Promise<number> {
  const baseUrl = stripTrailingSlashes(settings.couchDB_URI.trim());
  const fetcher = createRemoteFetch(settings);
  const node = await resolveCouchNode(baseUrl, fetcher);
  let fixed = 0;
  for (const item of items) {
    if (item.ok || item.section === "admin") continue;
    const url = `${baseUrl}/_node/${encodeURIComponent(node)}/_config/${encodeURIComponent(item.section)}/${encodeURIComponent(item.option)}`;
    const res = await fetcher(url, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(item.expected),
    });
    if (res.ok) fixed++;
  }
  return fixed;
}

export async function readRemoteMilestone(remote: PouchDB.Database<CouchDoc>): Promise<MilestoneDoc | undefined> {
  try {
    const raw = await remote.get(REMOTE_MILESTONE_DOC_ID);
    const parsed = milestoneDocSchema.safeParse(raw);
    return parsed.success ? parsed.data : undefined;
  } catch (error) {
    const status = statusErrorSchema.safeParse(error);
    if (status.success && isNotFoundStatus(status.data.status)) return undefined;
    throw error;
  }
}

export async function writeRemoteLockState(
  remote: PouchDB.Database<CouchDoc>,
  locked: boolean,
  deviceId: string,
): Promise<void> {
  const existing = await readRemoteMilestone(remote);
  const accepted = existing === undefined ? new Set<string>() : new Set(existing.accepted_nodes);
  accepted.add(deviceId);
  const base: MilestoneDoc = {
    _id: REMOTE_MILESTONE_DOC_ID,
    type: "milestoneinfo",
    created: existing?.created ?? Date.now(),
    locked,
    cleaned: existing?.cleaned ?? false,
    accepted_nodes: [...accepted],
  };
  await remote.put(existing?._rev === undefined ? base : { ...base, _rev: existing._rev });
}

export async function resetRemoteDatabase(settings: KagamiSettings): Promise<void> {
  const fetcher = createRemoteFetch(settings);
  const dbUrl = getCouchDbUrl(settings);
  const del = await fetcher(dbUrl, { method: "DELETE" });
  if (!del.ok && del.status !== 404) {
    throw new Error(`Failed to delete remote database (HTTP ${del.status}).`);
  }
  const put = await fetcher(dbUrl, { method: "PUT" });
  if (!put.ok) {
    throw new Error(`Failed to recreate remote database (HTTP ${put.status}).`);
  }
}

async function addConflictReferencedChunks(
  remote: PouchDB.Database<CouchDoc>,
  note: NoteDoc,
  referenced: Set<string>,
): Promise<void> {
  if (note._conflicts === undefined) return;
  for (const rev of note._conflicts) {
    const raw = await remote.get(note._id, { rev }).catch(() => null);
    const conflictDoc = couchDocSchema.safeParse(raw);
    if (!conflictDoc.success || !isNoteDoc(conflictDoc.data)) continue;
    for (const childId of conflictDoc.data.children) referenced.add(childId);
  }
}

async function scanRowForGc(
  remote: PouchDB.Database<CouchDoc>,
  id: string,
  rev: string,
  rawDoc: CouchDoc | undefined,
  referenced: Set<string>,
  allChunks: { readonly id: string; readonly rev: string }[],
): Promise<void> {
  if (rawDoc === undefined || id.startsWith("_")) return;
  const parsed = couchDocSchema.safeParse(rawDoc);
  if (!parsed.success) return;
  if (isNoteDoc(parsed.data)) {
    for (const childId of parsed.data.children) referenced.add(childId);
    await addConflictReferencedChunks(remote, parsed.data, referenced);
  } else if (parsed.data.type === "leaf" && parsed.data._id.startsWith(CHUNK_PREFIX)) {
    allChunks.push({ id: parsed.data._id, rev });
  }
}

export async function reclaimUnreachableChunks(
  remote: PouchDB.Database<CouchDoc>,
): Promise<{ readonly deletedChunks: number }> {
  const all = await remote.allDocs({ include_docs: true, conflicts: true });
  const referenced = new Set<string>();
  const allChunks: { readonly id: string; readonly rev: string }[] = [];

  for (const row of all.rows) {
    await scanRowForGc(remote, row.id, row.value.rev, row.doc, referenced, allChunks);
  }

  let deletedChunks = 0;
  for (const chunk of allChunks) {
    if (referenced.has(chunk.id)) continue;
    await remote.remove(chunk.id, chunk.rev);
    deletedChunks++;
  }
  await remote.compact();
  return { deletedChunks };
}
