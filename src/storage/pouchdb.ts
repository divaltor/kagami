import PouchDB from "pouchdb-core";
import HttpPouch from "pouchdb-adapter-http";
import IdbPouch from "pouchdb-adapter-idb";
import IndexedDbPouch from "pouchdb-adapter-indexeddb";
import find from "pouchdb-find";
import mapreduce from "pouchdb-mapreduce";
import replication from "pouchdb-replication";
import transform from "transform-pouch";

PouchDB.plugin(IdbPouch)
  .plugin(IndexedDbPouch)
  .plugin(HttpPouch)
  .plugin(mapreduce)
  .plugin(replication)
  .plugin(find)
  .plugin(transform);

export { default as PouchDB } from "pouchdb-core";
