import { z } from "zod";
import { Settings } from "@/domain/settings";
import type { CouchRemote } from "@/couchdb/remote";

export * as ServerConfig from "@/couchdb/server-config";

export interface Item {
  readonly section: string;
  readonly option: string;
  readonly expected: string;
  readonly actual: string;
  readonly ok: boolean;
  readonly message: string;
}

export type Report =
  | { readonly kind: "unreadable"; readonly message: string }
  | { readonly kind: "checked"; readonly items: readonly Item[] };

const REQUIRED: readonly { section: string; option: string; expected: string; label: string }[] = [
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

const NodeList = z.looseObject({ local_nodes: z.array(z.string()).catch([]) });
const NodeConfig = z.record(z.string(), z.record(z.string(), z.string())).catch({});

export async function check(server: CouchRemote.Server): Promise<Report> {
  const res = await server.fetch(await configUrl(server), { method: "GET" });
  if (!res.ok) {
    return {
      kind: "unreadable",
      message: `Could not read CouchDB configuration (HTTP ${res.status}). Admin privileges are required.`,
    };
  }
  const config = NodeConfig.parse(await res.json());
  const items = REQUIRED.map((item) => {
    const actual = config[item.section]?.[item.option] ?? "";
    const ok =
      item.section === "cors" && item.option === "origins"
        ? actual.includes("app://obsidian.md")
        : actual === item.expected;
    const message = ok
      ? `${item.label}: OK`
      : `${item.label}: expected "${item.expected}", found "${actual || "(unset)"}"`;
    return { section: item.section, option: item.option, expected: item.expected, actual, ok, message };
  });
  return { kind: "checked", items };
}

export async function fix(server: CouchRemote.Server, items: readonly Item[]): Promise<number> {
  const base = await configUrl(server);
  let fixed = 0;
  for (const item of items.filter((candidate) => !candidate.ok)) {
    const res = await server.fetch(`${base}/${encodeURIComponent(item.section)}/${encodeURIComponent(item.option)}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(item.expected),
    });
    if (res.ok) fixed++;
  }
  return fixed;
}

async function configUrl(server: CouchRemote.Server): Promise<string> {
  const base = Settings.serverUrl(server.settings);
  const res = await server.fetch(`${base}/_membership`, { method: "GET" });
  const node = res.ok ? (NodeList.parse(await res.json()).local_nodes[0] ?? "_local") : "_local";
  return `${base}/_node/${encodeURIComponent(node)}/_config`;
}
