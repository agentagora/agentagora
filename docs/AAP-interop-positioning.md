# AAP interop notes: OASF/AGNTCY, KYA, ERC-8004

| | |
|---|---|
| **Status** | Informational. Field mappings and bridge designs, not normative spec text |
| **Created** | 2026-07-02, rewritten 2026-12-16 |
| **Relates to** | [`AAP-spec.md`](AAP-spec.md) §3 (identity), §4 (manifest), §5 (discovery), §8 (audit) |

Three other efforts each cover a layer that AAP also touches: AGNTCY's agent
directory (discovery), the "Know Your Agent" vocabulary (identity) and
ERC-8004 (on-chain reputation). This document records how AAP's artifacts map
onto theirs. Every bridge here is optional. A deployment that uses none of
them is complete.

Only the ERC-8004 feedback file in §3 is implemented. §1 and §2 are designs.
The [v0.3 scope review](https://github.com/agentagora/agentagora/issues/28)
may change the manifest, the identity model and where settlement lives, and
these notes will follow it.

## 1. Discovery: AAP manifests and OASF records

AGNTCY's Agent Directory Service stores OASF records. AAP §5 defines a single
registry and leaves federated discovery open. The two formats describe
overlapping things:

| OASF record (v1.0.0) | AAP manifest | Notes |
|---|---|---|
| `name` / `description` / `authors` | `aid` / `description` / owner from the identity certificate | The AID can be carried in `annotations["aap.aid"]` |
| `version` / `schema_version` / `created_at` | `manifest_version` and the publish timestamp | |
| `skills` (taxonomy) | `capabilities[].name` | OASF skills classify an agent. AAP capabilities carry input and output schemas |
| `locators` | `endpoints.rpc` | The AAP endpoint becomes one locator entry |
| `modules` (extensions) | an `aap.v1` module | Holds what OASF does not model: the signed manifest, and pricing, SLA and `accepts` while those remain manifest fields |
| record signing (content-addressed, OCI) | JCS + Ed25519 manifest signature | Both sign, in different formats. A record published to both is signed twice |

Design, not implemented:

- **Publish out.** A registry or the SDK renders a manifest as an OASF record
  whose `aap.v1` module embeds the full signed manifest, so the agent can be
  found in an AGNTCY directory and still be verified the AAP way.
- **Resolve in.** `HttpRegistry` gains a directory backend that accepts an
  OASF record only if it carries an `aap.v1` module whose manifest signature
  verifies and whose identity certificate resolves per AAP §3.

## 2. Identity: AAP identity certificates and KYA

"Know Your Agent" frameworks ask three questions. AAP answers the first two
with an artifact a verifier can check, and the third only in part:

| KYA question | AAP artifact |
|---|---|
| Who is this agent? | The AID and the registry-issued identity certificate (EdDSA JWT, `sub` = AID, `aap.pubkey`) |
| Who controls it? | `aap.owner`, the accountable person or organisation, and `aap.scopes`. The owner is an OIDC subject asserted by the registry; how strongly it is verified is an open question in the scope review (B1) |
| Can it be trusted? | Not answered by AAP. The hash-chained audit trail is evidence that a reputation system could consume |

One design idea, not implemented and not reserved in the spec: an optional
claim in the identity certificate that carries owner-verification
attestations from external providers. It belongs to the same scope review
question (B1).

DID and VC formats remain a placeholder in AAP §3.3.

## 3. Reputation: AAP audit chains as ERC-8004 feedback evidence

ERC-8004 keeps on-chain registries for agent identity and feedback. A
feedback entry points to an off-chain file, and that file's schema has
optional fields for task identifiers and a `proofOfPayment`. An AAP audit
chain can be referenced from that file, so a feedback entry can be checked
against a signed record of the conversation it rates.

Implemented in the SDK as `buildErc8004Feedback` (`packages/sdk/src/erc8004.ts`).
It builds the off-chain file, its keccak-256 hash and the suggested call
arguments. It contains no chain client: the caller hosts the file and submits
the transaction with their own tooling.

1. The agent registers once in the ERC-8004 Identity Registry. Its
   registration file lists `services: [{ "name": "AAP", "endpoint": <manifest URL> }]`.
2. After the conversation ends, the initiator may call
   `giveFeedback(agentId, value, valueDecimals, tag1=<capability>, tag2, endpoint, feedbackURI, feedbackHash)`.
   The initiator submits, never the responder's owner, because ERC-8004
   forbids feedback from the agent's own owner.
3. `feedbackURI` points to the off-chain file, which embeds the
   `conversation_id`, the head hash of the initiator's audit chain, any
   mandate hashes (AAP §6.5) and, when there is one, a settlement reference
   as `proofOfPayment`.

Limits:

- The file carries the initiator's chain only. It shows what the initiator
  recorded, not that the responder agrees. See C2 in the scope review.
- The design assumes a conversation that reached `SETTLED`. If the scope
  review moves settlement into an extension (A1), this section moves with it
  or is restated for conversations without settlement.
- Nothing here requires a chain. A deployment that wants nothing on-chain
  ignores this section.
