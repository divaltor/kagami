import PouchDB from "pouchdb-core";
import HttpPouch from "pouchdb-adapter-http";
import IndexedDbPouch from "pouchdb-adapter-indexeddb";
import mapreduce from "pouchdb-mapreduce";
import replication from "pouchdb-replication";
import transform from "transform-pouch";

PouchDB.plugin(IndexedDbPouch).plugin(HttpPouch).plugin(mapreduce).plugin(replication).plugin(transform);

export { default as PouchDB } from "pouchdb-core";
