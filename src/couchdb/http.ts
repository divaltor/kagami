export * as Http from "@/couchdb/http";

export type Transport = (input: string | Request, init?: RequestInit) => Promise<Response>;

export function headers(input: string | Request, init: RequestInit | undefined): Headers {
  const merged = new Headers(input instanceof Request ? input.headers : undefined);
  for (const [key, value] of new Headers(init?.headers).entries()) merged.set(key, value);
  return merged;
}
