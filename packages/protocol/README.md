# @agentagora/protocol

> Wire types and Zod schemas for the AgentAgora Protocol (AAP). Single source of truth for protocol-level definitions.

**Scope contract.** This package is the reference TypeScript implementation of AAP and **depends on no AgentAgora Cloud code**. It does not import from `apps/**`, does not assume Cloudflare Workers, D1, KV, or Stripe, and is not coupled to any single registry implementation. The intent is that this directory can be lifted into its own repository at any time without code changes — see [`docs/protocol-stewardship.md`](https://github.com/agentagora/agentagora/blob/main/docs/protocol-stewardship.md) for the triggers that flip us to splitting it out. CI enforces the boundary in `tests/no-cloud-imports.test.ts`.

This package defines, in TypeScript, every shape that crosses the wire in AAP:

- **Identity** — `AID` URI, branded string, parser
- **Manifest** — capability declarations with SLA and privacy; members an extension defines, such as settlement's `pricing` and `accepts`, are kept as signed
- **Envelope** — JSON-RPC 2.0 + AAP signed extensions
- **Audit Event** — chained, signed log records
- **Conversation** — status values a conversation snapshot reports (no state machine: the v0.3 draft removes it)
- **Errors** — wire codes ↔ typed identifiers
- **Constants** — protocol version, method names, audit event types (settlement channel ids and AP2 constants are in `@agentagora/settlement`)

It is consumed by `@agentagora/sdk`, the Cloud Platform, and the Dashboard. Other-language SDKs (e.g., the Python SDK) generate their types from the JSON Schemas this package emits.

The schemas mirror [docs/AAP-spec.md](https://github.com/agentagora/agentagora/blob/main/docs/AAP-spec.md). When the spec moves, this package moves; the SDK and Cloud Platform follow via type errors at compile time.

## Install

```bash
npm install @agentagora/protocol
```

ESM only. **Pre-alpha:** this release implements AAP v0.2.1 (`AAP_VERSION` is `"0.2"`). The package version is not the spec version. The spec is not frozen; pin an exact version.

## Usage

```typescript
import { ManifestSchema, parseAid, Methods } from "@agentagora/protocol";

const manifest = ManifestSchema.parse(rawJson);
const aid = parseAid("aid:agentagora:acme/code-review");
console.log(Methods.Invoke); // "aap.invoke"
```

## Subpath exports

For tree-shaking, prefer subpath imports:

```typescript
import { ManifestSchema } from "@agentagora/protocol/manifest";
import { parseAid } from "@agentagora/protocol/identity";
```

## License

[Apache-2.0](https://github.com/agentagora/agentagora/blob/main/LICENSE)
