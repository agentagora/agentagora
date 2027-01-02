# Invocation records

| | |
|---|---|
| **Status** | Describes what the SDK implements. It was the input to the [v0.3 scope review](https://github.com/agentagora/agentagora/issues/28), items C1 and C2. The draft text is now §7 of the [v0.3 working draft](AAP-spec-v0.3-draft.md), which goes further (acknowledgement delivery, anchoring, retention). The SDK follows it for the wire version, the nonce format, salted result digests and the receipt timestamp check. Not part of AAP v0.2.1 |
| **Implemented** | The digests, the events, the receipt in the response and failure records, in `@agentagora/sdk`. Everything under "Not done yet" is open |
| **Test vectors** | [`packages/sdk/tests/vectors/invocation-record.json`](../packages/sdk/tests/vectors/invocation-record.json) |

## The problem

AAP v0.2.1 signs every message and hash-chains every audit event, but the
events for an invocation carried only the capability name. A valid chain
showed that a call happened. It did not show what was asked or what came
back, so two parties who disagreed about a result had nothing to compare.

## Two digests

Both are SHA-256, written `sha256:<lowercase hex>`.

**`request_hash`** is the digest of the signed request envelope: the
RFC 8785 (JCS) bytes of the whole envelope with `aap.signature.value` set to
the empty string. These are the bytes the initiator's signature covers, so
the digest commits to the capability, the input, any mandates, both AIDs, the
conversation, the timestamp, the nonce and the key that signed.

**`result_hash`** is the digest of the RFC 8785 bytes of
`{ "salt": <salt>, "result": <the result value> }`. The salt is the SHA-256
of the UTF-8 bytes of `aap.result:` followed by the request's nonce, written
the same way (`resultSalt(nonce)` in the SDK). It covers the value and not
the response envelope. The event that carries it already says who produced
the result, in which conversation and when. Without the salt, a third party
cannot confirm a guessed result, and equal results of different calls have
different digests. To prove a result later, a party discloses the salt, not
the nonce.

## Where they are recorded

| Event | Signed by | `data` |
|---|---|---|
| `aap.invocation.started` | Responder | `request_hash` |
| `aap.invocation.completed` | Responder | `request_hash`, `result_hash` |
| `aap.acknowledged` | Initiator | `request_hash`, `result_hash`, `receipt_hash` |
| `aap.invocation.failed` | Responder | `request_hash`, `error_code` |
| `aap.conversation.archived`, after a failure with a receipt | Initiator | `request_hash`, `receipt_hash` |

The responder's completed event, from the test vectors:

```json
{
  "event_id": "evt_0002",
  "conversation_id": "conv_0001",
  "type": "aap.invocation.completed",
  "timestamp": "2026-12-16T12:00:00.200Z",
  "actor_aid": "aid:example:bob/echo",
  "previous_event_hash": "sha256:8a4ee4549cc5b71914a2f52590beaa8d77d557a22fa4f28d9474920b4fda18c8",
  "data": {
    "capability": "ping",
    "request_hash": "sha256:a7f7e1f2f06984682be81625d4a53fadcd82ee465ba38f8493a2307786ab0308",
    "result_hash": "sha256:6da7750db253294277fcdc0be0d54ad4e3fd45ff5d2db0b7434d733296ec869f"
  },
  "signature": {
    "alg": "EdDSA",
    "key_id": "aid:example:bob/echo#k1",
    "value": "vMDtfg1PESbpIui-v2DH2OxjJ2BeuQV0gaNFvQfrM5FroJMDAToYDHpHxmbRBQQLbYAfm6APGy4KIro_nWWgCg"
  }
}
```

This event is the receipt. It is signed by the responder, it contains
digests and no payload, and `previous_event_hash` gives it a position in the
responder's chain.

## What a verifier can check

Given the responder's completed event and the responder's public key:

1. The event signature is valid, so the responder made this statement.
2. Given the request envelope, its digest equals `request_hash`, so the
   statement is about that request. The envelope's own signature shows the
   initiator sent it.
3. Given a result value and its salt, their digest equals `result_hash`, so
   that is the result the responder recorded.

Given both parties' chains, the initiator's `aap.acknowledged` and the
responder's `aap.invocation.completed` carry the same two digests or they do
not. A mismatch shows the parties disagree, without either payload being
revealed.

## The receipt in the response

A responder returns its completed event to the initiator as `aap.receipt`,
inside the signed block of the success response:

```json
{
  "jsonrpc": "2.0",
  "id": "req_0001",
  "result": { "reply": "pong: hello", "echoedMessage": "hello" },
  "aap": {
    "version": "0.3",
    "conversation_id": "conv_0001",
    "timestamp": "2026-12-16T12:00:00.300Z",
    "nonce": "Zt4mR8yQn1JwE6hU",
    "from": "aid:example:bob/echo",
    "to": "aid:example:alice/orchestrator",
    "receipt": { "...": "the aap.invocation.completed event shown above" },
    "signature": { "alg": "EdDSA", "key_id": "aid:example:bob/echo#k1", "value": "..." }
  }
}
```

The initiator accepts a response only if it carries a receipt and all of these
hold, and otherwise treats the whole response as invalid:

1. `type` is `aap.invocation.completed`.
2. `actor_aid` is the responder it called.
3. `conversation_id` is the conversation of the request.
4. `data.request_hash` equals the digest of the request it sent.
5. `data.result_hash` equals the digest of the `result` it received, salted
   with its request's nonce.
6. The event signature verifies under the responder's key.
7. `timestamp` is no more than 5 minutes before and 30 seconds after the
   moment the response arrived. Otherwise the call is archived as
   `unconfirmed`.

It then records `receipt_hash`, the hash of the receipt event, in its own
`aap.acknowledged` event, next to the two digests.

After this the initiator holds a statement signed by the responder that
names the exact request and the exact result, contains no payload, and can be
handed to a third party on its own.

## Failed calls

A request that is addressed to the responder, fresh and correctly signed is
authenticated. Every authenticated request ends in exactly one signed record:
`aap.invocation.completed`, or `aap.invocation.failed` when the responder
refuses it (unknown capability, invalid input) or the handler fails. A result
that cannot be carried in a signed envelope (it holds a non-integer number)
counts as a handler failure: the responder checks this before it records
completion, so it never holds a completed record for a result it could not
send. A handler that returns nothing completes normally; an absent result is
hashed as `null`.

Records for one conversation are written one at a time, so two requests
arriving together in the same conversation each get their record and the
chain stays linked.

```json
{
  "type": "aap.invocation.failed",
  "actor_aid": "aid:example:bob/echo",
  "data": {
    "capability": "ping",
    "request_hash": "sha256:a7f7...0308",
    "error_code": -32004
  }
}
```

`error_code` is the plain JSON-RPC code from the error response. It is not
hashed: the codes are a short public list, so a hash would hide nothing. The
error message and its details are not in the record, because they can carry
internal detail.

The failure record is returned as `aap.receipt` in the error response and
checked like a success receipt, with `error_code` equal to the response's
`error.code` in place of the `result_hash` check. A receipt that states no
outcome is rejected, and so is an error response without a code.

A request that fails authentication (wrong addressee, stale timestamp,
replayed nonce, bad signature) leaves no record. Otherwise anyone could write
to a responder's log by sending it garbage. The nonce is checked after the
signature, so such a request does not add to the responder's nonce store
either, and cannot use up a nonce the real sender is about to send.

An error response without a receipt comes from a responder that could not
authenticate the request, or from one that issues no receipts. The SDK throws
it with the responder's error code and does not return it as the outcome of the
call. The reason is given under "What this does not prove".

Whenever a request was sent and no valid answer came back, the call may have
run. The thrown `AAPError` then has `unconfirmed` set to `true` and carries the
`conversationId`. The initiator closes its own chain with an
`aap.conversation.archived` event that holds `unconfirmed`, `request_hash` and
`error_code`. It has no `receipt_hash`. A timeout or another transport failure
is reported the same way, with code -32099 and the original error as `cause`.

`aap.receipt` and the `aap.invocation.failed` event type are not part of AAP
v0.2.1. An initiator that does not know the field ignores it, because the
signature is checked over the envelope as received. The other way round does
not work: this SDK rejects a result from a responder that sends no receipt.
The spec text is in the [v0.3 draft](AAP-spec-v0.3-draft.md), §7.5.

## What this does not prove

- **That the initiator received the result.** The responder gets nothing
  back. The initiator's acknowledgement stays in the initiator's own log.
- **That nothing was left out.** Either party can drop a whole conversation
  from its log. The v0.3 draft adds optional anchoring for this (§7.8), which
  shows a dropped event only when the other party holds it. The SDK does not
  implement it.
- **That the request was received**, when the responder never wrote a
  started event.
- **Which runtime did the work.** The event is signed by the key in the
  agent's identity certificate.
- **That a refusal without a receipt answers the request that was sent.** A
  responder signs its refusal of an unauthenticated request, and that
  refusal names the same request id and conversation. Someone on the path
  can send the responder a copy of a request with a broken signature and
  pass the signed refusal back in place of the real response. The initiator
  then sees a refusal for a call that completed. A refusal with a receipt
  cannot be substituted this way; one without a receipt should be read as
  "no answer", which is what dropping the response would also produce.
- **That a conversation has one initiator.** The responder keys its log by
  `conversation_id`, which the caller chooses. Two callers using the same id
  write into the same chain. Each record still names its own request.

## Not done yet

1. **Acknowledge the receipt.** Deliver the initiator's `aap.acknowledged`
   event, which already carries `receipt_hash`, to the responder, so the
   responder can show the result was received. v0.2.1 has no message for
   this.
2. **Missing tail.** A gap in the middle of a chain is visible. A chain that
   stops is not: "still running", "finished and withheld" and "crashed" look
   the same. Options: the started event commits to a deadline, or the
   initiator may close its own chain with a "no completion by T" event.
3. **Streaming and long tasks.** One receipt per artifact, chained, then a
   completion receipt. v0.2's `aap.progress.reported` would have carried
   these; the v0.3 draft removes it, so this needs a new event type.
4. **Results that are not JSON.** `result_hash` is defined over a JSON value.
   Binary artifacts need a rule, probably a digest of the raw bytes.
