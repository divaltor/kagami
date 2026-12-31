import { configURIBase } from "@vrtmrz/livesync-commonlib/compat/common/types";

export const KAGAMI_SETUP_PROTOCOL = "setupkagami";
export const LEGACY_SETUP_PROTOCOL = "setuplivesync";
export const KAGAMI_SETUP_URI_BASE = `obsidian://${KAGAMI_SETUP_PROTOCOL}?settings=`;

/** Rewrite a standard LiveSync Setup URI to open Kagami directly while preserving the payload. */
export function toKagamiSetupURI(uri: string): string {
  const trimmed = uri.trim();
  if (trimmed.startsWith(configURIBase)) {
    return `${KAGAMI_SETUP_URI_BASE}${trimmed.slice(configURIBase.length)}`;
  }
  return uri;
}

/**
 * Normalise either a Kagami (`obsidian://setupkagami?settings=...`) or official Self-hosted
 * LiveSync (`obsidian://setuplivesync?settings=...`) URI for `@vrtmrz/livesync-commonlib` decoding.
 */
export function normaliseSetupURIForDecode(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith(KAGAMI_SETUP_URI_BASE)) {
    return `${configURIBase}${trimmed.slice(KAGAMI_SETUP_URI_BASE.length)}`;
  }
  return trimmed;
}
