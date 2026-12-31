import PouchDB from "pouchdb-core";
import HttpPouch from "pouchdb-adapter-http";
import IndexedDbPouch from "pouchdb-adapter-indexeddb";
import mapreduce from "pouchdb-mapreduce";
import replication from "pouchdb-replication";
import transform from "transform-pouch";
import { z } from "zod";
import type { CouchDoc } from "@/domain/couch-doc";

export * as Pouch from "@/storage/pouchdb";

PouchDB.plugin(IndexedDbPouch).plugin(HttpPouch).plugin(mapreduce).plugin(replication).plugin(transform);

export type Database = PouchDB.Database<CouchDoc.Any>;

export const NOT_FOUND = 404;
export const CONFLICT = 409;

export const Status = z.looseObject({ status: z.number() }).catch({ status: 0 });

export function open(name: string, options: PouchDB.Configuration.DatabaseConfiguration): Database {
  return new PouchDB<CouchDoc.Any>(name, options);
}

export function plugin(extension: PouchDB.Plugin): void {
  PouchDB.plugin(extension);
}

export async function getOrNull<T>(
  db: Database,
  id: string,
  schema: z.ZodType<T>,
  options: PouchDB.Core.GetOptions = {},
): Promise<T | null> {
  try {
    return schema.parse(await db.get(id, options));
  } catch (error) {
    if (Status.parse(error).status === NOT_FOUND) return null;
    throw error;
  }
}
