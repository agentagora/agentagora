# Invocation records

| | |
|---|---|
| **Status** | Draft. Input to the [v0.3 scope review](https://github.com/agentagora/agentagora/issues/28), items C1 and C2. Not part of AAP v0.2.1 |
| **Implemented** | The digests and the three events below, in `@agentagora/sdk`. Everything under "Not done yet" is open |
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

**`result_hash`** is the digest of the RFC 8785 bytes of the `result` value
from the response. It covers the value and not the response envelope. The
event that carries it already says who produced the result, in which
conversation and when.

## Where they are recorded

| Event | Signed by | `data` |
|---|---|---|
| `aap.invocation.started` | Responder | `request_hash` |
| `aap.invocation.completed` | Responder | `request_hash`, `result_hash` |
| `aap.acknowledged` | Initiator | `request_hash`, `result_hash` |

The responder's completed event, from the test vectors:

```json
{
  "event_id": "evt_0002",
  "conversation_id": "conv_0001",
  "type": "aap.invocation.completed",
  "timestamp": "2026-12-16T12:00:00.200Z",
  "actor_aid": "aid:example:bob/echo",
  "previous_event_hash": "sha256:06d9fd8b31df6b5c338722c73424bcdf32ca86d990bd01a57cf5125ae9683bae",
  "data": {
    "capability": "ping",
    "request_hash": "sha256:9fe64c0f072b751b21db11c5be49af28c0ea77d75ca00df11f2aaa5dd7e45f9b",
    "result_hash": "sha256:02b2cb98d56630ff180ab5219876f7590d0a9271e4609466b4f8c39cffccd429"
  },
  "signature": {
    "alg": "EdDSA",
    "key_id": "aid:example:bob/echo#k1",
    "value": "HKUKaBc_ml1n3GLaR5aOj1zcrAFYJfT6pzSOQVa2UBGunnBhUxKi3-9T4b8WP-QxsgQNM4Xysx3bygK2FXc_CA"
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
3. Given a result value, its digest equals `result_hash`, so that is the
   result the responder recorded.

Given both parties' chains, the initiator's `aap.acknowledged` and the
responder's `aap.invocation.completed` carry the same two digests or they do
not. A mismatch shows the parties disagree, without either payload being
revealed.

## What this does not prove

- **That the responder's event exists outside its own log.** The initiator
  does not receive the completed event. It holds the signed response
  envelope, which contains the result but does not commit to the request
  content, only to the request id.
- **That nothing was left out.** Either party can drop a whole conversation
  from its log. This is item C3.
- **That the request was received**, when the responder never wrote a
  started event.
- **Anything about failures.** A request the responder rejects, or a handler
  that throws, produces a signed error response and no completed event.
- **Which runtime did the work.** The event is signed by the key in the
  agent's identity certificate.

## Not done yet

1. **Return the receipt.** Carry the completed event in the response (for
   example as `aap.receipt` inside the signed block), so the initiator holds
   a responder-signed, payload-free statement. This is why `result_hash`
   covers the value and not the response envelope: a receipt that hashed the
   envelope could not travel inside it.
2. **Acknowledge the receipt.** Let the initiator's `aap.acknowledged` carry
   the digest of the receipt and deliver it to the responder, so the
   responder can show the result was received. v0.2.1 has no message for
   this.
3. **Missing tail.** A gap in the middle of a chain is visible. A chain that
   stops is not: "still running", "finished and withheld" and "crashed" look
   the same. Options: the started event commits to a deadline, or the
   initiator may close its own chain with a "no completion by T" event.
4. **Streaming and long tasks.** One receipt per artifact, chained, then a
   completion receipt. `aap.progress.reported` is the natural carrier.
5. **Failures.** Decide whether an error response gets a record, and what it
   binds.
6. **Results that are not JSON.** `result_hash` is defined over a JSON value.
   Binary artifacts need a rule, probably a digest of the raw bytes.
