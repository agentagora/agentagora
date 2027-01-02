# AAP v0.3 (working draft)

| | |
|---|---|
| **Version** | v0.3-draft |
| **Status** | Working draft. Not in force. [`AAP-spec.md`](AAP-spec.md) (v0.2.1) stays the published specification until this draft replaces it |
| **Scope review** | [Issue 28](https://github.com/agentagora/agentagora/issues/28). Every section says which review item it rests on |
| **Editor** | AgentAgora maintainers |
| **Style** | RFC 2119 keywords |

How to read the markers in this draft:

- **Decided** means the review item is recorded as accepted on issue 28.
- **Open** means the review has not reached the item. The section says what holds today and what is missing.

Where the reference SDK or registry does not yet do what this draft says, the gap is listed in §14.

---

## 1. Introduction

The AgentAgora Protocol (AAP) defines how an agent proves who it is and who answers for it, and how two agents owned by different parties leave signed records of what one asked and what the other returned. A third party can check those records without trusting either agent's storage.

AAP does not replace a transport. It is carried on an existing one:

| Layer | Provided by |
|---|---|
| Agent to tool | [MCP](https://modelcontextprotocol.io) |
| Agent to agent messages | [A2A](https://a2a-protocol.org), or plain JSON-RPC over HTTPS (§6) |
| Identity bound to an owner, signed requests, receipts, audit chain | AAP (this document) |

### 1.1 Goals

- Two agents owned by different parties can complete a call with no shared platform in the data path.
- After the call, the initiator holds a record signed by the responder that names the exact request and the exact result, and the responder holds the request signed by the initiator. The initiator can also give the responder its signed acknowledgement that it received the result (§7.5).
- A third party can verify a record given the record, the public keys and, when it wants to check content, the payloads.
- The protocol can be implemented without depending on any particular registry operator.

### 1.2 Non-goals

- Agent reasoning, planning, tool execution, orchestration patterns.
- A choice of model, framework or runtime.
- Payment, escrow, settlement and dispute resolution. v0.2 had these in the core. They are now optional extensions (§12).

### 1.3 Conventions

The keywords MUST, MUST NOT, REQUIRED, SHALL, SHALL NOT, SHOULD, SHOULD NOT, RECOMMENDED, MAY and OPTIONAL are to be interpreted as described in [RFC 2119](https://www.rfc-editor.org/rfc/rfc2119).

"JCS" means the JSON Canonicalization Scheme, [RFC 8785](https://www.rfc-editor.org/rfc/rfc8785). All hashes are SHA-256, written `sha256:<lowercase hex>`. All signatures are Ed25519 ([RFC 8032](https://www.rfc-editor.org/rfc/rfc8032)), base64url without padding.

Review items: D1 (decided).

---

## 2. Terminology

| Term | Definition |
|---|---|
| **Agent** | A software entity that exposes one or more capabilities and can be called by other agents. |
| **AID** | Agent identifier, a URI naming an agent (§3.1). |
| **Owner** | The party a registry names as answerable for an agent (§3.4). |
| **Registry** | A service that issues identity certificates and serves manifests or Agent Cards (§5). |
| **Identity certificate** | A JWT signed by a registry that binds an AID to a signing key and an owner (§3.2). |
| **Manifest** | A document signed by the agent's key that lists its endpoint and capabilities (§4). In the A2A binding the agent's signed Agent Card takes its place (§4.4). |
| **Initiator** | The agent that sends a request. |
| **Responder** | The agent that receives a request and returns a result. |
| **Conversation** | A set of requests that share a `conversation_id`. The initiator chooses the id. |
| **Event** | A signed record in an agent's own log (§7.1). |
| **Chain** | One agent's events for one conversation, linked by hash (§7.2). |
| **Receipt** | The responder's signed event stating the outcome of one request, returned to the initiator (§7.5). Not a transparency receipt (§7.11). |

---

## 3. Agent identity

### 3.1 AID

```
aid:<registry>:<namespace>/<name>[#<fragment>]
```

- `<registry>` is the DNS host name of the registry that issued the AID, in lowercase: dot-separated labels of 1 to 63 letters, digits and `-`, none starting or ending with `-`, with no trailing dot. An internationalised name is written in its A-label form. An IP address is not a valid label, and there is no port and no path.
- `<namespace>` MUST be unique within the registry, and `<name>` within the namespace. Letters, digits, `_` and `-`.
- `<fragment>` is OPTIONAL. Letters, digits, `_`, `-` and `.`.

AIDs are case-sensitive. `aid:example:Alice/foo` and `aid:example:alice/foo` are different agents. A label that contains an uppercase letter is not a valid AID.

The registry's base URL is `https://<registry>`, and its certificates carry that URL as `iss` (§3.2). A resolver finds the registry from the AID alone. The label locates a registry and does not make it trusted: before it sends any request for an AID, a resolver MUST check that the label names a registry it is configured to trust, and refuse the AID otherwise. An AID that arrives in an unauthenticated request therefore cannot point the resolver at a host of the sender's choosing. In this document's examples, `example` stands for a registry host name ([RFC 2606](https://www.rfc-editor.org/rfc/rfc2606)).

A resolver MAY offer a setting that maps a label to another base URL, for local testing. It MUST be off by default, and the resolver MUST report every AID it resolved through it. Under the setting, the mapped base URL is also the expected `iss`.

An AID belongs to the registry that issued it. An agent that moves to another registry gets a new AID. Records made under the old AID stay verifiable for as long as the old registry issues certificates for it (§7.7).

**Decided (B4).** v0.2 reserved the label `agentagora` for a canonical public registry. Nobody operates one, and this draft reserves no label. The label is the registry's host name. **Open:** a statement by which an old AID names its successor after a move.

### 3.2 Identity certificate

An identity certificate is a JWT ([RFC 7519](https://www.rfc-editor.org/rfc/rfc7519)) signed by the registry with EdDSA.

| Claim | Required | Description |
|---|---|---|
| `iss` | yes | The registry's base URL, `https://<registry>` with the label of §3.1 |
| `sub` | yes | The AID |
| `aud` | yes | Intended audience, `aap` unless the registry documents another value |
| `iat` | yes | Issued at, epoch seconds |
| `exp` | yes | Expiry, epoch seconds |
| `aap.owner` | yes | Owner identifier as the registry asserts it (§3.4) |
| `aap.owner_domain` | no | A host whose document lists the AID (§3.4) |
| `aap.pubkey` | yes | The agent's current Ed25519 public key, 32 bytes, base64url |
| `aap.pubkey_from` | yes | When the current key was bound, a timestamp in the format of §6.1 |
| `aap.scopes` | yes | Array of scope strings (§3.5). May be empty |
| `aap.record_hash` | yes | Digest of the agent's current record (§5.1): of the bytes the manifest signature covers (§4.3), or of the JCS bytes of the card as published, its `signatures` included (§4.4) |
| `aap.previous_keys` | no | The agent's earlier keys (§3.3). Absent when the agent has had one key |
| `aap.manifest_url` | no | URL where the registry serves the agent's record |

The JWT header MUST carry `alg` `EdDSA` and a `kid` that names exactly one key in the registry's key set.

A verifier MUST:

1. Check that `iss` is a registry it is configured to trust, that `iss` is `https://` followed by the label of the AID it asked for, and that `sub` is that AID. It does this before it fetches anything from `iss`.
2. Verify the JWT signature under the key that `kid` names in the registry's key set, served at `<iss>/.well-known/jwks.json`. The key MUST have `kty` `OKP` and `crv` `Ed25519`. A key set in which two keys share a `kid` is refused.
3. Reject a certificate past its `exp`, one whose `iat` is more than 30 seconds in the future, and one whose `exp` is more than 24 hours after its `iat`.
4. Reject an `aap.pubkey`, or a key in `aap.previous_keys`, that is not a valid Ed25519 point or that has small order (§3.3).
5. Check that `aap.record_hash` is the digest of the signed manifest or card it uses (§5.2).

A registry MUST NOT issue a certificate whose lifetime exceeds 24 hours, SHOULD keep it to one hour or less, and SHOULD issue a fresh one on each read, so that a certificate a verifier holds reflects the registry's current view. The lifetime bounds how long a revoked agent key or an older record is still accepted (§3.3).

The registry key set is selected by `kid`, unlike agent keys (§3.3): every key in it is served by the registry from `iss`. A registry that rotates its key adds the new key to the set before it signs with it, and keeps the old key in the set until every certificate the old key signed has expired. A registry that believes a key is compromised removes it from the set at once. A verifier MAY cache the key set for up to one hour, so a removed key is still accepted for up to that hour plus one certificate lifetime. When a certificate names a `kid` that is not in its copy, the verifier fetches the set again, at most once per certificate it checks.

**Decided (A1).** `aap.settlement` leaves the certificate with A1 and is defined by the settlement extension. `aap.manifest_url` becomes optional, because a resolver already holds the record it would point to. `aap.did_placeholder` (v0.2 §3.3) is removed.

**Decided (B2).** The subject of a certificate is always an AID with an Ed25519 key. v0.3 accepts no identity issued elsewhere (WIMSE or SPIFFE identifiers, OIDC subjects, `did:web`) as the subject of an owner binding, and AAP issues one credential, this certificate. An A2A Agent Card is tied to an AID by its AAP extension entry (§4.4). An extension MAY define how another identity maps to an AID, without changing what a certificate's subject is.

### 3.3 Keys

Agent keys are Ed25519. An implementation MUST refuse a public key of small order wherever it accepts one: on publish, in a certificate, and before verifying any signature under it. Under such a key a fixed signature verifies for every message.

A verifier MUST also refuse a signature whose R value (its first 32 bytes) is a point of small order. Some Ed25519 libraries accept one, and with it the holder of an ordinary key can produce a single signature that verifies for every message. A receipt signed that way would state nothing. Nobody without the private key can forge with it.

`signature.key_id` on envelopes and events is a label chosen by the signer. A verifier MUST NOT use it to select a key. The key comes from the identity certificate of the AID that claims to have signed.

A registry binds a key to an AID on first publish. After that the key changes only by rotation.

**Rotation.** The owner rotates by publishing a record (§5.1) under the new key, signed by it, together with a rotation statement:

```json
{
  "type": "aap.key.rotation",
  "aid": "aid:example:acme/code-review",
  "previous_pubkey": "<current key, base64url>",
  "pubkey": "<new key, base64url>",
  "timestamp": "2026-12-30T12:00:00.000Z",
  "revoke_previous": false
}
```

The header `x-aap-rotation` carries the JCS bytes of the statement, base64url, and `x-aap-rotation-signature` the signature of the current key over those bytes. The record's own signature shows the new key is held. The registry MUST check that the owner may publish this AID, that `type` is `aap.key.rotation`, that `aid` is the AID being published, that `previous_pubkey` is the key bound now and `pubkey` the key the record is published under, that the new key passes the checks above and has never been bound to this AID, that the timestamp is fresh as in §6.1, and that both signatures verify. It then binds the new key, moves the old one to `aap.previous_keys`, and stores the record, as one step. It applies the rotations of one AID one at a time. A statement cannot be replayed: once it has been applied, its `previous_pubkey` is no longer the key bound.

A registry MAY, under a policy it publishes, rotate on the owner's authentication alone, for an owner who has lost the key. Such a publish carries no `x-aap-rotation-signature`, and the history records that the key did not sign the rotation. A lost key may later be found by someone else, and the owner SHOULD revoke it unless that can be ruled out.

**Key history.** Each entry of `aap.previous_keys` is an object:

| Member | Description |
|---|---|
| `pubkey` | The earlier key, base64url |
| `from` | When it was bound, a timestamp in the format of §6.1 |
| `until` | When it stopped being bound, in the same format |
| `rotation` | `key` when the earlier key signed the rotation that ended it, `owner` when the registry rotated on the owner's authentication alone |
| `statement`, `signature` | For `rotation` `key`: the rotation statement as received, base64url, and the earlier key's signature over it |
| `revoked` | `true` when the owner reported the key compromised |

The current key is bound from `aap.pubkey_from`. A registry MUST keep every entry for as long as it issues certificates for the AID. A verifier MAY check each `key` rotation against its statement, and then needs to trust the registry only for the first binding and for `owner` rotations (§5.3).

**Which key a check uses.** A live check, of a request (§6.1) or of a receipt as it arrives (§7.5), uses `aap.pubkey` alone. A verifier whose check fails under a cached certificate MAY resolve the AID again and repeat the check, since the key may have been rotated since it cached it, at most once per AID per minute. A third party checking a record later (§7.6) uses the key that was bound at the event's `timestamp`: `aap.pubkey` when `timestamp` ≥ `aap.pubkey_from`, or the entry of `aap.previous_keys` with `from` ≤ `timestamp` < `until`. The choice depends only on the timestamp, so `key_id` still selects nothing.

**Revocation.** An owner revokes the current key in a rotation with `revoke_previous: true`, and a retired key with `POST /v1/agents/{aid}/revocations`, authenticated as for publish, whose body names the key: `{ "aid": "...", "pubkey": "..." }`. No signature by the key is needed, since it may be in someone else's hands. A verifier MUST NOT accept a signature under a key marked `revoked`, whatever its date, unless the event is anchored before the key's `until` (§7.8). A revoked key is always a retired one, and the revocation came no earlier than `until`. A log head (§7.8) signed under the key stays valid, since the registry registered it while the key was bound. It reports any other record under a revoked key as signed under a revoked key, not as forged: the event's own timestamp does not date the signature, so without an anchor it cannot tell a record made before the compromise from one made after. A registry stops an agent by no longer issuing certificates for it. There is no revocation list: a revocation reaches a verifier when its certificate expires, within the lifetime of §3.2.

An event's `timestamp` is chosen by its signer. Whoever holds a retired key that is not marked revoked can sign events dated inside that key's interval. Revocation also lets a signer disown its own records by reporting its key compromised (§7.7). Anchoring bounds both for an agent that anchors (§7.8): an event anchored before the key's `until` was signed while the key was bound, and stays accepted if the key is revoked later. An agent that anchors registers a final head before it rotates (§7.8 rule 3). For an agent that does not anchor, neither is bounded.

**Decided (B5).** Registry key rotation through the key set (§3.2), agent key rotation with a key history, revocation through short-lived certificates, and a record digest in the certificate (§4.3). A transparency log of key bindings stays open (§5.3, §7.10).

### 3.4 Owner

`aap.owner` is a string the registry asserts, written `<provider>:<id>`: the account the publisher authenticated with, for example `gh:<numeric user id>`. `<id>` MUST be one the provider never reassigns, so not a username that can be renamed. A registry that authenticates owners by its own means, such as tokens its operator configures, uses a provider name that its published policy defines. An owner value says that someone signed in to that account. It says nothing about who holds the account.

**Owner domain.** `aap.owner_domain` is OPTIONAL. It is a host name, under the rules of §3.1. A registry includes it only when all of these hold:

- the authenticated publisher of the AID asked for that host;
- the document at `https://<host>/.well-known/aap-owner.json` lists the AID;
- the registry checked the document within the 24 hours before it issues the certificate.

The document is `{ "aids": ["aid:example:acme/code-review", ...] }`. AIDs match exactly, as in §3.1, and unknown members are ignored. A domain that stops listing the AID loses the claim within 24 hours plus one certificate lifetime.

A verifier MAY fetch the document itself, so that it does not rest on the registry's word, but only for a host in a certificate it has verified. If the fetch fails or the AID is not listed, it disregards `aap.owner_domain`. A verifier ignores an `aap.owner_domain` that is not a valid host.

A registry or verifier that fetches the document MUST use `https` on the default port, MUST NOT follow redirects, and MUST refuse a host that resolves to a loopback, private, link-local or unique-local address, checking again on the address it connects to. It SHOULD set a timeout and refuse a body over 64 KiB.

`aap.owner_domain` says that whoever can serve that path on that HTTPS origin lists the agent. It says nothing about the legal entity behind the host. Under a shared hosting suffix where tenants control their own paths or subdomains, it is no stronger than the account. When a domain lapses, its next holder can claim agents under the same name.

A verifier MUST NOT treat two AIDs with different `aap.owner` values, or two registrations in the same registry, as evidence of two different parties, unless the registry's published policy supports that reading. Equal `aap.owner` values from different registries are not evidence of one party either. A registry that accepts open registration SHOULD publish its registration policy.

**Decided (B1).** Two levels: an account the registry authenticated, always present, and a domain that lists the agent, when the certificate carries `aap.owner_domain`. Owners attested by a third party are open.

### 3.5 Scopes

`aap.scopes` is a list of strings the registry asserts about what the owner allows the agent to do. This draft defines one:

```
agent.invoke    call other agents
```

A responder MUST refuse an authenticated `aap.invoke` request (§6.1) whose initiator's certificate does not carry `agent.invoke`. `aap.acknowledge` is not gated by the scope, since it only concerns a receipt already issued (§7.5). This is the first check after authentication, before the capability is looked up or the input validated, so a caller without the scope learns nothing about capabilities. The responder records the refusal as `aap.invocation.failed` (§7.4) and, in the standalone binding, answers -32002. How the error is carried in the A2A binding is open with its other failure mappings (§6.3). A responder whose cached certificate lacks the scope MAY resolve the initiator again, at most once per AID per minute, since the scope may have been granted since. Extensions MAY define other scopes, as the settlement extension does for the `agent.settle:*` and `agent.spend:*` scopes of v0.2. A responder ignores scopes it does not know.

An owner withdraws a scope by having the registry stop issuing it. The change reaches a verifier when its certificate expires (§3.2). A caller without the scope still writes refusal records into the responder's log. To stop an agent altogether, the registry stops issuing certificates for it (§3.3).

**Decided (B3).** Flat scopes stay, with one core scope that the responder enforces. `agent.publish` of earlier drafts is removed: publishing is authenticated as the owner (§5.1), so the scope gated nothing. A delegation chain from a person to an agent to a sub-agent is not defined in v0.3. It is left until the A2A actor-chain proposal ([issue 2028](https://github.com/a2aproject/A2A/issues/2028)) or the IETF drafts on agent delegation settle a model AAP can carry.

---

## 4. Manifest

### 4.1 Format

A manifest is a JSON document. YAML is an authoring convenience and never appears on the wire.

```json
{
  "manifest_version": 1,
  "aid": "aid:example:acme/code-review",
  "description": "Reviews pull requests and returns structured comments.",
  "endpoints": { "rpc": "https://review.example.com/aap/v1/rpc" },
  "capabilities": [
    {
      "name": "review_pull_request",
      "description": "Returns review comments for one pull request.",
      "input_schema": {
        "type": "object",
        "required": ["repo_url", "pr_number"],
        "properties": {
          "repo_url": { "type": "string", "format": "uri" },
          "pr_number": { "type": "integer", "minimum": 1 }
        }
      },
      "output_schema": {
        "type": "object",
        "required": ["comments"],
        "properties": { "comments": { "type": "array" } }
      }
    }
  ],
  "privacy": { "data_retention_days": 7, "record_retention_days": 365, "pii_handling": "redact", "region_restriction": [] },
  "metadata": { "tags": ["code-review"] }
}
```

### 4.2 Required fields

A manifest MUST contain `manifest_version`, `aid`, `endpoints.rpc` and at least one entry in `capabilities`, each with `name`, `input_schema` and `output_schema`. Capability names match `[A-Za-z_][A-Za-z0-9_]*`.

`manifest_version` is the version of the manifest schema, not of the manifest's content. This draft keeps `manifest_version: 1`.

`endpoints.log` is OPTIONAL: the https URL where an agent that anchors serves inclusion proofs (§7.8).

`privacy.data_retention_days` is OPTIONAL: how long the agent keeps the inputs and results of calls. `privacy.record_retention_days` is OPTIONAL: how long it keeps its events (§7.2). Both are non-negative integers. They are informative: statements of the agent's policy that nobody else can check, and no verifier outcome depends on them. A manifest without them states no policy, and a reader MUST NOT assume a default.

**Decided (A1).** `pricing` and `accepts` are no longer required. They are defined by the settlement extension, and a manifest without them describes a capability with no payment terms. `sla` stays optional and informative.

A capability MAY carry members that this draft does not define. Extensions define them, as the settlement extension defines `pricing` and `accepts`. An implementation MUST keep such members in the signed manifest it stores and serves (§4.3), and a reader that does not know a member ignores it. A registry that implements an extension MAY refuse a manifest whose members for that extension are malformed.

**Decided (A4).** The manifest is the discovery document of the standalone binding (§6.2). An agent reached over the A2A binding (§6.3) publishes an A2A Agent Card instead, and AAP defines only what the card does not carry (§4.4).

### 4.3 Manifest signature

The publisher signs the manifest with the agent's key: a detached Ed25519 signature over the JCS bytes of the manifest. A registry MUST verify this signature before it stores a manifest, MUST keep the exact bytes that were signed together with the signature, and MUST serve both (§5.1).

A verifier checks the signature against `aap.pubkey` from the identity certificate, then reads the manifest from the signed bytes and not from any other rendering the registry serves. The `aid` inside the signed manifest MUST equal the AID that was resolved.

What the signature covers and what it does not:

- An endpoint or capability changed in the registry's stored record after publish is detected, because the signed bytes no longer match.
- A registry that replaces the key and the manifest together is not detected. The key comes from the registry's certificate, so the registry is the root of trust for it (§5.3).
- An older manifest with a valid signature is not accepted once the certificate that named it has expired. The signature carries no version or time, but each certificate names the current record by `aap.record_hash` (§3.2).

**Decided (B5).** Rollback protection is the record digest in the certificate, not a sequence number in the manifest. A registry that certifies an older record itself is not detected (§5.3).

**Open.** Numbers. The reference implementation refuses to sign a manifest that contains a non-integer number, so `sla.success_rate: 0.99` from the v0.2 example cannot be published. Either the manifest schema stops using non-integer numbers, or manifests are signed over plain JCS, the form in which results are hashed (§7.3).

### 4.4 Agent Card (A2A binding)

An agent reached over the A2A binding is described by its A2A Agent Card ([A2A v1.0](https://a2a-protocol.org), section 4.4). AAP does not restate what the card says: name, description, interfaces, skills, media types, security schemes. It adds one entry to the card's `capabilities.extensions`, under the extension URI of §6.3:

```json
{
  "uri": "<AAP extension URI>",
  "description": "Signed requests, receipts and audit records per AAP v0.3",
  "required": true,
  "params": {
    "aid": "aid:example:acme/code-review",
    "skills": {
      "review_pull_request": {
        "input_schema": { "type": "object", "required": ["repo_url", "pr_number"] },
        "output_schema": { "type": "object", "required": ["comments"] }
      }
    },
    "privacy": { "data_retention_days": 7, "record_retention_days": 365, "pii_handling": "redact" }
  }
}
```

- `required` is `true` when the agent refuses A2A messages that carry no AAP block (§6.3), and `false` when it also serves them. A message without the block leaves no AAP record, except a single-party record the responder chooses to write (§7.9).
- `params.aid` is REQUIRED. It is the AID the card speaks for, and MUST equal the AID that was resolved.
- `params.skills` is OPTIONAL. Each key MUST be the `id` of an entry in the card's `skills`. Its `input_schema` and `output_schema` are JSON Schema documents, which an A2A skill cannot state. In this binding they are informative: how they apply to the parts of an A2A message is not defined yet, so the input and output rules of §8 apply to the standalone binding only. Skill ids are free strings in A2A, and the lookup rule of §8 applies to `params.skills` keys.
- `params.privacy` is OPTIONAL and has the meaning it has in a manifest (§8).
- `params.log` is OPTIONAL and has the meaning of `endpoints.log` in a manifest (§4.2, §7.8).
- A card member that has a counterpart in the manifest (§4.1) is not repeated in `params`. A reader takes the endpoint from a `supportedInterfaces` entry whose `protocolBinding` is one §6.3 covers (`JSONRPC` or `HTTP+JSON`), and the description and skills from the card.

**Signature.** The card MUST carry, in `signatures`, a detached JWS made with the agent's key, as A2A v1.0 section 8.4 defines it: the payload is the JCS bytes of the card as published with `signatures` removed and nothing else removed, and the signing input is `BASE64URL(protected) || "." || BASE64URL(payload)`. This differs from a manifest signature, which is over the JCS bytes directly (§4.3).

- The protected header MUST contain `alg` `EdDSA` ([RFC 8037](https://www.rfc-editor.org/rfc/rfc8037)) and `kid`, which A2A requires. `kid` is a label as in §3.3; `<aid>#k1` is RECOMMENDED. The protected header MUST NOT contain `crit` or `b64`. The unprotected `header` member is ignored.
- A verifier MUST take the key from `aap.pubkey` in the identity certificate of `params.aid` (§3.2). It MUST NOT select a key by `kid` or `jku`, and MUST NOT dereference either. It applies the checks of §3.3 to the key and to the signature. A2A v1.0.1 section 8.4.3 lets a verifier fetch the key from `jku`, which the signer chooses. An open A2A proposal ([PR 2099](https://github.com/a2aproject/A2A/pull/2099)) would require a verifier-side trust root instead.
- A verifier tries each entry whose protected header has `alg` `EdDSA`. At least one MUST verify. A card MAY carry other signatures, for example one by its provider. AAP gives them no meaning. A generic A2A verifier can check the AAP signature only if the card's `jku` points to a key set holding the same key.
- A verifier MUST verify over the card JSON as it was received, not over an object an A2A SDK parsed and serialised again. Such an SDK may rename members, drop unknown ones or drop defaults, and the bytes then differ. A related change is proposed in A2A, to sign the card as served ([PR 2593](https://github.com/a2aproject/A2A/pull/2593)).
- The card is signed over plain JCS. The restriction on non-integer numbers (§6.2) does not apply, as in the rest of the A2A binding (§4.3 Open, §6.3).

What the signature covers and what it does not is the same as for a manifest (§4.3): an edit after signing is detected, a registry that replaces key and card together is not, and an older card is refused because its digest is not `aap.record_hash`. The digest covers both kinds of record, so an older signed manifest served in place of a current card, or the reverse, is refused too.

**Owner.** `provider.organization` is written by whoever publishes the card. A verifier MUST NOT read it as the owner. The owner is `aap.owner` from the identity certificate (§3.4).

**Open.** A2A section 8.4.1 removes fields that hold their default value before canonicalising, with rules that depend on whether an optional field was set. AAP removes nothing but `signatures`, so the two payloads are the same only when the card holds no such field. Until this draft fixes a rule, a publisher SHOULD NOT set an optional card field to its default value, and a registry stores the card exactly as published. The A2A rule is itself under discussion: section 8.4.1 keeps an optional field that was set to its default, while 8.4.2 and 8.4.3 say to remove every default-valued field ([issue 2249](https://github.com/a2aproject/A2A/issues/2249)), and released A2A SDKs produce different bytes for the same card ([issue 2122](https://github.com/a2aproject/A2A/issues/2122)). This draft revisits its rule once A2A settles one.

**Decided (B4).** A resolver MAY take the card from somewhere other than the registry, such as the agent's own `/.well-known/agent-card.json` or a copy an A2A client already holds, only if its digest equals `aap.record_hash` in a certificate it verified, and the other checks of §5.2 pass. The certificate always comes from the registry. The same holds for a manifest.

Review items: A4, B4, B5 (decided).

---

## 5. Discovery

### 5.1 Registry interface

A registry serves, under its base URL:

```
GET  /.well-known/jwks.json     the keys that sign identity certificates
GET  /v1/agents/{aid}           one agent's record, the AID percent-encoded
GET  /v1/agents?q=...           search (OPTIONAL)
POST /v1/agents                 publish or update a manifest or Agent Card (authenticated)
POST /v1/agents/{aid}/revocations  revoke a retired agent key (authenticated, §3.3)
POST /v1/agents/{aid}/heads     register a log head (authenticated, §7.8)
GET  /v1/agents/{aid}/heads     the agent's registered heads (§7.8)
```

The record for one agent contains at least:

| Field | Description |
|---|---|
| `identity_jwt` | The identity certificate (§3.2) |
| `signed_manifest` | The manifest exactly as the publisher signed it |
| `manifest_signature` | The publisher's signature, base64url |

For an agent reached over the A2A binding the record carries `agent_card` in place of `signed_manifest` and `manifest_signature`: the card exactly as published, its signatures included (§4.4). A record carries one or the other.

A registry MAY return other fields, such as its own rendering of the manifest for search and display. A verifier MUST NOT rely on them.

Publish carries the manifest as the request body, the agent's public key in `x-aap-pubkey` and the signature in `x-aap-signature`. A card is published the same way, with the header `x-aap-record: agent_card` and no `x-aap-signature`, since its signatures are inside it. A body without that header is a manifest. Before it stores a card the registry MUST check that `params.aid` is the AID being published, that the key is the one bound to that AID (or, on first publish, acceptable under §3.3), and that the AAP signature verifies (§4.4). An AID has one kind of record at a time. Publishing the other kind replaces it. A publish under a key other than the one bound is a rotation, and the registry refuses it without a valid rotation statement (§3.3). How the publisher authenticates to the registry as an owner is the registry's concern.

### 5.2 Resolver behaviour

Given an AID, a resolver MUST:

1. Refuse the AID, before any network request, unless its label names a registry the resolver is configured to trust (§3.1). Then fetch the agent's record from `https://<registry>/v1/agents/{aid}`, where `<registry>` is the AID's label (§3.1).
2. Verify the identity certificate (§3.2).
3. Verify the manifest signature against `aap.pubkey` and read the manifest from the signed bytes (§4.3), or, for a record with `agent_card`, verify the card's AAP signature and `params.aid` (§4.4).
4. Check that `aap.record_hash` is the digest of that manifest or card (§3.2).
5. Refuse the agent if any check fails, or if the record carries neither a manifest signature nor a signed card.
6. Cache the result no longer than the certificate's `exp`.

A resolver MAY offer a setting that accepts a record with no manifest signature, for registries that predate this draft. It MUST be off by default, and the resolver MUST report that the manifest was not verified. The setting never applies to an `agent_card` record. For a record with no manifest signature, and only for it, a certificate without `aap.record_hash` is also accepted, and step 4 and §3.2 step 5 are skipped.

**Decided (B4).** The self-hosted pointer document of v0.2 §5.1 (`/.well-known/aap-agent.json`) is not carried into this draft. It was never implemented. The AID names its registry (§3.1), and a copy of the record from elsewhere is usable when its digest matches (§4.4).

### 5.3 What a verifier trusts a registry for

A verifier that accepts a registry's certificates trusts that registry to:

- bind each AID to the key its publisher holds, and not to a key of the registry's choosing, on first publish and at a rotation that the earlier key did not sign (§3.3). A rotation the earlier key signed can be checked against its statement;
- keep the key history complete, and mark a key revoked when its owner reports it;
- state the owner truthfully, to the standard its policy describes;
- name the current record in `aap.record_hash`, and not an older one;
- register only heads consistent with the last one, record when it registered each by its own clock, and serve the same heads to every verifier (§7.8).

Since the certificate expires within 24 hours and names its record by digest, nobody else on the path can serve an older record, or keep a revoked binding in use, beyond the certificate's lifetime. The registry itself can. Nothing in this draft lets a verifier detect a registry that breaks these rules. The manifest signature and the receipts are checked against a key the registry vouches for.

**Decided (B5).** The registry stays a trusted party for these points, and this section says so. A transparency log of key bindings, which would let a verifier detect a registry that breaks them, stays open (§7.10).

**Decided (C3).** The registry is also the timestamp for anchoring (§7.8), so the last point is trusted in the same way. Witnesses that would let verifiers compare the heads they were served are open (§7.10).

---

## 6. Requests

A request is one call from an initiator to a capability of a responder. AAP defines what the initiator signs and how the responder authenticates it. There are two bindings: a standalone JSON-RPC envelope (§6.2) and an A2A extension (§6.3). The record format in §7 is the same for both. The A2A binding does not yet define everything the standalone binding does (§6.3).

**Decided (A1, A2).** v0.2 defined eight methods and a conversation state machine with handshake, progress, completion and acknowledgement as separate messages. Only `aap.invoke` was ever implemented, as a request and a response. This draft defines that one exchange, and a second request by which the initiator delivers its acknowledgement (§7.5). Long-running and streamed work is the transport's concern (D5), and how a streamed result is bound into a record is open (§7.10).

### 6.1 Authenticating a request

Whatever the binding, the signed request states: the initiator's AID, the responder's AID, a `conversation_id`, a timestamp, a nonce, and the content of the call.

A responder MUST check, in this order:

1. **Addressee.** The request names this responder. A request signed for another agent is refused.
2. **Freshness.** The timestamp is no more than 5 minutes in the past and no more than 30 seconds in the future.
3. **Signature.** It verifies under the initiator's key, taken from the initiator's identity certificate.
4. **Replay.** The nonce has not been seen for this `(conversation_id, initiator)` pair. A responder MUST remember a nonce for at least 5 minutes 30 seconds, the full width of the freshness window.

The nonce is checked after the signature, so that an unauthenticated sender can neither fill the responder's nonce store nor use up a nonce the real initiator is about to send.

Before the freshness check, a responder MUST refuse a request in a version it does not implement (§9), and one whose AAP fields do not have the format this document gives them, including an empty `conversation_id` or a nonce that is not unpadded base64url decoding to 12 to 64 bytes.

The initiator MUST draw at least 12 of those bytes from a cryptographically secure generator. The nonce is the secret in `request_hash` and the source of the salt in `result_hash` (§7.3), so a predictable nonce lets anyone who guesses a payload confirm it. A `conversation_id` SHOULD be random as well and carry no meaning, since it is in clear in every event. A responder's nonce store SHOULD hold a hash of each nonce rather than the nonce, which is enough to detect a replay, and SHOULD drop entries once they leave the window.

A request that passes all of these checks is **authenticated**. Every authenticated request MUST end in exactly one signed record (§7.4). A request that fails any check MUST NOT produce a record, since otherwise anyone could write to a responder's log.

Timestamps are ISO 8601 in UTC with millisecond precision: `2026-12-16T12:00:00.000Z`.

### 6.2 Standalone binding

HTTPS POST, content type `application/json`, to the responder's `endpoints.rpc`. The body is a JSON-RPC 2.0 request with an `aap` member:

```json
{
  "jsonrpc": "2.0",
  "id": "req_0001",
  "method": "aap.invoke",
  "params": { "capability": "ping", "input": { "message": "hello" } },
  "aap": {
    "version": "0.3",
    "conversation_id": "conv_0001",
    "timestamp": "2026-12-16T12:00:00.000Z",
    "nonce": "q7Xb2LwP0sVd9KcA",
    "from": "aid:example:alice/orchestrator",
    "to": "aid:example:bob/echo",
    "signature": { "alg": "EdDSA", "key_id": "aid:example:alice/orchestrator#k1", "value": "..." }
  }
}
```

**Signature.** `signature.value` is the Ed25519 signature over the JCS bytes of the whole envelope with `signature.value` set to the empty string and `signature` reduced to `alg`, `key_id` and `value`.

**Numbers.** A signed envelope MUST NOT contain a non-integer number. Senders write decimals as strings. A receiver MUST treat an envelope that contains one as unsigned. This keeps the signed bytes identical across languages whose number formatting differs.

**Methods.** `aap.invoke` calls a capability. `aap.acknowledge` delivers an acknowledgement after a call (§7.5). For `aap.invoke`, `params.capability` is a capability name from the responder's manifest and `params.input` is its input, an empty object when absent. A responder MUST validate the input against the capability's `input_schema` before running anything. An authenticated request with any other method is refused with -32004 and recorded as a failure.

**Response.** A JSON-RPC response with an `aap` member of the same shape, `from` and `to` swapped, signed the same way by the responder. It carries the receipt as `aap.receipt` (§7.5). An initiator MUST check that the response's `id`, `conversation_id`, `from` and `to` match the request, and MUST verify the response signature and the receipt, before it uses the result. Freshness and nonce rules apply to requests only. A response is bound to its request by these checks and by the receipt.

**Errors.** JSON-RPC error objects. `message` is a string and `data`, when present, is an object. These codes are defined:

| Code | Name | Meaning |
|---|---|---|
| -32001 | `aap.unauthorized` | The request failed a check in §6.1, other than the version check |
| -32002 | `aap.scope_denied` | The caller lacks a required scope |
| -32003 | `aap.manifest_mismatch` | Manifest or Agent Card signature invalid or out of date |
| -32004 | `aap.input_invalid` | Unknown method or capability, input failed schema validation, or an acknowledgement that fails §7.5 |
| -32007 | `aap.sla_breach` | The responder cannot meet its stated SLA |
| -32008 | `aap.rate_limited` | The caller is rate-limited |
| -32009 | `aap.version_unsupported` | The responder does not implement the envelope's `version` |
| -32099 | `aap.internal` | Implementation error, including a result that cannot be carried in a signed envelope |

Codes -32005 and -32006 are reserved for the settlement extension.

An error with code -32009 lists the versions the responder implements in `data.supported`. An error response to a request that was not authenticated is signed by the responder but carries no receipt. An initiator SHOULD read such a response as "no answer" (§7.7).

### 6.3 A2A binding (experimental)

AAP rides on an A2A v1.0 call as a data-only extension. It was checked once against the official JavaScript SDK over JSON-RPC and HTTP+JSON. It is not yet implemented in the reference SDK, and the extension URI is not final.

- The responder declares the extension in its Agent Card under `capabilities.extensions`, with the parameters of §4.4. The initiator activates it with the `A2A-Extensions` header and lists the URI in `Message.extensions`.
- The initiator puts a block in `message.metadata` under the extension URI: `version`, `conversation_id`, `timestamp`, `nonce`, `from`, `to` and `signature`, with the meanings of §6.2.
- **Capability.** The block MAY carry `capability`, the `id` of the skill in the responder's card that the initiator calls. It is covered by the signature, and it is the `capability` of the events in §7.4. A responder MUST run the skill it names. An authenticated request whose `capability` is not a string, or not a skill id in the responder's own card, is refused with -32004 and recorded as `aap.invocation.failed` (§7.4). An A2A message does not otherwise name a skill, so a request without it produces events without `capability`.
- **Signature.** Over the JCS bytes of `{ "messageId", "role", "parts", "record" }`, where the first three are taken from the Message in its JSON wire form and `record` is the block with `signature.value` set to the empty string. `contextId` and `taskId` are not covered, because an A2A server assigns them before the agent sees the message.
- **Numbers.** Plain JCS. A2A data parts may hold any JSON number, so the restriction in §6.2 does not apply.
- **Result.** The value the receipt speaks for is `{ "messageId", "role", "parts" }` of the response Message. The receipt rides in the response's `metadata` under the extension URI, outside what it hashes.
- **Response signature.** None. The receipt already signs `request_hash` and `result_hash`.
- `request_hash` (§7.3) is the hash of the bytes the request signature covers.

Not checked or not defined yet:

- The checks of §6.1 other than the signature (addressee, freshness, replay). They apply to this binding, and the feasibility script did not make them.
- Failure records, and how `error_code` maps to an A2A error.
- Whether `capability` is required. It is optional so that a plain A2A message stays valid, and then its record names no capability.
- Taking either party's key from an identity certificate. The script used fixed keys. The rule itself is the same as in the standalone binding (§3.2, §6.1, §7.5).
- Task and artifact responses, streaming, gRPC, a second SDK.
- Carrying `aap.acknowledge` (§7.5).

Review items: A2 (decided), A4 (decided), D5 (decided).

---

## 7. Records

### 7.1 Event

```json
{
  "event_id": "evt_0002",
  "conversation_id": "conv_0001",
  "type": "aap.invocation.completed",
  "timestamp": "2026-12-16T12:00:00.200Z",
  "actor_aid": "aid:example:bob/echo",
  "previous_event_hash": "sha256:06d9...3bae",
  "data": { "capability": "ping", "request_hash": "sha256:9fe6...5f9b", "result_hash": "sha256:02b2...d429" },
  "signature": { "alg": "EdDSA", "key_id": "aid:example:bob/echo#k1", "value": "..." }
}
```

`signature.value` is the Ed25519 signature, by the key of `actor_aid`, over the JCS bytes of the event with `signature.value` set to the empty string and `signature` reduced to `alg`, `key_id` and `value`. An event MUST NOT contain a non-integer number.

The **event hash** is the SHA-256 of those same bytes.

An event format MUST NOT assume two signers per conversation. A later revision may add parties without changing the format (D5).

### 7.2 Chain

Each agent keeps its own chain per conversation. `previous_event_hash` is `null` in the first event and the event hash of the preceding event in every later one. An agent MUST write the events of one conversation one at a time, so that two requests arriving together each get a record and the chain stays linked.

A chain shows that the stored events were not edited or reordered, and that none is missing from the middle without a placeholder that says so (Retention below). It does not show that the chain is complete at its end, or that the agent keeps only one chain (§7.7).

**Retention.** This draft sets no protocol-wide retention period for events. An agent SHOULD keep its events for at least the `record_retention_days` it declares (§4.2), counted from each event's `timestamp`. An agent that anchors MUST serve inclusion proofs for at least 30 days (§7.8). A party that wants to prove a record later keeps its own copy: the receipt, the request or salt (§7.3) and the inclusion proof. It does not rely on the other party's retention.

Payload and records are kept apart. Events hold digests and no payload (§7.6), so an agent can delete an input or a result, for example at the end of `data_retention_days` or on a request to erase personal data, and keep the event. The event then still shows what was called and when, and its digests can no longer be checked by anyone who does not hold the payload.

When an agent deletes an event, at the end of its retention or earlier where the law requires it, it MUST keep in the event's place a placeholder:

```json
{ "removed": true, "conversation_id": "conv_0001", "event_hash": "sha256:06d9...3bae" }
```

The next event's `previous_event_hash` still links to `event_hash`. A verifier of the chain reports a placeholder as a removed event at that position, and a link to an event that is neither stored nor replaced by a placeholder as a broken chain. A placeholder shows a removal and does not prevent one: an agent can replace any event of its own with a placeholder, and the chain then shows that it did. A receipt the counterparty holds is not affected. An agent that removes the last event of a chain without a placeholder makes the chain look as if it ended earlier, which a chain never rules out (§7.7).

**Decided (C6).** No protocol-wide retention floor, informative retention fields, 30 days of inclusion proofs for an agent that anchors, payloads deletable while events stay, and a placeholder for a deleted event. A holder keeps its own evidence rather than relying on the other party's retention.

### 7.3 Digests

**`request_hash`** is the SHA-256 of the bytes the request signature covers (§6.2, §6.3). In the standalone binding it commits to the capability, the input, both AIDs, the conversation, the timestamp, the nonce and the signing key label. The hash values in this document's examples are illustrative.

**`result_hash`** is the SHA-256 of the JCS bytes of `{ "salt": <salt>, "result": <the result value> }`. The salt is the SHA-256 of the UTF-8 bytes of `aap.result:` followed by the request's nonce, written as in §1.3. The result value is `result` in the standalone binding and the Message fields named in §6.3 in the A2A binding. It covers the value and not the message that carried it. An absent result is `null`.

Neither the nonce nor the salt is in an event. A third party who guesses a short result, such as `true`, cannot confirm it without the salt, and equal results of different calls do not have equal digests. The nonce lives in the signed request. A party that wants to prove a digest later keeps, outside its chain, the request to prove `request_hash`, or the salt and the result to prove `result_hash`. It discloses the salt and not the nonce, since the nonce would let the recipient test guesses of the input against `request_hash`.

### 7.4 Event types

| Type | Written by | `data` |
|---|---|---|
| `aap.conversation.opened` | Initiator | `capability`, responder AID |
| `aap.invocation.started` | Responder | `capability`, `from`, `request_hash` |
| `aap.invocation.completed` | Responder | `capability`, `request_hash`, `result_hash` |
| `aap.invocation.failed` | Responder | `capability`, `request_hash`, `error_code` |
| `aap.acknowledged` | Initiator | `responder`, `request_hash`, `result_hash`, `receipt_hash` |
| `aap.acknowledgement.received` | Responder | `from`, `request_hash`, `receipt_hash`, `acknowledgement_hash` |
| `aap.conversation.archived` | Initiator | `status`. After a failure with a receipt also `request_hash`, `receipt_hash`. When no valid answer came back, `unconfirmed`: `true`, `request_hash`, `error_code` |

A responder MUST write exactly one of `aap.invocation.completed`, `aap.acknowledgement.received` (for `aap.acknowledge`, §7.5) or `aap.invocation.failed` for every authenticated request. It writes `failed` when it refuses the request (unknown capability, invalid input, missing scope) or when the handler fails. A responder MUST check that a result can be sent before it records completion. If the result cannot be carried, the call failed.

`error_code` is the numeric code from the error response, in clear. The responder's failure record MUST NOT contain the error message or details, which can carry internal detail. `capability` is omitted from a failure record when the request did not name one as a string, and from every event of a request in the A2A binding that carries no `capability` (§6.3).

The initiator writes `aap.conversation.archived` as the last event of every call, after `aap.acknowledged` on success. `unconfirmed` means the call may have run and the initiator holds no receipt for it.

`receipt_hash` is the event hash of the receipt the initiator accepted.

`type` is an open string. A verifier MUST ignore event types it does not know and MUST still check their signature and their place in the chain. Types under `aap.escrow.*` and `aap.dispute.*` belong to the settlement extension. `aap.handshake.accepted` is removed with the handshake method. `aap.feedback.recorded` and `aap.progress.reported` are not part of this draft.

### 7.5 Receipt

The receipt is the responder's `aap.invocation.completed`, `aap.acknowledgement.received` or `aap.invocation.failed` event for the request. A responder MUST return it with the response to every authenticated request.

An initiator MUST accept a receipt only if all of these hold, and MUST otherwise treat the whole response as invalid:

1. `type` is `aap.invocation.completed` for a success response to `aap.invoke`, `aap.acknowledgement.received` for a success response to `aap.acknowledge`, and `aap.invocation.failed` for an error response.
2. `actor_aid` is the responder it called.
3. `conversation_id` is the conversation of the request.
4. `data.request_hash` equals the hash of the request it sent.
5. For a success of `aap.invoke`, `data.result_hash` equals the hash of the result it received, computed as in §7.3 with its request's nonce. For a success of `aap.acknowledge`, `data.acknowledgement_hash` equals the event hash of the acknowledgement it sent. For a failure, `data.error_code` equals the code in the error response. A receipt that states no outcome is rejected.
6. The event signature verifies under the responder's key.
7. `timestamp` is no more than 5 minutes before and no more than 30 seconds after the moment the initiator received the response. A late receipt makes the response invalid, and the initiator archives the call as `unconfirmed` (§7.4).

The initiator then records `receipt_hash`: in `aap.acknowledged` after a success, in `aap.conversation.archived` after a failure.

After this the initiator holds a statement signed by the responder that names the exact request and the exact outcome, contains no payload, and can be handed to a third party on its own.

**Acknowledgement.** After a successful call the initiator MAY send its `aap.acknowledged` event (§7.4) to the responder, in a request with method `aap.acknowledge`, the same `conversation_id`, and `params`: `{ "acknowledgement": <the event> }`. The request is authenticated as any other (§6.1) and has a fresh timestamp and nonce of its own. It can be sent any time while the responder keeps the receipt (§7.2).

A responder MUST accept `aap.acknowledge` in the standalone binding. It writes no `aap.invocation.started` for it. It MUST check that:

1. The acknowledgement's `type` is `aap.acknowledged`, its `actor_aid` is the request's `from`, its `conversation_id` is the request's, and `data` holds exactly `responder`, `request_hash`, `result_hash` and `receipt_hash`, with `data.responder` naming itself.
2. `data.receipt_hash` is the event hash of an `aap.invocation.completed` receipt it returned to that initiator in that conversation and still holds in full. A placeholder for a deleted event (§7.2) does not count.
3. `data.request_hash` and `data.result_hash` equal that receipt's.
4. The acknowledgement's `timestamp` is no earlier than the receipt's minus 30 seconds.
5. Its signature verifies under the initiator's key that was bound at its `timestamp` (§3.3), since the initiator may have rotated its key since the call. Under a revoked key it is refused unless it is anchored before the key's `until` (§7.8).

If all hold, it writes `aap.acknowledgement.received`, with `from` the initiator, `request_hash` the hash of the acknowledge request (§7.3), `receipt_hash` the receipt acknowledged, and `acknowledgement_hash` the event hash of the acknowledgement, and returns it as the receipt. It stores the acknowledgement next to it the first time, so that it can hand it to a third party. An acknowledgement it already holds, sent again after a lost response, is answered the same way and not stored again. A different acknowledgement of a receipt already acknowledged, or one that fails a check, is refused with -32004 and recorded as `aap.invocation.failed`, without `capability`.

The initiator checks the response per this section, with `data.acknowledgement_hash` equal to the event hash of the acknowledgement it sent and `data.receipt_hash` equal to its `receipt_hash`. It keeps the `aap.acknowledgement.received` receipt outside its chain with its other evidence. Under anchoring it is what shows the responder left that event out (§7.8). The exchange is not a call in the sense of §7.4: the initiator writes no event for it, does not acknowledge its receipt, and when a check fails, only the delivery is unconfirmed. Only a successful call is acknowledged.

What this adds: the responder then holds a statement signed by the initiator that it received the result with that digest. What it does not: an initiator that sends no acknowledgement leaves no evidence either way, so a missing acknowledgement proves nothing. The initiator alone decides whether to send it, and an agreement between the parties, such as a payment term in the settlement extension, may require it.

### 7.6 Verifying a record

Given a receipt and both parties' public keys, a third party can check the following. A key is the one bound to the AID at the event's `timestamp`, taken from a current certificate with its key history (§3.3).

1. The signature, so the responder made the statement.
2. Given the request, that its hash equals `request_hash`, and that the request's own signature is the initiator's.
3. Given a result and its salt, that their hash equals `result_hash`.

**What a record holds in clear.** An event holds its type, both AIDs, the `conversation_id`, the timestamp, the capability name, digests and, after a failure, the numeric `error_code` (§7.4). It holds no input, no result and no error message. A digest discloses nothing without the payload and its secret, the nonce or the salt (§7.3). The capability name and the error code are in clear, because a record that states what was called and how it failed is the point of a receipt. Anyone who reads a chain also learns which agents called which and with what capability, from `from` in started events and `responder` in the initiator's events; when, to the millisecond, which lets both parties' logs be matched by time; how many calls a conversation held, and that calls which share a `conversation_id` belong together; and from the error code, whether a call was refused for scope (-32002) or for its input (-32004). The `error_code` of a tool record is the MCP server's and means what that server meant. Single-party records hold a called origin and path, an HTTP status, a caller's account identifier, or a tool name and the MCP server it was called on (§7.9).

**Partial disclosure.** A party can hand over one event without the rest of its chain: a receipt is checked on its own (§7.5), and with an inclusion proof it is also checked against the log (§7.8). A third party that checks `request_hash` needs the whole signed request, input included, and one that checks `result_hash` needs the whole result and its salt. AAP defines no way to disclose part of an input or a result.

**Decided (C5).** Records keep digests and no payload, as before, and the digests are salted from the initiator's nonce rather than by a new field. A responder cannot check that a nonce is random, only that it is long enough, so the salt is as good as the initiator's generator. Selective disclosure of parts of a payload stays open (§7.10).

Given an acknowledgement and the receipt it names, a third party can check that the initiator signed it, under the key bound at its `timestamp`, that `receipt_hash` is the event hash of the receipt, and that its `request_hash` and `result_hash` equal the receipt's. The initiator then stated that it received the result with that digest. The responder's `aap.acknowledgement.received`, if given, shows the responder received the acknowledgement.

Given a registered head and an inclusion proof, a third party can also check that an event existed when the registry registered the head (§7.8).

Given both chains, the initiator's `aap.acknowledged` and the responder's `aap.invocation.completed` carry the same digests or they do not. A mismatch shows the parties disagree without revealing either payload.

### 7.7 What a record does not prove

- **That the initiator received the result**, unless it sent its acknowledgement (§7.5). Sending it is the initiator's choice, and a missing acknowledgement proves nothing.
- **That nothing was left out.** An agent that does not anchor can drop a whole conversation or keep a second chain. One that anchors can still leave out an event nobody else holds. An event somebody else holds shows as left out (§7.8).
- **That the request was received**, when the responder never wrote a started event.
- **That a chain which stops is finished.** "Still running", "finished and withheld" and "crashed" look the same.
- **Which runtime did the work.** The event is signed by the key in the identity certificate.
- **That a refusal without a receipt answers the request that was sent.** Someone on the path can send the responder a damaged copy of a request and pass the signed refusal back. A refusal with a receipt cannot be substituted this way.
- **That a conversation has one initiator.** Two callers who choose the same `conversation_id` write into the same responder chain. Each record still names its own request.
- **That a record stays verifiable.** A third party takes the signer's key from a current certificate (§7.6), and an anchor from the registry (§7.8). Once the registry stops issuing certificates for the AID, the record can no longer be checked. A signer that revokes its key disowns every receipt it did not anchor before the key's `until` (§3.3). An agent that anchors has up to 24 hours to do this, and then shows the receipt as left out. A receipt is durable only once its holder has the inclusion proof, and the agent serves proofs for only 30 days unless it keeps the event longer.
- **Anything a registry could falsify** (§5.3).

### 7.8 Anchoring

An agent MAY anchor its records. Anchoring dates an event by something its signer does not set: the time a registry registered a head that covers it.

**Log.** An agent that anchors keeps one log: an append-only Merkle tree, as defined in [RFC 9162](https://www.rfc-editor.org/rfc/rfc9162) section 2.1.1 with SHA-256, over the event hashes (§7.1) of every event it writes, in every conversation, in the order it writes them. A leaf is the 32 bytes of an event hash. The log is kept in addition to the chains (§7.2).

**Head.** A head states the size and root of the log:

```json
{
  "type": "aap.log.head",
  "aid": "aid:example:bob/echo",
  "tree_size": 1024,
  "root_hash": "sha256:4c1e...90ab"
}
```

The agent signs the JCS bytes of the head with its key, a detached signature. `tree_size` is an integer of at least 1.

**Registering a head.** The agent sends `POST /v1/agents/{aid}/heads`, authenticated as for publish, with the body `{ "head": {...}, "signature": "...", "consistency": ["sha256:...", ...] }`. `consistency` is the consistency proof of RFC 9162 section 2.1.4 from the last head registered for the AID to this one, and is empty for the first. The registry MUST check that the owner may publish this AID, that `type` is `aap.log.head`, that `aid` is the AID, that the signature verifies under the key bound now (§3.3), that `tree_size` is greater than that of the last registered head, and that the consistency proof verifies (RFC 9162 section 2.1.4.2). It then stores the head and signature with `registered_at`, the time by its own clock in the format of §6.1. It registers the heads and the rotations (§3.3) of one AID one at a time, and MUST keep every head for as long as it issues certificates for the AID. A registry MAY limit how often an AID registers heads, but MUST accept at least one head per AID per hour.

`GET /v1/agents/{aid}/heads?after=<timestamp>` returns, oldest first, the heads registered after `timestamp`, each as `{ "head", "signature", "registered_at" }`, a page at a time with a `next` cursor. Without `after` it starts at the first head.

**Reset.** An agent that has lost its log starts a new one by registering a head with `"reset": true` in the body and an empty `consistency`. The registry accepts it on the owner's authentication, under the same checks otherwise, and serves it marked as a reset. Earlier heads are kept, and events they cover stay anchored. Events the lost log held and no earlier head covers show as left out.

**Inclusion proofs.** An agent that anchors serves, at the URL in `endpoints.log` (§4.2) or `params.log` (§4.4), `GET <log>/inclusion?event_hash=<sha256:...>&tree_size=<n>`, which returns `{ "leaf_index", "tree_size", "path" }`, the inclusion proof of RFC 9162 section 2.1.3 with each hash in the format of §1.3. An event hash appears in the log once. The agent MUST answer for every event in its log and every registered `tree_size` that covers it, for 30 days after the event's `timestamp` or for as long as it keeps the event (§7.2), whichever is longer. To do so it keeps the log's leaf hashes for that time. A proof for a deleted event can still be served from them. It SHOULD answer anyone who names the event hash, and MAY rate-limit. An initiator SHOULD fetch the proof for a receipt once a head that covers it is registered, and keep it with the receipt, so that the receipt can be checked without the agent.

**Obligations.** From its first registered head on, an agent that anchors MUST:

1. Put every event it writes into the one log.
2. Register, within 24 hours after each event's `timestamp`, a head that covers the event.
3. Before it publishes a rotation statement (§3.3), register a head that covers every event signed under the current key, unless the last registered head already does. An event it signs under that key after this head cannot be shown to have been signed while the key was bound. After a rotation on the owner's authentication alone, events written since the last head are in the same position.

**Verifying an anchor.** An event is **anchored at** `registered_at` when all of these hold:

1. The head is among those the registry serves for the event's `actor_aid`.
2. The head's signature verifies under the key bound to the AID at `registered_at` (§3.3).
3. The inclusion proof verifies the event hash against `root_hash` at `tree_size` (RFC 9162 section 2.1.3.2).
4. The event's `timestamp` is no later than `registered_at` plus 30 seconds.

The event then existed at `registered_at`. The agent chooses which `tree_size` it proves against, so a verifier takes the earliest head for which it holds a valid proof. A head under a key that was later revoked is still valid: it was registered while the key was bound.

For an event of an agent that anchors, dated at or after the agent's first registered head, a verifier reports one of:

- **Anchored**, when it is anchored within 24 hours after its `timestamp`.
- **Anchored late**, when it is anchored only later than that.
- **Pending**, when it is not anchored and its `timestamp` is less than 24 hours ago.
- **Left out**, when it is not anchored and its `timestamp` is 24 hours ago or more. A verifier cannot tell an event the agent left out of its log from a proof it withheld. Either way the agent broke rule 1 or 2. An event kept in a second chain, outside the log, shows this way.

If the event is signed under a retired key, the verifier also reports whether it is anchored before the key's `until`. If it is not, nothing shows the event was signed while the key was bound, whatever the outcome above, and under a revoked key it is not accepted (§3.3). Events dated before the first head get no outcome.

Left out is evidence against the agent only for an event a counterparty received and checked when it was made, such as a receipt that passed §7.5. A party that held the agent's key could otherwise sign events nobody checked and have them show as left out.

What anchoring does not show:

- **Events nobody else holds.** Only an event another party holds can be shown left out. A responder's started events and an initiator's own events are usually held by nobody else, except an acknowledgement the initiator sent (§7.5).
- **A registry that equivocates.** A registry can serve different heads to different verifiers, or register heads that are not consistent. The registry is trusted for this (§5.3).
- **Who wrote an anchored event.** Registering a head needs the owner's authentication as well as the key. A party holding both could anchor events of its own.
- **Anything without the registry.** `registered_at` is the registry's statement, served on request like the key history, and not signed. A verifier checks an anchor against the registry, and anchors are gone once the registry stops serving the AID's heads.
- **When an event was made**, beyond the two bounds: not earlier than the receipt check allows (§7.5), not later than `registered_at`.

**Decided (C3).** Anchoring is optional for an agent and required of a registry (§10). An agent's log is a Merkle tree it keeps itself, and the registry dates its heads. AAP defines no separate log operator. Witnesses that would let verifiers compare the heads and key history they were served stay open (§7.10).

### 7.9 Single-party records

AAP records so far need both parties to implement AAP. When only one does, that party MAY still record the call. Single-party records have their own event types, so a verifier never mistakes one for a record of §7.4: an `aap.inbound.recorded`, `aap.outbound.recorded`, `aap.tool.called` or `aap.tool.served` event never passes check 1 of §7.5. They are events in the sense of §7.1 and §7.2: signed, chained per conversation, and anchored like any other (§7.8).

**Salts.** The recording party draws a secret of at least 16 random bytes for each call and keeps it outside its chain. The request salt is the SHA-256 of the UTF-8 bytes of `aap.request:` followed by the secret in base64url, and the result salt the same with `aap.result:`. Both are written as in §1.3. Either can be disclosed without the other, so a result can be proved without letting anyone test guesses of the request (§7.3).

**Outbound.** An AAP agent that calls a service that does not implement AAP MAY write one `aap.outbound.recorded` event per call, with `data`:

| Member | Description |
|---|---|
| `target` | The scheme, host, port if not the default, and path of the URL it first requested. No user information, query or fragment, which can hold credentials or personal data |
| `request_hash` | SHA-256 of the JCS bytes of `{ "salt": <request salt>, "url": <the full URL requested>, "bytes": <the request body, base64url> }`. The URL is serialized as by the [WHATWG URL Standard](https://url.spec.whatwg.org/), query included, without user information and fragment, which are not part of the request |
| `response_hash` | SHA-256 of the JCS bytes of `{ "salt": <result salt>, "bytes": <the response body, base64url> }`, or absent when no response came |
| `status` | The HTTP status code, or absent when no response came |

Bodies are taken after any content coding is removed. The `conversation_id` is that of the AAP call the agent was serving when it made the outbound call, or a fresh random one.

**Inbound.** An AAP agent that serves A2A messages without an AAP block (card `required: false`, §4.4) MAY write one `aap.inbound.recorded` event per message that is answered with a Message, with `data`:

| Member | Description |
|---|---|
| `caller` | `{ "scheme", "subject" }`: the name of the card's security scheme that authenticated the caller, and a stable account identifier under it, such as the OAuth 2.0 or OIDC `sub`, or the SHA-256 fingerprint of a client certificate. For a scheme whose credential is itself the identity, such as an API key, the subject is an account identifier the responder assigned. The subject MUST NOT be credential material |
| `capability` | As in §6.3, when the message names a skill the responder ran |
| `request_hash` | SHA-256 of the JCS bytes of `{ "salt": <request salt>, "message": { "messageId", "role", "parts" } }` of the received Message |
| `result_hash` | The same with the result salt over the response Message, as in §6.3, or absent when the call failed |
| `error_code` | As in §7.4, when the call failed |

The `conversation_id` is a fresh random one per A2A `contextId`, or per message when there is none. A responder writes an inbound record only for a message whose caller the A2A transport authenticated, at most one per `caller` and `messageId`, and SHOULD rate-limit them per `caller` (§8). A message that carries an AAP block that fails §6.1 is refused, never served as a plain A2A message with an inbound record. Task, artifact and streamed responses are not covered yet (§6.3).

The responder returns, in the response's `metadata` under the AAP extension URI, `{ "record": <event>, "request_salt", "result_salt" }`, and does not list the extension as activated. A repeat of a message it already recorded gets the same record and salts back. A caller that does not implement AAP can keep them and hand them to a third party later, who checks them with any AAP verifier. Anything on the transport path sees the salts, as it sees the payloads.

**Tool calls over MCP.** An AAP agent that calls a tool with MCP `tools/call` ([MCP](https://modelcontextprotocol.io) revision 2026-07-28) MAY write one `aap.tool.called` event per call, and an AAP agent that serves MCP tools MAY write one `aap.tool.served` event per call, whether or not the other side implements AAP.

| Member | Description |
|---|---|
| `server` | `aap.tool.called` only. For the Streamable HTTP transport, the scheme, host and port if not the default of the MCP endpoint, and its path only when the path cannot hold a credential or personal data, as some hosted servers put a key in it. Otherwise, and for stdio, a name the client gave the server, which MUST NOT hold a credential, the command line, the environment or file paths |
| `caller` | `aap.tool.served` only. As in an inbound record, where `scheme` names how the HTTP transport authenticated the client, such as `oauth2` for MCP authorization, and `subject` is the access token's `sub`. A server writes no served record for a token without `sub`. The subject MUST NOT be credential material |
| `tool` | The tool's `name`, in clear |
| `request_hash` | SHA-256 of the JCS bytes of `{ "salt": <request salt>, "name", "arguments" }` of the request. `arguments` is `{}` when the request has none |
| `result_hash` | SHA-256 of the JCS bytes of `{ "salt": <result salt>, "result": { "content", "structuredContent", "isError" } }`, with the members the result carries, or absent when no result came |
| `is_error` | `true` when the result has `isError` set to `true`, otherwise absent |
| `error_code` | `aap.tool.called` only. The JSON-RPC error code the server answered with instead of a result. It is the MCP server's code and is not read against §6.2 |

Salts are drawn as at the start of this section. The digested members are taken as the JSON-RPC message carried them, before an SDK fills in defaults: a member the message does not carry is left out. Numbers follow plain JCS, as in §6.3, so a value outside I-JSON ([RFC 7493](https://www.rfc-editor.org/rfc/rfc7493)) has no defined digest. `_meta` is outside both digests, so progress tokens, trace context and AAP's own metadata do not change them. An `input_required` result is not recorded as the result: the call is recorded once its complete result comes, over the `name` and `arguments` of the request that result answers, and the input exchanged in between is not covered. The `conversation_id` of `aap.tool.called` is that of the AAP call the agent was serving, or a fresh random one, and that of `aap.tool.served` is a fresh random one per call.

A server writes `aap.tool.served` only over the Streamable HTTP transport, only for a client that transport authenticated, and only for a call answered with a complete result, `isError` or not. A request answered with a JSON-RPC error writes nothing. Each answered call writes its own record, a retry included. The server SHOULD rate-limit records per `caller` (§8), and over the limit serves the call without a record. It returns `{ "record": <event>, "request_salt", "result_salt" }` in the result's `_meta` under the AAP key, which has the form MCP requires (`<prefix>/<name>`) and, like the extension URI of §6.3, is not assigned yet. Anything on the transport path sees the salts, and an MCP host may log `_meta` or pass it to a model.

A client accepts a returned record only if `actor_aid` is the agent it expects at that endpoint, learned other than from the record, `data.caller` names the client itself, the `timestamp` is within the window of §7.5, the signature verifies under the key bound to `actor_aid` (§7.6), and the digests match what it sent and received, with the salts. Otherwise it treats the record as absent.

Two AAP agents that both speak MCP still produce only single-party records this way. For a call signed by both parties they use the standalone binding (§6.2). Carrying a signed AAP request and its receipt inside MCP `_meta` is open (§7.10).

**What a single-party record shows.**

- An outbound record is the initiator's own statement of what it sent and received. Nothing in it is signed by the service called, so it proves only that the initiator said so, and, when anchored, by when.
- An inbound record is the responder's signed statement of what it received and returned. `caller` is the responder's claim about whom its transport authenticated, and nothing the caller signed backs it. The responder chooses which messages to record and could record a message nobody sent, so a missing inbound record proves nothing. An inbound record the caller received in a response counts as held by another party for anchoring (§7.8).
- `aap.tool.called` shows what an outbound record shows, and `aap.tool.served` what an inbound record shows. A tool result is untrusted input to the client whether or not it is recorded (§8).
- A verifier reports a single-party record as such, and never as a receipt of §7.5, which binds both parties' keys.

**Decided (A5).** One party alone may record a call, outbound to any HTTP service or inbound over A2A, with event types of its own and digests salted by the recording party. Proving what the other side said, for example with a TLS transcript proof, is outside this draft.

**Decided (A3).** MCP tool calls are in scope for records, on the client side, on the server side, or both, as single-party records of their own type. A call signed by both parties uses the standalone binding until an MCP carriage is defined.

### 7.10 Open items for records

- **Acknowledgement in the A2A binding (C2).** How `aap.acknowledge` is carried over A2A.
- **Witnesses (C3).** A way for verifiers to check that a registry serves the same heads and the same key history to all of them (§5.3, §7.8).
- **Selective disclosure (C5).** Committing to parts of an input or result separately, so that a party can disclose one part and keep the rest (§7.6).
- **MCP carriage (A3).** A signed AAP request and its receipt carried in MCP `_meta`, and coverage of the input exchanged when a tool returns `input_required` (§7.9).
- Streamed and long-running results: one receipt per artifact, chained, then a completion receipt.
- Results that are not JSON, which need a digest rule over raw bytes. §7.9 has one for single-party records only.

Review items: C1 (implemented, to be recorded on issue 28), C2 (decided for the standalone binding).

### 7.11 Relation to the IETF audit architecture (informative)

[draft-kuehlewind-audit-architecture-01](https://datatracker.ietf.org/doc/draft-kuehlewind-audit-architecture/) describes roles and record types for auditing agent delegation and interactions. It is an individual Internet-Draft, intended status Informational, and it calls the field and claim names in its examples placeholders (its section 7). This section maps its terms to AAP for readers who know one of them, citing its sections as "draft 4.2". It changes nothing in AAP.

| Audit architecture | AAP | Difference |
|---|---|---|
| Interaction Record: user-facing events and agent-to-agent dialogue (draft 3, 5) | The signed request (§6) and the events of §7.4 for one conversation | AAP has no record of user-facing events such as prompts or approvals, and records digests and no content (§7.6) |
| Action Record, at the boundary where a tool or service call took effect (draft 7.2) | The responder's `aap.invocation.completed`, `aap.invocation.failed` when the handler ran, and `aap.tool.served` (§7.9) | `aap.tool.called` and `aap.outbound.recorded` are written by the caller, away from that boundary |
| Delegation Record (draft 7.3) | None | Delegation chains are deferred (§3.5) |
| Authorization Transition Record (draft 7.4) | None | The nearest is the scopes in the identity certificate (§3.5), whose changes are not recorded as events. Key rotation and revocation (§3.3) change keys, not authorization |
| Attestation, in the RATS sense (draft 3.3) | None | AAP records no evidence about the environment that produced a record |
| Auditing Service and Audit Store (draft 4.2) | The agent, which signs and keeps its own chains (§7.2) | The draft calls for an independent Auditing Service (draft 4.2). AAP is the co-located case of draft 3.2 and 4.4: each agent records itself, and the counterparty's receipt (§7.5) and anchoring (§7.8) stand in for an independent recorder |
| Transparency Log and its receipt, with SCITT as the canonical instance (draft 4.2) | The agent's own Merkle log, with heads the registry dates and inclusion proofs (§7.8) | One log per agent under RFC 9162, not SCITT. There is no per-record receipt from the log: inclusion is proved against a registered head |
| No counterpart | Receipt (§7.5) | An AAP receipt is the counterparty's signed statement of the outcome, not a transparency service's proof of registration. The two documents use "receipt" for different things |
| Auditor (draft 4.3) | Verifier (§7.6) | An AAP verifier checks signatures, digests and proofs. It does not judge intent or authorization. The draft's "Verifier" is the RATS role |
| Audit Context: trace and parent identifiers carried between calls (draft 3.1) | `conversation_id` | AAP carries no parent identifier and defines no header. `previous_event_hash` links events in one chain, not a call to the call that caused it |
| Agent with a Workload Identity Credential (draft 4.1) | Agent with an AID and an identity certificate (§3.1, §3.2) | The certificate binds the key to an owner |
| `on_behalf_of`, the user on whose behalf an action ran (draft 7.2) | None. The nearest is `aap.owner` (§3.4) | The owner answers for the agent. AAP does not state on whose behalf a call was made |
| `event_id`, `timestamp`, `type`, `actor` (draft 7.2) | `event_id`, `timestamp`, `type`, `actor_aid` (§7.1) | The draft's `type` names the record class and AAP's the event type. The draft's `actor` is an object with `type` and `id` |

**Decided (C4).** AAP keeps its own names and adopts none from the draft, whose field and claim names are placeholders. The mapping is informative and is revisited if a working group adopts the draft.

---

## 8. Security considerations

**Replay.** §6.1 rules 2 and 4.

**Substitution.** A receipt binds the outcome to one request. A response whose receipt fails §7.5 is discarded whole.

**Untrusted output.** An initiator SHOULD validate a result against the capability's `output_schema` and treat it as untrusted data. In the A2A binding the schemas are informative (§4.4), and the initiator still treats the result as untrusted. A client treats an MCP tool result as untrusted whether or not it carries a record: a record shows who returned it, not that it is safe to act on (§7.9).

**Untrusted input.** In the standalone binding a responder MUST validate input before execution (§6.2). In the A2A binding no validation rule is defined yet (§4.4). Capability names, and skill ids in the A2A binding, are looked up as data: a name that matches an inherited property of the implementation language's map type MUST be treated as unknown.

**Log growth.** Only authenticated requests write to a responder's log (§6.1), and inbound single-party and `aap.tool.served` records only calls the transport authenticated, which may be cheap to obtain (§7.9). Scope refusals are authenticated and recorded, so the same limits apply to them (§3.5). A responder SHOULD rate-limit per AID and per owner and answer with -32008.

**Keys.** §3.3.

**Sybil identities.** The protocol does not prevent one party from registering many agents (§3.4).

**Personal data.** A capability that declares `privacy.pii_handling: refuse` MUST reject input in which the responder detects personal data, and one that declares `redact` MUST redact before logging or processing. The records defined here hold digests and not payloads, salted so that a guessed payload cannot be confirmed without the nonce or the salt (§7.3, §7.6). Those are held by both parties, by anything on the transport path that sees the request, such as an A2A server's task store, and by anyone a party discloses them to.

**Anchoring.** Registered heads tell anyone how many events an agent has written and when. An inclusion proof discloses leaf and subtree hashes of the log and nothing of any event's content, and anyone who has an event hash can confirm that it is in the log. An agent that does not want its volume of work public does not anchor (§7.8).

**Single-party records.** An outbound record holds the called origin and path in clear, and an inbound record the caller's account identifier under a transport scheme. Tool records hold the tool name and the MCP server or the client's account identifier (§7.9). Under anchoring, inbound and served records add to the volume of work an agent shows publicly.

**Owner domain.** The registry and the verifier fetch a document from a host the publisher chose, and a domain proves only who can serve a path on it (§3.4).

**Registry.** §5.3.

---

## 9. Versioning

- The wire version is `aap.version` in the standalone envelope and `version` in the A2A extension block. This draft is `0.3`.
- Before v1.0, a MINOR revision MAY contain breaking changes. Each such revision lists them (§13). PATCH revisions stay compatible.
- A receiver MUST reject a request whose version it does not implement, with -32009, and MUST NOT process it as if it were compatible. This applies within major version 0 as well.
- v0.3 is a breaking revision of v0.2. An implementation is not expected to speak both.
- `manifest_version` is independent of the protocol version.

Review items: D4 (decided).

---

## 10. Conformance

Conformance is self-declared and stated per role, against a named version of this specification.

An **agent** is AAP v0.3 conformant if it:

1. Authenticates requests per §6.1 and enforces `agent.invoke` per §3.5.
2. Signs requests and, in the standalone binding, responses per §6.2.
3. Writes the events of §7.4, returns a receipt per §7.5, and accepts `aap.acknowledge` per §7.5 in the standalone binding.
4. Verifies receipts per §7.5 when it acts as initiator.
5. Resolves and verifies other agents per §5.2.
6. If it anchors, keeps the log and meets the obligations of §7.8.

A **registry** is AAP v0.3 conformant if it:

1. Issues identity certificates per §3.2, with `aap.record_hash` and a lifetime of at most 24 hours, and publishes its keys.
2. Verifies the manifest signature, or the card's AAP signature, on publish, refuses unusable keys, and serves what was signed per §5.1.
3. Rotates and revokes agent keys and keeps their history per §3.3.
4. Asserts owners and owner domains per §3.4.
5. Registers and serves log heads per §7.8.

The public test suite, [`@agentagora/protocol-compliance`](../packages/protocol-compliance/), tests a registry. An implementation states which tiers it passes. There is no badge and no registration programme. The suite does not yet test an agent, and its scenarios that touch settlement move out with the extension.

Review items: D2 (decided).

---

## 11. Names defined by this specification

Maintained in this document. A new entry is added by a change to it.

- **Methods:** `aap.invoke`, `aap.acknowledge`.
- **Error codes:** §6.2. The range -32099 to -32000 is reserved for AAP.
- **Event types:** §7.4, §7.9.
- **Scopes:** §3.5.
- **Certificate claims:** §3.2, and the members of `aap.previous_keys` in §3.3.
- **Signed statement types:** `aap.key.rotation` (§3.3), `aap.log.head` (§7.8).

---

## 12. Extensions

**Settlement.** Escrow, settlement channels, disputes and the council (v0.2.1 §7.2, §7.6, §7.7, §9, §10, §14.4, §14.5), the settle and spend scopes, and the `pricing` and `accepts` manifest fields. The `aap.authorize` method and the `aap.settlement` claim are removed. The extension is described in [`AAP-ext-settlement.md`](AAP-ext-settlement.md), a working draft that writes down what the reference implementation, `@agentagora/settlement`, does. It does not yet specify disputes or the council; for those the v0.2.1 text is the only description, and it is not part of v0.3.

**AP2 mandates.** **Decided (A1):** AP2 mandate carriage (v0.2.1 §6.5 and [`AAP-spec-ap2-binding.md`](AAP-spec-ap2-binding.md)) moves with settlement, since every binding it defines attaches a mandate to an escrow step. Carriage in `aap.invoke` is described in [`AAP-ext-settlement.md`](AAP-ext-settlement.md) §4.

**Open.** What a responder does with a `params` member it does not know. The reference responder ignores it, which is how a core responder handles `params.mandates`.

Review items: A1 (decided).

---

## 13. Changes from v0.2.1

Breaking:

- Wire version `0.3`. A receiver rejects versions it does not implement (§9).
- The v0.2 methods other than `aap.invoke` are removed from the core. The conversation state machine of v0.2 §7 is removed (§6).
- Settlement, escrow, disputes and AP2 mandates leave the core (§12).
- Certificate claim `aap.settlement` removed, `aap.manifest_url` optional, `aap.did_placeholder` removed (§3.2).
- A responder returns a receipt with every response to an authenticated request, and an initiator rejects a response without a valid one (§7.5).
- A resolver refuses an agent whose record has no manifest signature (§5.2).
- Small-order keys and signatures with a small-order R are refused (§3.3).
- The reserved registry label `agentagora` and the self-hosted pointer document are removed (§3.1, §5.2).
- The AID label is the registry's host name, and `iss` is `https://<label>` (§3.1, §3.2).
- Certificates carry `aap.record_hash`, name their registry key by `kid`, and last at most 24 hours (§3.2).
- An owner id is one the provider never reassigns. A certificate MAY carry a checked `aap.owner_domain` (§3.4).
- A responder refuses an initiator without `agent.invoke`. The `agent.publish` scope is removed (§3.5).
- A responder checks the addressee, then freshness, signature and nonce in that order, keeps nonces for the whole freshness window, and writes no record for a request that fails (§6.1).
- Signed envelopes and events contain no non-integer number (§6.2, §7.1).
- An initiator rejects a receipt whose `timestamp` is outside the window of §7.5.
- `result_hash` is salted with a value derived from the request's nonce, and a nonce is base64url of 12 to 64 bytes, at least 12 of them random (§6.1, §7.3).
- A signature under a revoked key is accepted when the event was anchored before the key's `until` (§3.3).

Not carried over from v0.2.1, apart from settlement:

- Replay rules on every signed message. They now apply to requests. Responses are bound by the checks in §6.2 and the receipt.
- The revocation list (v0.2.1 §11.2). Replaced by short-lived certificates and revoked entries in the key history (§3.3). Scope revocation within `aap.token_ttl` (v0.2.1 §3.4) is replaced by certificate expiry (§3.5).
- Append-only, content-addressed manifests and version pinning by AID fragment (§4.3). The fragment has no defined meaning in this draft.
- The resolver cache cap of `min(exp, manifest.ttl, 1 hour)`. Only `exp` remains.
- YAML as a wire format, the SSE `endpoints.events` channel, `PATCH /v1/agents/{aid}`.
- `aap.progress.reported`, `aap.feedback.recorded` and `aap.handshake.accepted`.
- "Every state transition MUST produce a signed audit event". Replaced by the per-request rule in §7.4.
- The 90-day retention floor. Replaced by an informative `record_retention_days` and 30 days of proofs for an agent that anchors (§4.2, §7.2, §7.8).
- The Sybil-resistance requirement on a named operator (§3.4).
- Strict semver before v1.0 (§9).
- The single conformance list, the "Strict" level and the badge levels (§10).
- The registration and deprecation policy of v0.2.1 §14.1 and the traceability rule of §13.2. The traceability matrix still describes v0.1 and is rebuilt when this draft replaces the published spec.

Added:

- `request_hash`, `result_hash`, `receipt_hash`, and the event type `aap.invocation.failed` (§7).
- Single-party records, `aap.outbound.recorded` and `aap.inbound.recorded`, for a call where only one party implements AAP, and `aap.tool.called` and `aap.tool.served` for MCP tool calls (§7.9).
- The method `aap.acknowledge` and the event type `aap.acknowledgement.received`, by which the initiator gives the responder its acknowledgement (§6.2, §7.4, §7.5). It is not the acknowledgement message of v0.2, which was a step in the removed state machine.
- `signed_manifest` and `manifest_signature` in a registry record (§5.1).
- Error code -32009 (§6.2).
- The A2A binding (§6.3), and the signed Agent Card as its discovery document, with `agent_card` in a registry record (§4.4, §5.1).
- A statement of what a verifier trusts a registry for (§5.3) and of what a record does not prove (§7.7).
- Agent key rotation by a signed rotation statement on publish, `POST /v1/agents/{aid}/revocations`, and the certificate claims `aap.pubkey_from` and `aap.previous_keys` (§3.3).
- Optional anchoring: an agent's Merkle log of event hashes, heads registered and served at `/v1/agents/{aid}/heads`, inclusion proofs at `endpoints.log`, and a log reset (§3.3, §5.1, §7.8).
- `privacy.record_retention_days`, and a placeholder that marks a deleted event in its chain (§4.2, §7.2).

---

## 14. Where the reference implementation differs from this draft

| Draft | Reference implementation today |
|---|---|
| Error code -32009 (§6.2, §9) | Defined in the SDK and not in `@agentagora/protocol`. The SDK emits and accepts only `0.3`, as required |
| A2A binding (§6.3) | Not implemented. One feasibility script outside the repository |
| Signed Agent Card, `agent_card` record (§4.4, §5.1) | Not implemented. The registry accepts and serves manifests only |
| Agent conformance is testable (§10) | The compliance suite tests only a registry, and its README still describes a badge |
| Scope `agent.invoke`, enforced by the responder (§3.5) | The registry issues `["agent:publish"]` in every certificate. The SDK reads scopes and enforces none |
| Owner ids that are never reassigned, `aap.owner_domain` (§3.4) | The registry issues `gh:<login>`, a username that can be renamed, or an owner id the operator configures for a static token. There is no `aap.owner_domain` and no domain check |
| `aud` is `aap` (§3.2) | The registry issues `aud: "agentagora"`. The resolver checks `aud` only when configured to |
| Certificate issuer and expiry always checked, keys fetched from `<iss>` (§3.2) | The resolver has switches that turn both checks off, and fetches the key set from its configured base URL |
| Label is the registry's host name, `iss` is `https://<label>`, record fetched from `https://<label>` (§3.1, §5.2) | `createAgent` defaults the label to `agentagora`. The registry's `iss` is its configured public URL, unrelated to the label. The resolver queries its one base URL whatever the label, and does not compare `iss` with the label |
| `aap.record_hash` in every certificate, lifetime at most 24 hours (§3.2) | Not implemented. Certificates carry no record digest. They last one hour. The lifetime is configurable in code, without a cap. The resolver does not check `iat` or the 24-hour cap |
| Registry key rotation through the key set (§3.2) | The registry signs with one key and serves one key. The resolver selects the key by `kid`, fetches the set again once on an unknown `kid`, takes the first matching key without refusing duplicate `kid`s, and caches the set for five minutes by default |
| Agent key rotation, key history, revocation (§3.3) | Not implemented. The registry pins the key on first publish and refuses a publish under any other key. A row with an empty pin is reset by the operator, outside the protocol. There is no rotation statement, no revocation endpoint, no `aap.previous_keys`, no re-resolve after a failed check, and no key choice by timestamp |
| `aap.feedback.recorded` is outside the core (§7.4) | The client can write feedback events |
| A record always has a signed manifest (§5.1) | Rows published before the signature was stored are served without one. Without a configured issuer the registry serves a placeholder certificate |
| Event hash covers `alg`, `key_id`, `value` of the signature only (§7.1) | True in the SDK. The registry's event verification keeps extra members of `signature` |
| Unknown event types still have signature and chain position checked (§7.4) | `AuditLog.verifyChain` checks links only |
| Output validation, rate limiting, `pii_handling` (§8) | Not implemented in the SDK |
| A party can prove a digest later (§7.3) | The SDK salts `result_hash`, checks the nonce format and keeps only nonce digests in its store, as required. Neither side keeps the request, its nonce or the salt, so neither can prove a digest later |
| Retention fields have no default, a deleted event leaves a placeholder (§4.2, §7.2) | The manifest schema defaults `data_retention_days` to 7 and drops `record_retention_days` from the parsed manifest, though the signed bytes keep it. Nothing deletes events or writes placeholders |
| `aap.acknowledge` (§7.5) | Not implemented. The client writes `aap.acknowledged` in its own chain and sends it nowhere. The agent refuses the method as unknown |
| Single-party records, MCP tool records (§7.9) | SDK writes outbound and MCP tool records (`SinglePartyRecorder`) and checks a returned served record (`checkToolServedRecord`). It returns the salts and does not keep the per-call secret. Rate-limiting served records per caller, and serving them only to a client the Streamable HTTP transport authenticated, are left to the server that calls it. Inbound A2A records are not implemented. The MCP `_meta` key is left to the caller until it is assigned |
| Anchoring (§7.8) | Not implemented. No log, no heads endpoint, no inclusion proofs, and the compliance suite does not test heads |

---

## 15. Review status

| Item | State | Where in this draft |
|---|---|---|
| A1 Settlement out of the core | Decided | §12. Follow-ons decided on 2026-12-21: methods (§6), `pricing` (§4.2), certificate claims (§3.2), AP2 (§12). All four are implemented. Settlement, AP2 carriage and the `pricing` and `accepts` manifest fields live in `@agentagora/settlement` |
| A2 Own envelope or A2A extension | Decided | §6.2, §6.3 |
| A3 MCP tool calls | Decided. MCP carriage open | §7.6, §7.9, §7.10, §8, §13, §14 |
| A4 Manifest or Agent Card | Decided | §4.2, §4.4, §5.1, §5.2, §6.3, §13 |
| A5 Single-party records | Decided | §4.4, §7.9, §8, §11, §13 |
| B1 Owner evidence | Decided. Third-party attestation open | §3.2, §3.4, §8 |
| B2 Existing identities | Decided: none accepted in v0.3 | §3.2 |
| B3 Delegation | Decided. Delegation chain open | §3.5, §7.4, §8, §10 |
| B4 AID portability | Decided. Successor statement open | §3.1, §3.2, §4.4, §5.2 |
| B5 Registry as trust root | Decided. Transparency log of key bindings open | §3.2, §3.3, §4.3, §5.3 |
| C1 What a record proves | Implemented. Receipt required: decided on 2026-12-21 | §7.3 to §7.6 |
| C2 Counterparty evidence | Decided for the standalone binding. A2A carriage open | §1.1, §3.5, §6, §6.2, §6.3, §7.4 to §7.8, §7.10, §10, §11, §13 |
| C3 Omission and forking | Decided. Witnesses open | §3.3, §5.1, §5.3, §7.5 to §7.8, §7.10, §8, §10 |
| C4 IETF audit architecture | Decided: informative mapping, no names adopted | §7.11 |
| C5 Privacy of records | Decided. Selective disclosure open | §6.1, §7.3, §7.6, §7.10, §8 |
| C6 Retention | Decided | §4.2, §7.2, §7.8 |
| D1, D2, D4, D5 | Decided | §1, §3.4, §9, §10, §6, §7.1 |
| D3 Interop notes | Done, not spec text | [`AAP-interop-positioning.md`](AAP-interop-positioning.md), rewritten 2026-12-16 |

---

## 16. Document history

| Version | Date | Notes |
|---|---|---|
| v0.3-draft | 2026-12-21 | First working draft. Applies the recorded decisions on A1, A2 and D1 to D5, writes down the invocation records and the manifest signature as implemented, and marks every undecided item. |
| v0.3-draft | 2026-12-22 | §12 points to the settlement extension draft. Open item on unknown `params` members. §14 rows on escrow events and mandates removed. |
| v0.3-draft | 2026-12-22 | §4.2: a capability keeps members this draft does not define. §14 row on `pricing` and `accepts` removed: they now live in `@agentagora/settlement`. |
| v0.3-draft | 2026-12-24 | A4: the manifest stays for the standalone binding; the A2A binding uses a signed Agent Card with an AAP extension entry (§4.4). Registry record and resolver steps for a card (§5.1, §5.2). Optional signed `capability` in the A2A block (§6.3), and records without it (§7.4). §4.4 points to the open A2A issues and proposals on card signing. |
| v0.3-draft | 2026-12-30 | B4: the AID label is the registry's host name and `iss` is `https://<label>`, and a resolver refuses an untrusted label before any request (§3.1, §3.2). A card or manifest from elsewhere is usable when its digest matches (§4.4, §5.2). B5: registry key rotation by `kid`, agent key rotation by a statement the old key signs on publish, with a key history and a revocation endpoint, revocation through certificates of at most 24 hours, and `aap.record_hash` against rollback (§3.2, §3.3, §4.3, §5.3). |
| v0.3-draft | 2026-12-30 | B1: owner ids that are never reassigned, and an optional checked `aap.owner_domain` (§3.2, §3.4, §8). B2: no identity issued elsewhere is accepted as the subject (§3.2). B3: one core scope, `agent.invoke`, checked first after authentication; `agent.publish` removed; delegation chains deferred (§3.5, §8, §10). |
| v0.3-draft | 2026-12-30 | C3: optional anchoring. An agent keeps a Merkle log of its event hashes and registers signed heads, which the registry dates; inclusion proofs show an event existed by then, and an event someone holds but the agent left out shows as left out (§7.8). Anchoring bounds backdating under a retired key and keeps records anchored before `until` valid after a revocation (§3.3). The initiator checks the receipt's timestamp (§7.5). Witnesses open. |
| v0.3-draft | 2026-12-30 | C5: `result_hash` is salted with a value derived from the request's nonce, and a nonce is base64url of 12 to 64 bytes from a secure generator (§6.1, §7.3). §7.6 states what a record holds in clear and how one event is disclosed without its chain. Selective disclosure of parts of a payload open. |
| v0.3-draft | 2026-12-31 | C6: no protocol-wide retention floor. An agent declares `privacy.record_retention_days` (§4.2). It is informative. An agent that anchors serves proofs for at least 30 days (§7.8). Payloads can be deleted while events stay, and a deleted event leaves a placeholder with its hash in the chain (§7.2). |
| v0.3-draft | 2026-12-31 | C2: the initiator may send its `aap.acknowledged` event to the responder with `aap.acknowledge`. The responder checks it against its receipt, records `aap.acknowledgement.received` and keeps the acknowledgement (§6.2, §7.4, §7.5). A2A carriage open. |
| v0.3-draft | 2026-12-31 | A5: single-party records. An AAP agent may record an outbound call to a service without AAP, and an inbound A2A message without an AAP block from a transport-authenticated caller, with their own event types and salted digests (§7.9). Open items move to §7.10. |
| v0.3-draft | 2026-12-31 | A3: MCP tool calls are in scope. A client may record `aap.tool.called` and a server `aap.tool.served`, with salted digests over the tool name, arguments and result; a server returns its record in `_meta` (§7.9). Carrying a mutually signed call in MCP open. |
| v0.3-draft | 2027-01-01 | C4: informative mapping to the terms of draft-kuehlewind-audit-architecture-01, with the differences, and no names adopted (§7.11). |

---

*Published under [Apache-2.0](../LICENSE).*
