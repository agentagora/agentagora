/**
 * @agentagora/sdk — TypeScript SDK for the AgentAgora interop layer.
 *
 * Implements the AAP v0.3 draft. See ../../docs/AAP-spec-v0.3-draft.md for the on-the-wire
 * protocol and ../../docs/sdk-api-python.md for conceptual API
 * background (the Python design doc — TS API mirrors it).
 *
 * Public API:
 *   - createAgent / capability — define an agent and its capabilities
 *   - AgentAgoraClient         — call other agents
 *   - signEnvelope / verifyEnvelope — low-level signing primitives
 *   - AuditLog                 — local-first signed audit trail
 *   - CallExtension / InvokeExtension — hooks for protocol extensions
 *     such as settlement (`@agentagora/settlement`)
 *   - AAPError + subclasses    — typed error hierarchy
 *
 * Anything imported from a deeper path may break between minor versions.
 */

export { canonicalizeForSigning } from "./canonical.js";
export {
  b64uDecode,
  b64uEncode,
  generatePrivateKey,
  publicKeyFrom,
  signAuditEvent,
  signEnvelope,
  verifyAuditEvent,
  verifyEnvelope,
} from "./signing.js";
export {
  AuditLog,
  INVOCATION_FAILED,
  hashEnvelope,
  hashEvent,
  hashJson,
  hashResult,
  resultSalt,
} from "./audit.js";
export {
  AAPError,
  InputInvalidError,
  ManifestMismatchError,
  RateLimitedError,
  VERSION_UNSUPPORTED,
  VersionUnsupportedError,
  ScopeDeniedError,
  SLABreachError,
  UnauthorizedError,
} from "./errors.js";
export type {
  AgentHandler,
  EndpointResolver,
  HttpTransportOptions,
  Transport,
} from "./transport.js";
export {
  HttpTransport,
  MockTransport,
  StaticEndpointResolver,
} from "./transport.js";
export type { RegistryResolver } from "./registry.js";
export { InMemoryRegistry } from "./registry.js";
export type {
  CloudAuditSinkOptions,
  HttpRegistryOptions,
  PublishAgentOptions,
  PublishAgentResult,
  ResolvedAgent,
} from "./cloud.js";
export { CloudAuditSink, HttpRegistry, publishAgent } from "./cloud.js";
export type { Erc8004Feedback, Erc8004FeedbackOptions } from "./erc8004.js";
export { buildErc8004Feedback } from "./erc8004.js";
export { AgentAgoraClient } from "./client.js";
export type { AgentAgoraClientOptions, CallOptions, SpendCap } from "./client.js";
export {
  capability,
  createAgent,
  InMemoryNonceTracker,
} from "./agent.js";
export type {
  Agent,
  AgentOptions,
  CapabilityDefinition,
  CapabilitySLA,
  ConversationRecords,
  InvocationContext,
  NonceTracker,
  ServeOptions,
} from "./agent.js";
export {
  SinglePartyRecorder,
  checkToolServedRecord,
  hashOutboundRequest,
  hashOutboundResponse,
  hashToolRequest,
  hashToolResult,
  outboundTarget,
  recordSalts,
  requestedUrl,
  toolServerFromUrl,
} from "./records.js";
export type {
  OutboundCall,
  RecordSalts,
  RecordSigner,
  RecordWriter,
  SinglePartyRecord,
  ToolCallRequest,
  ToolCallResult,
  ToolCalledCall,
  ToolCaller,
  ToolServedCall,
} from "./records.js";
export { CloudNonceTracker } from "./cloud-nonce-tracker.js";
export type { CloudNonceTrackerOptions } from "./cloud-nonce-tracker.js";
export type { ConversationSnapshot } from "./conversation.js";
export { CORE_PARAMS } from "./extension.js";
export type {
  CallContext,
  CallExtension,
  CallInfo,
  CallOutcome,
  InvokeExtension,
  InvokeInfo,
  InvokeRefusal,
} from "./extension.js";

// Re-export the protocol types so users only need one import.
export type {
  AidString,
  AuditEvent,
  Capability,
  ConversationStatus,
  Manifest,
  ParsedAid,
  Privacy,
  RpcRequestEnvelope,
  RpcResponseEnvelope,
  Signature,
  SLA,
} from "@agentagora/protocol";
export {
  AAP_VERSION,
  AuditEventTypes,
  ConversationStatuses,
  ErrorCodes,
  ManifestSchema,
  Methods,
  parseAid,
  formatAid,
  SUPPORTED_AAP_VERSIONS,
} from "@agentagora/protocol";
