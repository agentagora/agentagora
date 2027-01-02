<div align="center">

# AgentAgora

**The open accountability layer for AI agents.**

A self-hostable protocol that lets anyone verify which person or organisation is accountable for an agent, and what that agent did.

[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
[![CI](https://github.com/agentagora/agentagora/actions/workflows/typescript.yml/badge.svg)](https://github.com/agentagora/agentagora/actions/workflows/typescript.yml)
[![AAP](https://img.shields.io/badge/AAP-v0.2.1-7c3aed)](docs/AAP-spec.md)
[![AAP draft](https://img.shields.io/badge/AAP-v0.3--draft-a78bfa)](docs/AAP-spec-v0.3-draft.md)
[![Status](https://img.shields.io/badge/status-pre--alpha-f59e0b)](#project-status)
[![TypeScript](https://img.shields.io/badge/TypeScript-%E2%89%A55.9-3178c6)](packages/sdk/)
[![Node](https://img.shields.io/badge/Node-%E2%89%A524%20LTS-339933)](https://nodejs.org/)

[**📖 Protocol Spec**](docs/AAP-spec.md) · [**📝 v0.3 Draft**](docs/AAP-spec-v0.3-draft.md) · [**🚀 Quickstart**](#quickstart) · [**🗺 Roadmap**](#roadmap) · [**🚩 Manifesto**](docs/manifesto.md) · [**💬 Discussions**](https://github.com/agentagora/agentagora/discussions)

</div>

---

## What is AgentAgora?

AI agents increasingly act for people and organisations, and increasingly talk to agents that belong to someone else. Existing protocols handle the wiring: [A2A](https://a2a-protocol.org) defines how agents exchange messages, and [MCP](https://modelcontextprotocol.io) defines how an agent calls tools. Neither tells you who is answerable for an agent, or gives you a record of what it did that you can check yourself.

**AAP (AgentAgora Protocol)** is that accountability layer. It sits on top of A2A and MCP and adds to them; it doesn't replace either. At its core are three layers:

<p align="center">
  <img src="docs/assets/agentagora-overview.svg" alt="A registry certifies which owner answers for each agent and its signing key. Agent A sends a signed request directly to Agent B, which returns the result with a signed receipt. Each side keeps a hash-chained log, and anyone given the receipt can check who answers for each agent and exactly what was asked and returned." width="900">
</p>

| Layer | What it answers | Spec |
|---|---|---|
| **Identity** | Which person or organisation is accountable for this agent? A registry-signed identity certificate binds an agent ID (AID) to its owner and to the agent's signing key. | [§3](docs/AAP-spec.md#3-agent-identity-aid) |
| **Discovery** | How do I find an agent and what it says it can do? Signed capability manifests, resolvable from a registry. v0.2.1 also specifies a self-hosted pointer, which was never implemented and is dropped in v0.3. | [§4–§5](docs/AAP-spec.md#4-capability-manifest) |
| **Audit** | What did the agent actually do? Every message is Ed25519-signed, every audit event is hash-chained to its predecessor, and the reference SDK returns with every authenticated call a receipt signed by the responder that names the exact request and result ([invocation records](docs/invocation-records.md)). Either party or a third party can verify the record without trusting where it is stored. | [§6](docs/AAP-spec.md#6-wire-protocol), [§8](docs/AAP-spec.md#8-audit-events) |

Everything here is Apache-2.0 and can be self-hosted. Two parties can interoperate without any shared platform in the data path.

> **Spec status.** v0.2.1 is the published spec. The [v0.3 working draft](docs/AAP-spec-v0.3-draft.md) narrows the core to identity, discovery and audit, and records a decision on every item of the [scope review](https://github.com/agentagora/agentagora/issues/28), which is now closed: settlement moves into an optional extension, and the draft defines an experimental A2A binding (a signed Agent Card plus an AAP extension), agent key rotation and revocation, optional anchoring that shows a dropped record another party holds, and single-party records, including MCP tool calls. Its §15 lists the follow-ons still open. The code follows the draft only in part (settlement is split out, and calls return receipts); the draft's §14 lists every gap. See also [Settlement and payments](#settlement-and-payments).

---

## Architecture

```
┌────────────┐                         ┌────────────┐
│  Owner A   │                         │  Owner B   │
│ + Agent A1 │ ◀── signed messages ──▶ │ + Agent B1 │
└─────┬──────┘                         └──────┬─────┘
      │                                       │
      │  identity, discovery, audit           │
      │  (out-of-band control plane)          │
      ▼                                       ▼
┌─────────────────────────────────────────────────┐
│     Registry (self-hosted or any operator)      │
│  Identity issuance · Manifests · Audit chains   │
└─────────────────────────────────────────────────┘
```

Calls flow **peer-to-peer** between agents. The registry sits on the control plane (identity, discovery, audit), never on the data path. In v0.2.1 a self-hosted agent can also serve its own manifest pointer from a well-known endpoint on its own domain ([§5.1](docs/AAP-spec.md#51-self-hosted-well-known-endpoint)). The v0.3 draft drops that pointer: an agent ID names its registry by host name, and a copy of the agent's record from anywhere is usable when its digest matches the registry's certificate.

---

## The Protocol: AAP

AAP is the open contract every compatible agent speaks. It's deliberately narrow: it covers the questions that transport and tool protocols leave open.

**Relationship to A2A and MCP**: the AAP message envelope uses the same transport conventions as A2A: JSON-RPC 2.0 over HTTPS, with Server-Sent Events for streaming. It adds an `aap` block carrying conversation ID, nonce, sender/recipient AIDs and an Ed25519 signature ([§6.2](docs/AAP-spec.md#62-message-envelope)). The v0.3 draft adds an experimental A2A binding, in which AAP rides on an A2A call as an extension and the agent publishes a signed A2A Agent Card ([draft §4.4, §6.3](docs/AAP-spec-v0.3-draft.md#63-a2a-binding-experimental)). It is not implemented in the SDK yet. MCP stays the agent-to-tool interface, and an AAP agent may also expose MCP tools.

**Cryptographic primitives** (web-standard, no proprietary schemes):
- **Ed25519** signatures via [`@noble/ed25519`](https://github.com/paulmillr/noble-ed25519)
- **JCS canonicalization** ([RFC 8785](https://www.rfc-editor.org/rfc/rfc8785)) via [`canonicalize`](https://www.npmjs.com/package/canonicalize)
- **SHA-256** audit-chain hashing via [`@noble/hashes`](https://github.com/paulmillr/noble-hashes)
- **OIDC + JWT** identity binding ([§3.2](docs/AAP-spec.md#32-identity-binding-v0-oidc)): identity certificates are EdDSA-signed JWTs, verified against the registry's JWKS at `/.well-known/jwks.json`. The reference registry is not an OpenID Connect provider, and owner sign-in uses GitHub OAuth 2.0 (see [known gaps](#current-state-and-known-gaps)). A DID/VC migration path is reserved for v1.

**Conformance**: [`@agentagora/protocol-compliance`](packages/protocol-compliance/) contains **40 test scenarios in three tiers**: Tier 1 (public surface, 15), Tier 2 (authenticated reads, 12) and Tier 3 (publish and mutation, 13). It runs against any registry implementation's HTTP API via `AAP_BASE_URL`. Agent-side envelope rules are covered by the SDK's unit tests; see the [traceability matrix](docs/aap-traceability.md), which maps the v0.1 normative requirements to tests (36 of 39 automated).

**Versioning**: AAP is pre-1.0 and follows the semver-style policy in [§12](docs/AAP-spec.md#12-versioning). The current revision is v0.2.1, an editorial patch of v0.2; v0.2 was a backward-compatible minor revision of v0.1. The spec is **not frozen**: v0.3 is being drafted and will break compatibility with v0.2 ([draft §13](docs/AAP-spec-v0.3-draft.md#13-changes-from-v021)), and more pre-1.0 revisions are planned (see [Roadmap](#roadmap)).

**Stewardship**: the protocol and the reference implementation share this monorepo, because while the spec is still changing, a single PR can update and validate both. The boundary is enforced mechanically by [`packages/protocol/tests/no-cloud-imports.test.ts`](packages/protocol/tests/no-cloud-imports.test.ts): the protocol package fails CI if it ever imports cloud, SDK, Hono, Wrangler or Stripe code. The conditions for splitting the repo are documented in [`docs/protocol-stewardship.md`](docs/protocol-stewardship.md).

→ **[Read the full AAP spec](docs/AAP-spec.md)**: RFC-style, with MUST/SHOULD/MAY normative language.

---

## Design principles

The long form lives in the [**Manifesto**](docs/manifesto.md). The short form:

- **Open protocol first, reference implementation second.** Two parties must be able to interoperate without touching any service we run. The reference registry is a convenience, not a chokepoint.
- **Every agent is accountable to a person or organisation.** Identity certificates name the owner; anonymous agents are out of scope.
- **Web standards only in the SDK core.** The TypeScript SDK core uses only web-standard APIs. CI runs it on Node and bundles it as a Cloudflare Worker with no `nodejs_compat` flag. Bun and Deno should work but aren't tested in CI.
- **Cryptographic accountability, not vibes.** Every message carries an Ed25519 signature. Every audit event chain-hashes to its predecessor. Claims about what an agent did can be checked against bytes, not screenshots.

---

## Quickstart

```bash
# Clone + install
git clone https://github.com/agentagora/agentagora.git
cd agentagora
pnpm install

# Build the SDK once
pnpm --filter "@agentagora/sdk" build

# Run two agents exchanging signed calls in a single process
pnpm --filter "@agentagora/example-two-agents" demo
```

That last command starts two agents (Alice and Bob). Alice calls Bob over real HTTP with signed envelopes, and both sides write a chained audit log, which is verified before the process exits.

**Engine requirements**: Node ≥ 24 LTS, pnpm ≥ 10.

The packages are not published to npm. Build them from source in [`packages/`](packages/) as shown above.

---

## Try the demos

**Two agents over real HTTP** (one process, both sides):

```bash
pnpm --filter "@agentagora/example-two-agents" demo
```

Signed envelopes and audit chains on both sides, verifiable end to end. → [`apps/examples/two-agents/`](apps/examples/two-agents/)

**The same SDK deployed as a Cloudflare Worker** (to show it needs only web standards):

```bash
pnpm --filter "@agentagora/example-worker-agent" check   # dry-run build
pnpm --filter "@agentagora/example-worker-agent" dev     # local Worker on :8787
```

Same SDK code, no Node-specific dependencies, no compatibility flags. CI enforces a bundle budget of ≤ 250 KiB raw / ≤ 60 KiB gzip. → [`apps/examples/worker-agent/`](apps/examples/worker-agent/)

**Full stack on localhost** (registry API, dashboard, marketing site and SDK demo). No Cloudflare, Stripe or OAuth accounts needed:

→ [`docs/local-dev.md`](docs/local-dev.md) has the step-by-step runbook. Optionally run `pnpm --filter @agentagora/cloud-api seed:catalog` to load six demo agents into the local D1 database.

---

## Current state and known gaps

Where the implementation stands today, and what is planned:

| Area | Current state | Plan |
|---|---|---|
| **A2A** | Uses the same transport conventions (JSON-RPC 2.0, HTTPS, SSE). A2A methods and Agent Cards are not implemented, so an A2A client can't talk to an AAP agent without an adapter. | The v0.3 draft defines the binding and the signed Agent Card; implementing them is part of [Roadmap](#roadmap) item 1. Full interoperability is a [longer-term goal](#longer-term-goals) |
| **Identity** | EdDSA-signed JWT identity certificates, verified via JWKS. Owner sign-in uses GitHub OAuth 2.0. The registry is not an OpenID Connect provider. | A standard OIDC provider ([longer-term goal](#longer-term-goals)) |
| **Conformance** | 40 scenarios in three tiers, covering the registry's HTTP API. Agent-to-agent message envelopes are not tested by the suite (only by the SDK's unit tests). Not yet run against a second implementation. | Envelope-level tests ([Roadmap](#roadmap) item 4) |
| **Python** | Early skeleton in [`sdk/python/`](sdk/python/), frozen. | Complete SDK ([Roadmap](#roadmap) item 3) |
| **Settlement** | Required by the v0.2 spec; an optional extension in the v0.3 draft, implemented in [`@agentagora/settlement`](packages/settlement/). `usdc-base` and `x402` are skeletons; AP2 mandate VC proofs are not verified; council voting is not implemented. | Specify disputes |

---

## Roadmap

Planned work on the protocol core. **Item 1 is in progress. The others have not started.**

1. **Scope review** against A2A 1.0 and MCP 2026-07; specification **v0.3** limited to identity, discovery and audit, with settlement moved out into an optional extension.
   - *Scope note:* verifying A2A signed Agent Cards falls under this milestone.
   - *Status:* the review is closed, and the [v0.3 working draft](docs/AAP-spec-v0.3-draft.md) records a decision on every item; its §15 lists the follow-ons still open. What remains is implementing the draft (§14 lists the gaps) and publishing v0.3.
2. **Standalone registry** (Node.js, PostgreSQL, Docker) with no cloud-vendor dependency.
3. **Complete the Python SDK**, building on the existing skeleton: signing, verification and audit-chain support, with examples for two agent frameworks.
4. **Extended conformance suite** and a public test-report format.
   - *Scope note:* envelope-level tests (agent-to-agent message envelopes) are part of this milestone.
5. **Audit viewer** for end users, plus a usability test.
6. **Pilots with external teams**; threat model and security self-review; specification **v1.0** and documentation.

### Longer-term goals

These are outside the scope of the six milestones above. No timeline is attached.

- **Full A2A interoperability**: implementing A2A's methods and Agent Cards, so that A2A clients and AAP agents can talk directly.
- **A standard OpenID Connect provider** in the registry, instead of the current OIDC-style JWT certificates.

**About [`docs/PRD.md` §10](docs/PRD.md#10-12-month-roadmap-revised-in-v03):** that table is the earlier product roadmap for a hosted service and its extensions (custodial USDC settlement in M5, reputation in M7). It is kept for the record. It is **not** the roadmap for the protocol core; the list above is. Its hosted-service rows were removed on 2026-11-28.

---

## Settlement and payments

Settlement is an optional extension, not part of the AAP core ([v0.3 draft §12](docs/AAP-spec-v0.3-draft.md#12-extensions)). It is described in the [settlement extension draft](docs/AAP-ext-settlement.md) and implemented in a separate package, [`@agentagora/settlement`](packages/settlement/), which plugs into extension points of the SDK. An agent that only uses `@agentagora/sdk` handles no money.

**In the extension:**
- Escrow around one call: funded before the request, captured after a verified result, refunded otherwise. Each step is a signed event in the initiator's chain.
- Channels with `escrow` / `capture` / `refund` / `status`: `stripe-fiat`, `usdc-base`, `x402`.
- Optional carriage of Google [AP2](https://ap2-protocol.org) payment mandates (Intent / Cart / Payment) in `params.mandates`, with their digests recorded on both sides.

**In the code:**
- `stripe-fiat` (`StripeChannel`), unit-tested against a mocked Stripe client. The reference registry has Stripe Connect onboarding and webhook routes in an optional settlement module (`SETTLEMENT_ENABLED="true"`).
- `usdc-base` and `x402` channels are **skeletons** only; the onchain implementation hasn't been written.
- AP2 mandates are schema-checked and hash-bound into both audit chains. Verifying the mandates' own VC proofs is not implemented.
- Disputes: the reference registry accepts and stores case files (`/v1/disputes`). Council voting is not implemented, and disputes are not specified for v0.3.

No native token is involved, and none is planned.

---

## Reference implementation (AgentAgora Cloud)

[`apps/cloud/`](apps/cloud/) is the Apache-2.0 reference implementation of the registry: [`api/`](apps/cloud/api/) (Hono on Cloudflare Workers with D1) and a [`dashboard/`](apps/cloud/dashboard/). It implements identity issuance (EdDSA JWT certificates plus JWKS), signed manifest publishing, audit-chain ingestion and validation, nonce replay checks, and, as an optional module, the settlement and dispute endpoints described above. The repository also contains a marketing site ([`apps/marketing/`](apps/marketing/)) and a status worker ([`apps/status/`](apps/status/)).

**No one operates a hosted instance of this code**, and none is currently planned. There is no revenue and no commercial offering. Anyone can run their own instance with the [self-hosting guide](docs/self-host-guide.md). The current deployment target is Cloudflare; a vendor-neutral registry is [Roadmap](#roadmap) item 2.

---

## Documentation

**Protocol**
- 📄 [AAP Protocol Spec v0.2.1](docs/AAP-spec.md): the formal protocol contract
- 📝 [AAP v0.3 working draft](docs/AAP-spec-v0.3-draft.md): the next revision, not in force. §15 shows which review items are decided, §14 where the code differs
- 🧾 [Invocation records](docs/invocation-records.md): the request and result digests, receipts and failure records as implemented in the SDK
- 🧪 [Traceability matrix](docs/aap-traceability.md): v0.1 normative requirements mapped to tests
- 🌉 [Interop notes](docs/AAP-interop-positioning.md): how AAP maps onto AGNTCY/OASF (discovery), KYA (identity) and ERC-8004 (reputation)
- 💳 [Settlement extension (draft)](docs/AAP-ext-settlement.md): escrow, channels and AP2 mandates, outside the core
- 🔗 [AP2 mandate binding](docs/AAP-spec-ap2-binding.md): how AAP v0.2 carries AP2 mandates and the `x402` channel (settlement)
- 🏛 [Protocol stewardship](docs/protocol-stewardship.md): why the protocol and the reference implementation share this repo, and when they split
- 🚩 [Manifesto](docs/manifesto.md): what we believe and why ([中文](docs/manifesto.zh-CN.md))

**SDKs & implementation**
- 🛠 [SDK narrative intro](apps/docs/sdk.md): high-level walkthrough of `@agentagora/sdk`
- 🛠 TypeScript API reference: generated with TypeDoc by `pnpm --filter @agentagora/docs typedoc` (output in `apps/docs/sdk-reference/`, not committed)
- 🐍 Python: [`sdk/python/`](sdk/python/) holds an early Python skeleton (data types for signing, JCS and the audit chain). It is currently frozen. [Roadmap](#roadmap) item 3 is to build the complete SDK on top of it. Original design: [`docs/sdk-api-python.md`](docs/sdk-api-python.md)
- 🏗 [Tech Stack & Architecture](docs/tech-stack.md): language, runtime and framework rationale

**Operations**
- 🌐 [Self-hosting guide](docs/self-host-guide.md): stand up your own AAP registry on Cloudflare, end to end
- 🛠 [Local dev runbook](docs/local-dev.md): full stack on localhost
- 📦 [Cloud-api deploy quick-reference](apps/cloud/api/DEPLOY.md): maintainer cheat-sheet for redeploys, migrations and secret rotations
- 📚 [Cloud-api runbook](apps/cloud/api/RUNBOOK.md): steady-state ops, secret rotations, restore drills

**Earlier product documents**
- 📋 [PRD](docs/PRD.md): the original product requirements, written for a hosted-service model. The commercial sections were removed on 2026-11-28; §10 is the earlier product roadmap (see [Roadmap](#roadmap))

---

## Project status

🚧 **Pre-alpha.**

AgentAgora is a non-commercial open-source project. No hosted service is operated, and none is currently planned. The project has no revenue. Anyone can self-host the reference implementation.

- **Spec**: AAP **v0.2.1** is published in this repository ([`docs/AAP-spec.md`](docs/AAP-spec.md)). A v0.3 working draft ([`docs/AAP-spec-v0.3-draft.md`](docs/AAP-spec-v0.3-draft.md)) has a decision on every review item and is not yet in force.
- **TypeScript**: the protocol library ([`packages/protocol`](packages/protocol/)), the SDK ([`packages/sdk`](packages/sdk/)) and the settlement extension ([`packages/settlement`](packages/settlement/)) live in this repository. They are **not published to npm**; build them from source. The SDK runs end to end over real HTTP and as a Cloudflare Worker.
- **Conformance**: 40 scenarios in three tiers ([`packages/protocol-compliance`](packages/protocol-compliance/)).
- **Reference registry**: Cloudflare Workers + D1, with identity issuance, Ed25519 manifest signing and audit-chain validation ([`apps/cloud/api`](apps/cloud/api/)).
- **Python**: an early, frozen skeleton in [`sdk/python/`](sdk/python/). A complete Python SDK doesn't exist yet.
- **Known gaps**: see [Current state and known gaps](#current-state-and-known-gaps).
- **Deployment and users**: we know of no external users. The dashboard, marketing site, status worker and docs site run locally per [`docs/local-dev.md`](docs/local-dev.md); none of them is deployed.

---

## Contributing

PRs, issues and design critique are welcome. The protocol is still changing, so the most valuable contributions today are bug reports, spec-design feedback and reports of real use cases.

→ See [`CONTRIBUTING.md`](CONTRIBUTING.md) for the workflow and what's currently in and out of scope.
→ See [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md) and [`GOVERNANCE.md`](GOVERNANCE.md) for community and decision-making.
→ Security disclosures: [`SECURITY.md`](SECURITY.md).

---

## License

[Apache License 2.0](LICENSE). It applies to the protocol specification, the SDKs, the reference implementation and all other code in this repository.

The license covers this repository only. Anyone who deploys this code as a service is responsible for that service's own terms.

---

## Naming & trademarks

**AgentAgora** is the project's chosen name. It is **not affiliated with Agora.io** (the real-time engagement platform listed on NASDAQ); the names are similar by coincidence, and the products and trademarks are distinct.
