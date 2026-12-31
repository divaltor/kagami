import type { CouchAuth } from "@/domain/settings";
import { CouchAuthProvider, parseCustomHeaders } from "./auth";

export type FetchLike = (input: string | Request, init?: RequestInit) => Promise<Response>;

let requestApiTransport: FetchLike | undefined;

export function setRequestApiTransport(transport: FetchLike | undefined): void {
  requestApiTransport = transport;
}

export function collectRequestHeaders(input: string | Request, init?: RequestInit): Headers {
  const headers = new Headers(input instanceof Request ? input.headers : undefined);
  if (init?.headers !== undefined) {
    for (const [key, value] of new Headers(init.headers).entries()) {
      headers.set(key, value);
    }
  }
  return headers;
}

export function createCouchFetch(
  auth: CouchAuth,
  customHeadersRaw: string,
  _useRequestApi: boolean,
  authProvider = new CouchAuthProvider(),
): FetchLike {
  const customHeaders = parseCustomHeaders(customHeadersRaw);

  return async (input, init) => {
    if (requestApiTransport === undefined) {
      throw new Error("No HTTP transport registered. Call setRequestApiTransport() before making CouchDB requests.");
    }
    const headers = collectRequestHeaders(input, init);
    for (const [key, value] of customHeaders.entries()) {
      headers.set(key, value);
    }
    const authHeader = await authProvider.getAuthorizationHeader(auth);
    if (authHeader.length > 0) headers.set("authorization", authHeader);
    return await requestApiTransport(input, { ...init, headers });
  };
}
