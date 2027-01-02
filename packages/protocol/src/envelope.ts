/**
 * AAP wire envelope — JSON-RPC 2.0 with extensions.
 *
 * Mirrors AAP-spec section 6.2.
 */

import { z } from "zod";
import { SUPPORTED_AAP_VERSIONS } from "./constants.js";
import { RpcErrorSchema } from "./errors.js";
import { AidSchema } from "./identity.js";

export const SignatureSchema = z.object({
  alg: z.literal("EdDSA"),
  /** Stable identifier for the key used; e.g., "alice/orchestrator#k1". */
  key_id: z.string(),
  /** base64url-encoded signature bytes. Empty string permitted only
   *  during the canonicalization step before signing. */
  value: z.string(),
});

export type Signature = z.infer<typeof SignatureSchema>;

/**
 * A nonce: unpadded base64url that decodes to 12 to 64 bytes (v0.3 draft
 * §6.1). That is 16 to 86 characters, of any length but one more than a
 * multiple of four, which no byte string encodes to. The last character of a
 * partial group must leave its unused bits zero (RFC 4648 §3.5), so that a
 * strict decoder in another implementation accepts every nonce this one does.
 * One regular expression, so that the exported JSON Schema states the whole
 * rule.
 */
export const NonceSchema = z
  .string()
  .regex(
    /^(?:(?:[A-Za-z0-9_-]{4}){4,20}(?:[A-Za-z0-9_-][AQgw]|[A-Za-z0-9_-]{2}[AEIMQUYcgkosw048])?|(?:[A-Za-z0-9_-]{4}){21}(?:[A-Za-z0-9_-][AQgw])?)$/,
    "expected unpadded base64url of 12 to 64 bytes",
  );

export const AapEnvelopeMetaSchema = z.object({
  /** Wire version. See `SUPPORTED_AAP_VERSIONS` in constants.ts. */
  version: z.enum(SUPPORTED_AAP_VERSIONS),
  conversation_id: z.string().min(1),
  /** ISO 8601 with millisecond precision and 'Z' suffix. */
  timestamp: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/, "expected ISO 8601 .NNNZ"),
  nonce: NonceSchema,
  from: AidSchema,
  to: AidSchema,
  signature: SignatureSchema,
});

export type AapEnvelopeMeta = z.infer<typeof AapEnvelopeMetaSchema>;

const JsonRpcId = z.union([z.string(), z.number().int(), z.null()]);

export const RpcRequestEnvelopeSchema = z.object({
  jsonrpc: z.literal("2.0"),
  id: JsonRpcId,
  method: z.string().min(1),
  params: z.unknown().optional(),
  aap: AapEnvelopeMetaSchema,
});

export type RpcRequestEnvelope = z.infer<typeof RpcRequestEnvelopeSchema>;

export const RpcSuccessResponseEnvelopeSchema = z.object({
  jsonrpc: z.literal("2.0"),
  id: JsonRpcId,
  result: z.unknown(),
  aap: AapEnvelopeMetaSchema,
});

export const RpcErrorResponseEnvelopeSchema = z.object({
  jsonrpc: z.literal("2.0"),
  id: JsonRpcId,
  error: RpcErrorSchema,
  aap: AapEnvelopeMetaSchema,
});

export const RpcResponseEnvelopeSchema = z.union([
  RpcSuccessResponseEnvelopeSchema,
  RpcErrorResponseEnvelopeSchema,
]);

export type RpcSuccessResponseEnvelope = z.infer<typeof RpcSuccessResponseEnvelopeSchema>;
export type RpcErrorResponseEnvelope = z.infer<typeof RpcErrorResponseEnvelopeSchema>;
export type RpcResponseEnvelope = z.infer<typeof RpcResponseEnvelopeSchema>;

/** Convenience union for any AAP envelope. */
export type AapEnvelope = RpcRequestEnvelope | RpcResponseEnvelope;
