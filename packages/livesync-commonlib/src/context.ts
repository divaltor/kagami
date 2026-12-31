/**
 * Instance-owned event and translation capabilities for Commonlib service composition.
 *
 * @packageDocumentation
 */

export {
  ServiceContext,
  createServiceContext,
  type ServiceContextContract,
  type ServiceContextOptions,
} from "@lib/services/base/service-base";
export { createLiveSyncEventHub, type LiveSyncEventHub } from "@lib/hub/hub";
export {
  englishMessageTranslator,
  passthroughMessageTranslator,
  type MessageTranslator,
  type TranslationParameters,
} from "@lib/services/base/message-translator";
export { commonlibEnglishMessages, type CommonlibMessageKey } from "@lib/services/base/commonlib-messages";
export type { StandardIo, StandardIoChunk } from "@lib/platform/standard-io";
