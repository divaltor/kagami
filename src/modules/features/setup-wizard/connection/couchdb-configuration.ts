import { z } from "zod";

type CouchDBConfigurationSection = Record<string, string | undefined>;

export interface CouchDBConfiguration {
  admins: CouchDBConfigurationSection;
  chttpd: CouchDBConfigurationSection;
  chttpd_auth: CouchDBConfigurationSection;
  couchdb: CouchDBConfigurationSection;
  cors: CouchDBConfigurationSection;
  httpd: CouchDBConfigurationSection;
}

const sectionSchema = z
  .record(z.string(), z.unknown())
  .transform((section) =>
    Object.fromEntries(
      Object.entries(section).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
    ),
  )
  .catch({});
const couchDBConfigurationSchema = z.object({
  admins: sectionSchema,
  chttpd: sectionSchema,
  chttpd_auth: sectionSchema,
  couchdb: sectionSchema,
  cors: sectionSchema,
  httpd: sectionSchema,
});

export function normaliseCouchDBConfiguration(value: unknown): CouchDBConfiguration {
  return couchDBConfigurationSchema.parse(z.looseObject({}).catch({}).parse(value));
}
