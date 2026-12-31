import { _fetch } from "@lib/common/core-env-functions.ts";
import { generateBasicAuthHeader, generateBasicCredentials } from "@lib/replication/httplib.ts";

function parseRemoteURL(uri: string): URL | undefined {
  try {
    return new URL(uri);
  } catch {
    return undefined;
  }
}

export const isValidRemoteCouchDBURI = (uri: string): boolean => {
  const url = parseRemoteURL(uri);
  return url?.protocol === "https:" || url?.protocol === "http:";
};

export function isCloudantURI(uri: string): boolean {
  const hostname = parseRemoteURL(uri)?.hostname;
  return hostname !== undefined && (hostname.includes(".cloudantnosqldb.") || hostname.includes(".cloudant.com"));
}

export function isErrorOfMissingDoc(ex: unknown): boolean {
  return (ex && (ex as { status?: number }).status) == 404;
}

export const _requestToCouchDBFetch = async (
  baseUri: string,
  username: string,
  password: string,
  path?: string,
  body?: unknown,
  method?: string,
) => {
  const transformedHeaders: Record<string, string> = {
    "content-type": "application/json",
  };
  const credentials = generateBasicCredentials(username, password);
  if (credentials.type === "basic") {
    transformedHeaders.authorization = await generateBasicAuthHeader(credentials);
  }
  const uri = `${baseUri}/${path}`;
  const requestParam = {
    url: uri,
    method: method || (body ? "PUT" : "GET"),
    headers: new Headers(transformedHeaders),
    contentType: "application/json",
    body: JSON.stringify(body),
  };
  return await _fetch(uri, requestParam);
};
