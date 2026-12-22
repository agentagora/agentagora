/**
 * Conversation status values, as the SDK reports them on a conversation
 * snapshot and in the `status` of `aap.conversation.archived`.
 *
 * v0.2 also defined a state machine over these values (legal transitions
 * driven by handshake, progress, completion and acknowledgement messages).
 * Those messages were never implemented, and the v0.3 draft removes the
 * state machine (§6), so no transition table is exported.
 */

export const ConversationStatuses = {
  Initiated: "initiated",
  Accepted: "accepted",
  Executing: "executing",
  Completed: "completed",
  Settled: "settled",
  Disputed: "disputed",
  Resolved: "resolved",
  Archived: "archived",
  Cancelled: "cancelled",
} as const;

export type ConversationStatus = (typeof ConversationStatuses)[keyof typeof ConversationStatuses];
