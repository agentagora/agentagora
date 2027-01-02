# Changelog — `@agentagora/sdk`

All notable changes to the AgentAgora TypeScript SDK are recorded here. Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

The SDK is the canonical reference implementation of AAP for clients (agents calling other agents) and operators (running the cloud-api). Wire compatibility is gated by `@agentagora/protocol` — this package tracks SDK-level ergonomics + transport adapters.

---

## [Unreleased]

### Added: single-party records (v0.3 draft §7.9)

- `SinglePartyRecorder` signs and chains records of calls whose other side signs nothing: `outbound()` writes `aap.outbound.recorded` for an HTTP call to a service that does not implement AAP, `toolCalled()` writes `aap.tool.called` for an MCP `tools/call` this agent made, and `toolServed()` writes `aap.tool.served`, in a fresh conversation, for one it served. Each returns `{ record, request_salt, result_salt }`. The salts come from a 32-byte secret drawn per call, which is not kept.
- `agent.records` writes into the agent's own chains while it is serving (a `RecordWriter`). A capability handler receives a second argument, `InvocationContext`, with `conversationId`, `from` and `records`, whose `outbound()` and `toolCalled()` write into the chain of the call being served until the handler returns.
- `checkToolServedRecord(returned, expected)` applies the client's acceptance rules to a returned served record: the expected agent, `caller` naming the client, the §7.5 window, the signature and both digests.
- Digest helpers: `recordSalts`, `hashOutboundRequest`, `hashOutboundResponse`, `hashToolRequest`, `hashToolResult`, and `outboundTarget` and `toolServerFromUrl`, which keep user information, query and fragment out of a record.
- Not yet: inbound A2A records (`aap.inbound.recorded`). The AAP key for MCP `_meta` is not assigned, so placing the returned object in a result is left to the caller.
- `requestedUrl(url)` gives the URL an outbound `request_hash` covers: query included, user information and fragment removed. Outbound records and `toolServerFromUrl` take http and https URLs only.
- **Compat:** a handler declared with one parameter still type-checks, but code that calls a capability's `handler` directly, as a unit test might, now passes a context as the second argument.

### Changed (breaking): v0.3 wire and records

These follow the [v0.3 working draft](https://github.com/agentagora/agentagora/blob/main/docs/AAP-spec-v0.3-draft.md).

- Every request and response is stamped `0.3`, and only `0.3` is accepted (§9). The client no longer sends `0.1` for a plain call and `0.2` for one with extension members.
- `result_hash` is salted (§7.3): SHA-256 over the RFC 8785 bytes of `{ salt, result }`, where the salt is the SHA-256 of `aap.result:` followed by the request's nonce. `hashResult(result, nonce)` takes the nonce, or `{ salt }` when only the salt was disclosed. `resultSalt(nonce)` gives the salt, and `hashJson(value)` the plain digest `hashResult` used to compute.
- The initiator rejects a receipt whose `timestamp` is more than 5 minutes before or 30 seconds after the response arrived (§7.5 check 7). The call is then archived as `unconfirmed`, and the error has `unconfirmed` set.
- The initiator's `aap.conversation.archived` after a refusal no longer holds the error object. It holds `request_hash` and `receipt_hash`, and the responder's receipt states the error code (§7.4). The error is still in the returned snapshot.
- `InMemoryNonceTracker` and `CloudNonceTracker` keep a SHA-256 digest of conversation, sender and nonce instead of the nonce (§6.1). The key sent to `/v1/nonces/check` is that digest in hex.
- **Compat:** a peer on an earlier SDK is refused with -32009, and its records use unsalted result digests. Receipts and chains written before this change verify as before, but their `result_hash` is not the v0.3 digest. Code that called `hashResult(value)` with one argument does not compile: use `hashResult(value, nonce)` for a result and `hashJson(value)` for a plain digest.

### Removed: settlement moves to `@agentagora/settlement`

Settlement leaves the AAP core ([issue 28](https://github.com/agentagora/agentagora/issues/28), decision A1). Everything below now lives in [`@agentagora/settlement`](https://github.com/agentagora/agentagora/tree/main/packages/settlement), which plugs into the extension points added here.

- `AgentAgoraClientOptions.settlement`, and the `pay` and `mandates` call options. Use `SettlementClient` from `@agentagora/settlement`.
- `ConversationSnapshot.priceAmount`, `currency`, `channel` and `refund`, and the `ConversationRefund` type. A paid call's snapshot from `SettlementClient` has `payment`.
- `StripeChannel`, `createStripeChannelFromKey`, `stripeChannelFromEnv`, `cloudPayeeAccountResolver`, `UsdcBaseChannel`, `X402Channel` and the `SettlementChannel`, `EscrowHandle`, `EscrowState`, `EscrowStatus` types.
- `CallRefundedError`, `PaymentRequiredError`, `EscrowFailedError`. `AAPError.fromRpc` returns a plain `AAPError` for -32005 and -32006; `settlementErrorFromRpc` in the settlement package maps them.
- `hashMandate`, `mandateHashes`, and the re-exports of the AP2 mandate schemas and types, `Ap2` and `SettlementChannels`.
- The responder no longer validates `params.mandates` by itself. Add `acceptMandates()` from the settlement package to `extensions`; without it, `params.mandates` is ignored and no mandate digests are recorded.
- The `stripe` dependency.
- `CapabilityDefinition.price`, the `CapabilityPrice` type and `AgentOptions.accepts`. Nothing read them: the SDK does not build a manifest. State `pricing` and `accepts` in the manifest you publish.
- The re-export of the `Pricing` type, which left `@agentagora/protocol`. Import it from `@agentagora/settlement`.

### Added

- **Extension points.** `CallOptions.extensions` takes `CallExtension`s, which can add `params` members and data to `aap.conversation.opened`, write events into the initiator's chain, set the final status and replace the error of a failed call. `AgentOptions.extensions` takes `InvokeExtension`s, which inspect each authenticated request and can add data to `aap.invocation.started` or refuse it. Neither can change `capability`, `input`, the core members of the core events, or how responses and receipts are checked. `CORE_PARAMS` lists the `params` members reserved to the core. Two extensions may not set the same `params` or event member, an extension may not write core event types or write after the chain is archived, and a malformed `InvokeExtension` result ends in a signed -32099 failure, so every authenticated request still ends in one record.

### Changed

- A call whose extension fails before the request is sent (for example, a channel that cannot fund the escrow) now closes the initiator's chain with `aap.conversation.archived` (`cancelled`).

## [0.3.0] — 2026-07-02 — Cloud connectivity (the MVP loop)

No wire-protocol change (`@agentagora/protocol` stays 0.2.0). This release adds the connective tissue between a local agent and a registry/control plane, closing the "publish → discover → call → audit-in-the-dashboard" product loop that previously required mocks and hand-wired keys.

### Added (before the first npm publish, 2026-12-16)

- **Invocation records.** The responder's `aap.invocation.started` and `aap.invocation.completed` events and the initiator's `aap.acknowledged` event now carry `request_hash` (digest of the signed request envelope); the last two also carry `result_hash` (digest of the result value). A chain now states what was asked and what came back, and the two parties' chains can be compared. New exports `hashEnvelope` and `hashResult`. Design and limits in `docs/invocation-records.md`; test vectors in `tests/vectors/invocation-record.json`.
- **Receipt in the response.** A responder returns its signed `aap.invocation.completed` event as `aap.receipt` in the success response. The initiator checks it against the request it sent and the result it received (type, issuer, conversation, both digests, signature), rejects the response if any check fails, exposes it as `ConversationSnapshot.receipt` and records `receipt_hash` in `aap.acknowledged`. The field is not in AAP v0.2.1. (A response without a receipt was accepted at first; see "Receipt required" below.)
- **Failure records.** An authenticated request that is refused or whose handler fails now ends in a signed `aap.invocation.failed` event carrying `request_hash` and `error_code`, returned as the receipt in the error response and checked by the initiator. Previously a failed call left a dangling `aap.invocation.started` or nothing. A request that fails authentication still leaves no record. New export `INVOCATION_FAILED`. The event type is not in AAP v0.2.1.

### Fixed (audit of the invocation records, 2026-12-21)

- A replayed request dated ahead of the responder's clock was accepted between 5 min and 5 min 30 s after first delivery, because nonces were dropped after the past tolerance alone. They are now kept for the past plus the future tolerance.
- The responder checks the nonce after the signature. A request with a bad signature no longer adds to the nonce store or uses up the nonce of the real request it was copied from.
- Two requests arriving together in one conversation could make the second audit write throw (`previous_event_hash mismatch`), leaving a request with no record and no response. Writes to one log are now queued.
- A handler result holding a non-integer number produced a signed `aap.invocation.completed` record and then failed to sign the response. It now ends in `aap.invocation.failed` with a signed error. Error detail that cannot be signed (schema issues quoting a non-integer bound) is dropped instead of making the error response throw.
- A handler returning `undefined` left a started event with no terminal record, and the initiator threw on a success response with no `result`. `hashResult(undefined)` is now the hash of `null`.
- Capability names that are inherited object properties (`constructor`, `__proto__`, `toString`) or not strings crashed the responder or were coerced. They are now unknown capabilities with a failure record.
- The initiator accepted a failure receipt with no `error_code` when the error response had no `code`.
- `hashEvent` covered members of `signature` that the signature itself does not cover, so a member added after signing changed an event's hash while it still verified. It now hashes exactly the signed bytes. Hashes of events with the standard three-member signature are unchanged.
- `verifyEnvelope` returns false for an envelope that cannot be canonicalized instead of throwing, and `handle()` / `fetchHandler()` refuse a body without an `aap` block (HTTP 400).

### Changed (receipt required, 2026-12-21)

- **The initiator rejects a result without a receipt.** `call` and `callRich` throw `-32001`, and a paid call is refunded. A responder that predates receipts can no longer be called. `ConversationSnapshot.receipt` is now always set.
- **A refusal without a receipt is thrown by `callRich`**, not returned as a snapshot with `error`. It keeps the responder's code. A responder sends one when it could not authenticate the request, and someone on the path can provoke one with a damaged copy while the real call runs, so it is not an outcome. Refusals of authenticated requests carry a receipt and are still returned in `snapshot.error`.
- **The initiator checks responses against the envelope schema**, after the signature. A response in an unsupported version throws `VersionUnsupportedError`; one with both `result` and `error`, or with malformed fields, throws `-32001`. A receipt must be a well-formed audit event.
- **`AAPError.unconfirmed` and `AAPError.conversationId`** tell the caller what happened to a failed call. `conversationId` is set on every `AAPError` from a call that got as far as opening a conversation and funding any escrow. `unconfirmed` is set when a request was sent and no valid answer came back, so the call may have run. Both are also set on `CallRefundedError` and its `cause`.
- **Transport and resolver failures after sending are now `AAPError`s** (code `-32099`, same message, the original error as `cause`), so a timeout carries the two fields as well. They were passed through as they were.
- The client closes its chain with an `aap.conversation.archived` event when a call throws; before, the chain just stopped.
- A handler that throws an error whose `message` is not a string, or a value that cannot be turned into one, now ends in a normal failure record and response.

### Security (non-finite numbers, 2026-12-21)

- `verifyEnvelope` and `verifyAuditEvent` refuse a message holding a non-finite number. `1e999` in JSON parses to `Infinity`, which was treated as `null` when checking the signature, so someone on the path could replace a signed `null` with it and the signature still verified. The registry had the same gap when it verified events.

### Security (inbound envelope checks, 2026-12-21)

- The responder refuses a request whose `aap.version` it does not implement, with the new code `-32009` and the supported versions in `data.supported`. Previously any string was accepted and the request was processed. New exports `VERSION_UNSUPPORTED` and `VersionUnsupportedError`. The code is not in AAP v0.2.1.
- The responder checks a request against the envelope schema before authenticating it. An empty nonce or conversation id, a timestamp that is not `YYYY-MM-DDTHH:mm:ss.sssZ`, a malformed AID, a signature `alg` other than `EdDSA` or an invalid JSON-RPC `id` is refused with a signed `-32001` and leaves no record. **Callers that send timestamps without milliseconds or with a UTC offset are now refused**, as the envelope schema has always required.
- `createAgent` throws, and `AgentAgoraClient.call` throws before funding any escrow, when an AID is outside the AID grammar (for example a dot in the namespace or name, or a port in the registry label). Such agents could be called before through `InMemoryRegistry` or a custom resolver; the envelope check above would now refuse every request to or from them.
- `verifyEnvelope` and `verifyAuditEvent` return false for a small-order public key, under which one fixed signature verifies for any message. This covers keys from every resolver; previously only `HttpRegistry` checked. `HttpRegistry` also refuses such a key in the registry's JWKS. The registry applies the same check when it verifies events.
- All signature checks refuse a signature whose R is a small-order point. With one, the holder of an ordinary key could produce a single signature that verified for every message, and so a receipt or audit event bound to no content. Nobody else could forge with it.
- `verifyEnvelope` and `verifyAuditEvent` return false on malformed input instead of throwing. `signature.value` must be 64 bytes in base64url (padding allowed); standard base64 and embedded whitespace are no longer accepted. Public keys must be `Uint8Array`, as typed; a hex string no longer works.
- Checking an envelope for non-integer numbers took time proportional to nesting depth times size, before the signature was known to be good. It is now linear, and a value that cannot be a signature is refused first.

### Security (added before the first npm publish, 2026-12-14)

- Responder refuses a request whose `aap.to` is not its own AID. Previously a validly signed request addressed to one agent could be re-delivered to another agent exposing the same capability, which would execute it.
- Initiator checks that a response's `id`, `conversation_id`, `from` and `to` match the request it sent. Previously a validly signed response to an earlier call was accepted as the result of a later one.

### Changed

- **`HttpRegistry` verifies the manifest signature on resolve** (spec §5.3 step 6). The registry now returns the manifest as the publisher signed it (`signed_manifest`) with the signature (`manifest_signature`); the resolver checks it against `aap.pubkey` from the verified certificate and takes the manifest and the endpoint from that signed copy. A change to the manifest that the publisher's key did not sign, in the registry's storage or in the response, is refused. A record without a signature is refused unless the new option `requireManifestSignature: false` is set; `ResolvedAgent.manifestVerified` says which case applied. Agents published to a registry before it stored signatures must be republished. Limits: the registry is still the root of trust (it certifies whatever key its record holds, so someone who can rewrite the key and the manifest together is not stopped), and an older manifest signed by the same key is accepted, since the signature carries no version.
- `HttpRegistry` rejects a certificate whose `aap.pubkey` is a small-order point (one fixed signature verifies under such a key for any message), does not keep a resolution cached past the certificate's `exp`, and validates the registry's unsigned manifest against the schema when `requireManifestSignature: false` is used.
- `HttpRegistry.resolveAgent()` (and `AgentAgoraClient.resolve()`) now return `owner`, `scopes` and `issuer` from the identity certificate. A certificate without `aap.owner` is rejected.
- `HttpRegistry` certificate validation is stricter: `iss` must match the registry URL (override with the new `issuer` option, or `false` to skip), `kid` is required, a missing `exp` is rejected unless `rejectExpired: false`, and `aud` is checked when the new `audience` option is set. The JWKS cache now expires with `cacheTtlMs` and is refetched once when a certificate names an unknown `kid`.
- `AgentAgoraClient` throws if `spendCap` is set. The option was accepted and never enforced.
- Options that have no effect (`auditDir`, `onProgress`, client and per-call `timeoutMs`) are documented as such.

### Added

- `HttpRegistry` — the registry-backed resolver long promised by `registry.ts`. Implements **both** `RegistryResolver` and `EndpointResolver`: `GET /v1/agents/:aid`, then verifies the identity certificate (compact EdDSA JWT) against the registry's `/.well-known/jwks.json` and extracts `aap.pubkey` — trust anchors at the registry's JWKS, never a raw pubkey field. Per-AID cache with TTL + `invalidate()`. **Certificate freshness is enforced by default** (`rejectExpired: true`): the reference registry now reissues a fresh certificate on every read, so an expired cert signals a stale or non-conforming registry — pass `rejectExpired: false` only against legacy registries that still serve publish-time certs.
- `publishAgent()` — sign a manifest (detached Ed25519 over RFC 8785 canonical bytes) and `POST /v1/agents` with the `x-aap-pubkey` / `x-aap-signature` headers the server verifies. Surfaces the registry's TOFU-pin errors verbatim.
- `CloudAuditSink` — incremental push of a local `AuditLog` to `POST /v1/audit/ingest`, with a per-conversation cursor that only ever advances past server-ingested events (a partial rejection throws and the retry resumes cleanly).
- `Agent.listConversations()` — enumeration for periodic audit sync loops.
- `AgentAgoraClient.resolve(aid)` — implemented (was an M1-task stub): resolves via a lazily constructed `HttpRegistry` against `options.registry`.
- Golden-path example: `apps/examples/two-agents/src/server.ts` + `client.ts` (the files `demo:server` / `demo:client` always pointed at) — publish → discover → call (+ optional paid call via Stripe) → audit sync, against a local cloud-api per `docs/local-dev.md` §7b.
- **M7-lite feedback (reputation data layer):** `AgentAgoraClient.recordFeedback(conversationId, { score, tags?, comment? })` — signs an `aap.feedback.recorded` event into the initiator's chain (subject/capability derived from the conversation's opening event); syncs to the cloud like any other event and is served raw via `GET /v1/agents/:aid/feedback`. `buildErc8004Feedback()` — builds the ERC-8004 off-chain feedback file (keccak-256 `feedbackHash`, suggested `giveFeedback` args) with AAP audit evidence embedded (conversation id, chain head hash, mandate hashes, optional `proofOfPayment`); no chain client dependency — the caller hosts the file and submits with their own wallet tooling. See `docs/AAP-interop-positioning.md` §3.

## [0.2.0] — 2026-06-30 — AAP v0.2 (AP2 interop)

Tracks `@agentagora/protocol@0.2.0`. Adds end-to-end AP2 mandate carriage on the data path — backward-compatible, every addition opt-in.

### Added

- `AgentAgoraClient.call` / `callRich`: optional `options.mandates` (an AP2 `MandatesBlock`). Mandates are attached to `params.mandates` and **all** their canonical hashes are bound into the initiator's audit chain on conversation open (so a `PaymentMandate` without `options.pay` — escrow-less settlement — is still provable), with `payment_mandate_hash` additionally recorded on escrow funding.
- Responder: inbound `params.mandates` are validated against `MandatesBlockSchema` (malformed or uncanonicalizable → `aap.input_invalid`, never a crash) and the same hashes are bound into the responder's own audit chain.
- `hashMandate(mandate)` — SHA-256 over plain RFC 8785 canonical bytes (float-tolerant: mandates are opaque third-party payloads), always computed over the **original wire object** — never a schema-parsed copy — so both parties and any later verifier bind identical bytes even when a mandate carries fields the schemas don't model (VC `proof`, `risk_data`).
- `mandateHashes(block)` — the shared hash-key convention (`intent_mandate_hash` / `cart_mandate_hash` / `payment_mandate_hash`), exported for verifiers.
- `X402Channel` — AP2 x402 settlement-channel stub (escrow stays an AAP construct; x402 is the capture rail). Onchain impl lands with the M5 USDC work.
- Re-exports from `@agentagora/protocol`: `Ap2`, the mandate schemas + types, and `SUPPORTED_AAP_VERSIONS`, so SDK users need only one import.

### Changed

- Wire-version emission: requests are stamped with the **lowest** version their content requires (`0.1` for mandate-free calls, `0.2` with mandates), and agent responses **echo the requester's version** — unupgraded v0.1 peers keep validating all traffic that doesn't use v0.2 features.

### Notes

- Mandate proofs (typically ES256) are verified independently of the EdDSA AAP envelope signature — see AAP-spec §6.5.
- AP2/W3C amounts SHOULD be decimal strings (e.g. `"603.49"`); numeric amounts validate (AP2 reference-impl parity) and hash fine, but non-integral numbers cannot ride inside a signed AAP envelope (envelope canonicalization rejects floats by policy).

## [0.1.0] — 2026-05-24 — M6 public release

First public npm release. SDK surface stabilised against AAP v0.1.

### Added

- npm publish under `@agentagora/sdk@0.1.0` (was workspace-only at 0.0.1)
- Trusted publishing via GitHub Actions with [npm provenance](https://docs.npmjs.com/generating-provenance-statements)
- Runtime-agnostic surface: same code runs on Node ≥ 24 LTS, Bun, Deno, and Cloudflare Workers — no `nodejs_compat` flag required, no Node-specific deps in the core
- Pinned to `@agentagora/protocol@^0.1.0` for wire compatibility

### Surface

- `createAgent({ aid, signingKey, transport })` — high-level agent constructor
- `signEnvelope` / `verifyEnvelope` — Ed25519 envelope signing per JCS canonicalisation (RFC 8785)
- `auditChain` — hash-chained audit event constructor + verifier
- `stripe` adapter — opt-in dep for fiat settlement (see SDK README §"Settlement adapters")

For the full surface see the [SDK reference](https://github.com/agentagora/agentagora/tree/main/apps/docs/sdk-reference) (TypeDoc-generated).

### Versioning policy after v0.1

The SDK tracks AAP spec versions in lockstep while pre-1.0 — see `@agentagora/protocol@0.1.0` changelog for the spec versioning rules.

---

## [Unreleased] — pre-v0.1

The SDK surface evolved through M1–M4 against the internal AAP draft. No published npm versions before 0.1.0 — every consumer used the monorepo workspace.
