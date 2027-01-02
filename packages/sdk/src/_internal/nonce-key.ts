import type { RpcRequestEnvelope } from "@agentagora/protocol";
import { sha256 } from "@noble/hashes/sha256";

/**
 * The key a nonce store keeps for a request: a SHA-256 digest of its
 * conversation, sender and nonce, in hex. Enough to detect a replay, and it
 * does not hold the nonce, which is the secret behind the request's result
 * salt (v0.3 draft §6.1).
 */
export function nonceKey(envelope: RpcRequestEnvelope): string {
  const { conversation_id, from, nonce } = envelope.aap;
  const digest = sha256(new TextEncoder().encode(`${conversation_id}\x00${from}\x00${nonce}`));
  let hex = "";
  for (const b of digest) hex += b.toString(16).padStart(2, "0");
  return hex;
}
