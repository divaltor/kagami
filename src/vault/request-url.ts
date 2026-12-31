import { requestUrl } from "obsidian";
import type { RequestUrlParam } from "obsidian";
import { Http } from "@/couchdb/http";

export * as RequestUrl from "@/vault/request-url";

const NO_BODY_STATUSES = new Set([101, 204, 205, 304]);
const STRIPPED_HEADERS = new Set(["host", "content-length", "user-agent"]);

export const transport: Http.Transport = async (input, init) => {
  const signal = requestSignal(input, init);
  if (signal?.aborted === true) throw abortError();
  const param = await buildParam(input, init);
  const response = await raceAbort(requestUrl(param), signal);
  return new Response(NO_BODY_STATUSES.has(response.status) ? null : response.arrayBuffer, {
    status: response.status,
    headers: response.headers,
  });
};

function requestSignal(input: string | Request, init: RequestInit | undefined): AbortSignal | null {
  if (init?.signal !== undefined && init.signal !== null) return init.signal;
  return input instanceof Request ? input.signal : null;
}

async function buildParam(input: string | Request, init: RequestInit | undefined): Promise<RequestUrlParam> {
  const headers = Http.headers(input, init);
  const param: RequestUrlParam = {
    url: input instanceof Request ? input.url : input,
    method: init?.method ?? (input instanceof Request ? input.method : "GET"),
    headers: Object.fromEntries([...headers.entries()].filter(([key]) => !STRIPPED_HEADERS.has(key.toLowerCase()))),
    throw: false,
  };
  const contentType = headers.get("content-type");
  if (contentType !== null) param.contentType = contentType;
  const body = await readBody(input, init);
  if (body !== null) param.body = body;
  return param;
}

async function raceAbort<T>(promise: Promise<T>, signal: AbortSignal | null): Promise<T> {
  if (signal === null) return await promise;
  if (signal.aborted) throw abortError();
  return await new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(abortError());
    };
    signal.addEventListener("abort", onAbort, { once: true });
    void (async () => {
      try {
        resolve(await promise);
      } catch (cause) {
        reject(cause instanceof Error ? cause : new Error(String(cause)));
      } finally {
        signal.removeEventListener("abort", onAbort);
      }
    })();
  });
}

function abortError(): DOMException {
  return new DOMException("The operation was aborted.", "AbortError");
}

function isStringBody(body: BodyInit | null | undefined): body is string {
  return typeof body === "string";
}

async function readBody(input: string | Request, init: RequestInit | undefined): Promise<string | ArrayBuffer | null> {
  const body = init?.body;
  if (isStringBody(body)) return body;
  if (body !== undefined && body !== null) return await new Response(body).arrayBuffer();
  if (input instanceof Request && input.body !== null) return await new Response(input.body).arrayBuffer();
  return null;
}
