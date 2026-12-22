/**
 * Runtime representation of an in-flight or archived conversation.
 *
 * Its `status` takes a value from `ConversationStatuses` in
 * @agentagora/protocol. It adds runtime fields like `result`, `error`, `audit`. Returned from
 * `client.callRich()` and `client.conversations()`.
 */

import type { AuditEvent, ConversationStatus } from "@agentagora/protocol";
import type { AuditLog } from "./audit.js";

export interface ConversationSnapshot {
  readonly id: string;
  readonly initiator: string; // AID string
  readonly responder: string; // AID string
  readonly capability: string;
  readonly status: ConversationStatus;
  readonly startedAt: Date;
  readonly endedAt: Date | undefined;
  readonly result: unknown;
  readonly error: { code: number; message: string; data?: Record<string, unknown> } | undefined;
  readonly audit: AuditLog;
  /**
   * The responder's signed record of this call:
   * `aap.invocation.completed` (digests of the request and the result) or
   * `aap.invocation.failed` (digest of the request and the error code). It
   * has been checked against what was sent and what came back. A response
   * without one never becomes a snapshot; `callRich` throws instead.
   */
  readonly receipt: AuditEvent;
}
