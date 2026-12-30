import { commonlibEnglishMessages, englishMessageTranslator } from "@vrtmrz/livesync-commonlib/context";
import type { CommonlibMessageKey, MessageTranslator } from "@vrtmrz/livesync-commonlib/context";
import { englishMessages } from "./messages/en.ts";
import type { EnglishMessageKey } from "./messages/en.ts";

/** Keys translated by this plug-in's English catalogue. */
export type LiveSyncCatalogueMessageKey = EnglishMessageKey;

/** Keys accepted by the composed plug-in and Commonlib message boundary. */
export type AllMessageKeys = LiveSyncCatalogueMessageKey | CommonlibMessageKey;

function isCommonlibMessageKey(key: string): key is CommonlibMessageKey {
  return key in commonlibEnglishMessages;
}

function isLiveSyncMessageKey(key: string): key is LiveSyncCatalogueMessageKey {
  return key in englishMessages;
}

export function $t(message: string): string {
  if (message.trim() === "") return message;
  if (isLiveSyncMessageKey(message)) return englishMessages[message];
  if (isCommonlibMessageKey(message)) return englishMessageTranslator(message);
  return message;
}

export function translateIfAvailable(message: string): string {
  if (message.trim() === "" || (!isLiveSyncMessageKey(message) && !isCommonlibMessageKey(message))) return message;
  return $t(message);
}

export function $f(strings: TemplateStringsArray, ...values: string[]): string {
  let result = "";
  for (let i = 0; i < values.length; i++) {
    result += $t(strings[i]) + values[i];
  }
  result += $t(strings[strings.length - 1]);
  return result;
}

export function $msg<T extends AllMessageKeys>(key: T, params: Record<string, string> = {}): string {
  return $t(key).replace(/\$\{([^}]+)\}/g, (match, placeholder: string) =>
    Object.hasOwn(params, placeholder) ? params[placeholder] : match,
  );
}

/** Supplies the English message catalogue through the Commonlib host boundary. */
export type LiveSyncMessageTranslator = MessageTranslator<AllMessageKeys>;

export const translateLiveSyncMessage: LiveSyncMessageTranslator = (key, params) => {
  if (!isLiveSyncMessageKey(key)) return englishMessageTranslator(key, params);
  return $msg(key, params === undefined ? undefined : { ...params });
};
