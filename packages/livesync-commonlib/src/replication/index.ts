export {
  CAPABILITY_NOT_APPLICABLE,
  CAPABILITY_NOT_IMPLEMENTED,
  CENTRAL_REMOTE_REPLICATION_READINESS,
  NO_INTERACTION,
  PEER_REPLICATION_READINESS,
  PROVIDER_OWNED_CENTRAL_REMOTE_REPLICATION_READINESS,
  REPLICATION_CANCELLED,
  REPLICATION_COMPLETED,
  REPLICATION_PROGRESS_PRESENTATIONS,
  USER_INITIATED_REPLICATION_AUTHORITY,
  defineReplicatorProviderDefinitions,
  isReplicationCompleted,
  observedOfflineReplicationFailure,
  outcomeFromContinuousOpenReplication,
  outcomeFromFiniteOpenReplication,
  replicationBlocked,
  replicationFailed,
  supportedOpenReplicationContinuous,
  supportedOpenReplicationOneShot,
  supportedOpenReplicationUnattended,
  supportedStopActiveTransfer,
  supportedCapability,
} from "./replicator-provider.ts";
export { EVENT_REPLICATION_ABORT_REQUESTED } from "@lib/events/core-events.ts";
export { getReplicationNetworkFailure } from "./remote-transport-failure.ts";
export type { ReplicatorInstance } from "./replicator-instance.ts";
export { ContentReadError } from "./content-read.ts";
export type { ContentReadFailure, ContentReadResource } from "./content-read.ts";
export {
  FILE_REFLECTION_COMPLETED,
  FILE_REFLECTION_POLICY,
  FILE_REFLECTION_CANCELLED,
  isReflectionCompleted,
  isReflectionCancelled,
} from "@lib/interfaces/file-handler.ts";
export type {
  FileReflectionResult,
  ReflectionTarget,
  ReflectionOperationContext,
} from "@lib/interfaces/file-handler.ts";
export {
  isUnencryptedContentRejectedError,
  UnencryptedContentRejectedError,
} from "./unencrypted-content-rejected-error.ts";
export type { UnencryptedContentKind } from "./unencrypted-content-rejected-error.ts";
export { UnsupportedEncryptedDocumentFormatError } from "./unsupported-encrypted-document-format-error.ts";
export type {
  ActiveReplicatorContext,
  CapabilitySupport,
  ContinuousReplicationNetworkFailure,
  ReplicationPreparationResult,
  ContinuousReplicationRequest,
  ContinuousReplicationStartResult,
  ContinuousReplicationTrigger,
  ContinuousRunner,
  InteractionAuthority,
  InteractionPermissions,
  NotApplicableCapability,
  NotImplementedCapability,
  NoInteraction,
  PermittedInteractionPermissions,
  ReplicationBlockReason,
  ReplicationAttemptFailure,
  ReplicationCancelled,
  ReplicationCompleted,
  ReplicationFailed,
  ReplicationInteraction,
  ReplicationOutcome,
  ReplicationProgressPresentation,
  ReplicationReadinessRequirements,
  ReplicationPartial,
  ReplicationFailureRequest,
  ReplicatorConfigurationIdentity,
  ReplicatorProviderDefinition,
  ReplicatorProviderDefinitionMap,
  StopActiveTransferRunner,
  SupportedCapability,
  UnattendedOneShotRequest,
  UnattendedReplicationTrigger,
  UnattendedOneShotRunner,
  UserInitiatedOneShotRequest,
  UserInitiatedReplicationAuthority,
  UserInitiatedOneShotRunner,
} from "./replicator-provider.ts";
export { CAPABILITY_SUPPORT_KINDS, CAPABILITY_UNAVAILABLE_REASONS } from "./provider-capability.ts";
export { NO_REMOTE_RESOURCE_CAPABILITIES, REMOTE_RESOURCE_KINDS } from "./remote-resource.ts";
export type {
  InitialFetchFastForwardResource,
  InitialFetchFastForwardResourceFactory,
  ConnectionProbeFactory,
  JoinedDevicesResource,
  JoinedDevicesResourceFactory,
  PreferredTweakProbe,
  PreferredTweakProbeFactory,
  RemoteConnectionProbe,
  RemoteConnectionProbeOptions,
  RemoteConnectionProbeResult,
  RemoteResourceCapabilities,
  RemoteResourceFactoryMap,
  RemoteResourceKind,
  RemoteResourceMap,
  SecuritySeedResource,
  SecuritySeedResourceFactory,
  SynchronisationInformationResource,
  SynchronisationInformationResourceFactory,
} from "./remote-resource.ts";
export type { InitialFetchFastForward } from "./couchdb/fast-forward.ts";
export {
  CENTRAL_REMOTE_ADMINISTRATION_ACTIONS,
  CENTRAL_REMOTE_ADMINISTRATION_FAILURE_REASONS,
  CENTRAL_REMOTE_ADMINISTRATION_OBSERVATION_KINDS,
  CENTRAL_REMOTE_ADMINISTRATION_RESULT_STATUSES,
  applyCentralRemoteAdministrationMutation,
  isCentralRemoteAdministrationVerified,
  milestoneSatisfiesCentralRemoteAdministration,
  centralRemoteAdministrationVerificationFailed,
  centralRemoteAdministrationVerified,
} from "./central-remote-administration.ts";
export type {
  MilestoneCentralRemoteAdministrationObservation,
  CentralRemoteAdministrationAction,
  CentralRemoteAdministrationFailureReason,
  CentralRemoteAdministrationObservation,
  CentralRemoteAdministrationRequest,
  CentralRemoteAdministrationReplicator,
  CentralRemoteAdministrationResult,
  CentralRemoteAdministrationRunner,
  CentralRemoteAdministrationVerificationFailed,
  CentralRemoteAdministrationVerified,
} from "./central-remote-administration.ts";
export { CENTRAL_COMPATIBILITY_REJECTION_REASONS } from "./central-compatibility.ts";
export type { CentralCompatibilityRecoveryHint, CentralCompatibilityRejectionReason } from "./central-compatibility.ts";
export {
  assessRemoteFeatureDocument,
  describeRemoteFeatureRejection,
  ENCRYPTED_INTERNAL_METADATA_FEATURE,
  NFC_PATH_IDENTITY_FEATURE,
  REMOTE_FEATURE_GENERATION,
  usesEncryptedInternalMetadata,
} from "../pouchdb/remote-feature-compatibility.ts";
export type { RemoteFeatureAssessment } from "../pouchdb/remote-feature-compatibility.ts";

export type { JoinedDevice, JoinedDevicesSnapshot, ForgetJoinedDeviceResult } from "./joined-devices.ts";

export type {
  ReplicationStatics,
  CouchDBReplicationPhase,
  CouchDBReplicationProgress,
  ReplicationCheckpointProgress,
} from "../common/models/shared.definition.ts";

export { inspectDatabasePathIdentity } from "../pouchdb/path-identity-compatibility.ts";
export type { PathIdentityInspection } from "../pouchdb/path-identity-compatibility.ts";
export { createReplicationResultQueueStore, isReplicationResultQueueKey } from "./replication-result-queue-store.ts";
export type {
  ReplicationResultQueueBacking,
  ReplicationResultQueueDelta,
  ReplicationResultQueueRow,
  ReplicationResultQueueStore,
  ReplicationResultQueueWrite,
} from "./replication-result-queue-store.ts";
