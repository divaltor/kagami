import { requestUrl } from "@/deps";
import type { RequestUrlParam } from "obsidian";
import { collectRequestHeaders } from "@/couchdb/fetch";

const NO_BODY_STATUSES = new Set([101, 204, 205, 304]);
const STRIPPED_HEADERS = new Set(["host", "content-length", "user-agent"]);

function isStringBody(body: BodyInit): body is string {
  return typeof body === "string";
}

async function readRequestBody(input: string | Request, init?: RequestInit): Promise<string | ArrayBuffer | undefined> {
  const body = init?.body;
  if (body !== undefined && body !== null) {
    return isStringBody(body) ? body : await new Response(body).arrayBuffer();
  }
  if (input instanceof Request && input.body !== null) {
    return await new Response(input.body).arrayBuffer();
  }
  return undefined;
}

function toPlainHeaderRecord(headers: Headers) {
  const entries: [string, string][] = [];
  for (const [key, value] of headers.entries()) {
    if (!STRIPPED_HEADERS.has(key.toLowerCase())) entries.push([key, value]);
  }
  return Object.fromEntries(entries);
}

export async function obsidianRequestFetch(input: string | Request, init?: RequestInit): Promise<Response> {
  const url = input instanceof Request ? input.url : input;
  const method = init?.method ?? (input instanceof Request ? input.method : "GET");
  const headers = collectRequestHeaders(input, init);
  const body = await readRequestBody(input, init);
  const contentType = headers.get("content-type");

  const requestParam: RequestUrlParam = {
    url,
    method,
    headers: toPlainHeaderRecord(headers),
    throw: false,
  };
  if (contentType !== null) requestParam.contentType = contentType;
  if (body !== undefined) requestParam.body = body;

  const response = await requestUrl(requestParam);
  const responseBody = NO_BODY_STATUSES.has(response.status) ? null : response.arrayBuffer;
  return new Response(responseBody, { status: response.status, headers: response.headers });
}
