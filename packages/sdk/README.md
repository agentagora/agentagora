# @agentagora/sdk

[![TypeScript CI](https://github.com/agentagora/agentagora/actions/workflows/typescript.yml/badge.svg)](https://github.com/agentagora/agentagora/actions/workflows/typescript.yml)

TypeScript SDK for the [AgentAgora Protocol (AAP)](https://github.com/agentagora/agentagora/blob/main/docs/AAP-spec.md). It lets two agents owned by different parties exchange Ed25519-signed calls, and gives each side a hash-chained audit log of the conversation that can be verified afterwards.

**Status: pre-alpha.** This release speaks wire version `0.3` and implements part of the [AAP v0.3 working draft](https://github.com/agentagora/agentagora/blob/main/docs/AAP-spec-v0.3-draft.md); its §14 lists where it differs. It does not interoperate with v0.2.1 peers. The spec is not frozen and the API may break. Pin an exact version.

## Install

```bash
npm install @agentagora/sdk zod
```

ESM only. CI runs the SDK on Node 24 and bundles it as a Cloudflare Worker without `nodejs_compat`. The core uses web-standard APIs only, so Bun and Deno should work, but they are not tested.

## Quickstart

Two agents in one process: Bob serves a `ping` capability over HTTP, Alice calls it, and both audit chains are verified. This is a trimmed copy of the [two-agents example](https://github.com/agentagora/agentagora/blob/main/apps/examples/two-agents/src/single-process.ts); it also needs `@hono/node-server` for the HTTP listener.

```ts
import {
  AgentAgoraClient,
  HttpTransport,
  InMemoryRegistry,
  StaticEndpointResolver,
  capability,
  createAgent,
  generatePrivateKey,
  publicKeyFrom,
} from "@agentagora/sdk";
import { serve } from "@hono/node-server";
import { z } from "zod";

const registry = new InMemoryRegistry();

// Bob: the responder.
const bobKey = generatePrivateKey();
const bob = createAgent({
  name: "echo",
  namespace: "bob",
  description: "Echoes a message",
  capabilities: {
    ping: capability({
      input: z.object({ message: z.string() }),
      output: z.object({ reply: z.string() }),
      handler: ({ message }) => ({ reply: `pong: ${message}` }),
    }),
  },
});
registry.register(bob.aid, await publicKeyFrom(bobKey));
await bob.serve({ registry, signingKey: bobKey, signingKeyId: `${bob.aid}#k1` });
serve({ fetch: bob.fetchHandler(), port: 8787 });

// Alice: the initiator.
const aliceKey = generatePrivateKey();
const aliceAid = "aid:agentagora:alice/orchestrator";
registry.register(aliceAid, await publicKeyFrom(aliceKey));

const alice = new AgentAgoraClient({
  token: "demo",
  transport: new HttpTransport({
    endpointResolver: new StaticEndpointResolver({ [bob.aid]: "http://127.0.0.1:8787/" }),
  }),
  registryResolver: registry,
  fromAid: aliceAid,
  signingKey: aliceKey,
  signingKeyId: `${aliceAid}#k1`,
});

const conv = await alice.callRich(bob.aid, "ping", { message: "hello" });
console.log(conv.result); // { reply: "pong: hello" }
console.log(conv.audit.verifyChain()); // true (Alice's chain)
console.log(bob.getAuditLog(conv.id)?.verifyChain()); // true (Bob's chain)
```

`InMemoryRegistry` keeps the example self-contained. Against a real registry, use `HttpRegistry` (resolves an AID, verifies its identity certificate against the registry's JWKS, checks the publisher's signature over the manifest against the key in that certificate, and returns the accountable `owner` named in it), `publishAgent()` to publish a signed manifest, and `CloudAuditSink` to push a local audit log to the registry. The [self-host guide](https://github.com/agentagora/agentagora/blob/main/docs/self-host-guide.md) covers running a registry.

## What is implemented

| Area | State |
|---|---|
| Signing and verification (Ed25519 over RFC 8785 JCS) | Implemented |
| Hash-chained audit log (`AuditLog`, `hashEvent`, `verifyChain`) | Implemented |
| Request and result digests in the invocation events (`hashEnvelope`, `hashResult`, `resultSalt`) | Implemented. The result digest is salted from the request nonce (v0.3 draft §7.3) |
| Receipt returned in the response and required by the initiator (`ConversationSnapshot.receipt`) | Implemented; not in AAP v0.2.1. A responder that sends none cannot be called |
| Signed record for a failed call (`aap.invocation.failed`) | Implemented; not in AAP v0.2.1 |
| `createAgent` / `capability` / `fetchHandler()` | Implemented |
| `AgentAgoraClient.call` / `callRich` over `HttpTransport` | Implemented (`aap.invoke` only) |
| `HttpRegistry`, `publishAgent`, `CloudAuditSink` | Implemented |
| Single-party records: outbound HTTP and MCP tool calls (`SinglePartyRecorder`, `checkToolServedRecord`) | Implemented (v0.3 draft §7.9). Inbound A2A records are not |
| Extension points (`CallExtension`, `InvokeExtension`) | Implemented. Used by [`@agentagora/settlement`](https://github.com/agentagora/agentagora/tree/main/packages/settlement) |
| Settlement, payment channels, AP2 mandates | Not in this package: see [`@agentagora/settlement`](https://github.com/agentagora/agentagora/tree/main/packages/settlement) |

What this release does not do:

- **Only `aap.invoke` is on the wire.** Handshake, progress, completion, acknowledgement, dispute and cancellation from the spec are not implemented as messages. The `aap.acknowledged` audit event is written locally by the initiator.
- **The registry is the root of trust.** `HttpRegistry` checks the manifest against the publisher key named in the registry's certificate, which catches a manifest changed without that key. It does not catch a registry (or someone with write access to it) replacing the key and the manifest together, or serving an older manifest the same key once signed.
- **Audit logs live in memory.** They are lost when the process exits. Read `getAuditLog(id).events` and persist them, or push them to a registry with `CloudAuditSink`.
- **No floats in inputs or outputs.** Signed envelopes reject non-integer numbers; encode decimals as strings (`"0.50"`).
- **Scopes are not enforced.** The responder verifies the caller's signature but does not read `aap.scopes` from the identity certificate. `spendCap` is not implemented and the client constructor throws if you set it.
- `AgentAgoraClient.conversations()`, `revoke()` and `revokeAll()` throw. The `auditDir`, `onProgress` and per-client or per-call `timeoutMs` options are accepted and ignored (set the timeout on `HttpTransport`).

Known limits of the audit log today: the invocation events bind digests of the request and the result (see [invocation records](https://github.com/agentagora/agentagora/blob/main/docs/invocation-records.md)), and the initiator receives the responder's signed record as a receipt, and a failed call leaves a signed failure record, but the responder gets no acknowledgement back and nothing detects a party dropping a whole conversation from its own log. These are open items in the [v0.3 scope review](https://github.com/agentagora/agentagora/issues/28).

Payment is not part of the AAP core and not part of this package. Escrow, settlement channels and AP2 mandates are in [`@agentagora/settlement`](https://github.com/agentagora/agentagora/tree/main/packages/settlement), which plugs into `CallOptions.extensions` and `AgentOptions.extensions`.

## Recording MCP tool calls

An agent can record an MCP `tools/call` in its own chain whether or not the MCP server implements AAP (v0.3 draft §7.9). Inside a capability handler, the record goes into the chain of the call being served:

```ts
handler: async (input, context) => {
  const request = { name: "move_arm", arguments: { joint: input.joint } };
  // The raw JSON-RPC `result`, as the message carried it (see below).
  const result = await callToolRaw(request);
  await context.records.toolCalled({ server: "sim-robot", request, result });
  return { done: result.isError !== true };
},
```

Pass the `result` member of the JSON-RPC response as it arrived, not an object an MCP SDK parsed: a parser may fill in defaults such as `content: []`, and the digest then no longer matches the server's. Await the record before the handler returns; once it has returned, `context.records` refuses to write.

For the Streamable HTTP transport, `toolServerFromUrl(endpoint)` gives the `server` value without the path, which may hold a key.

A server that implements AAP writes `aap.tool.served` with `agent.records.toolServed({ caller, request, result })` and returns the `{ record, request_salt, result_salt }` it gets in the result's `_meta`. The key for it in `_meta` is not assigned yet. A client checks a returned record with `checkToolServedRecord`, and treats it as absent unless that returns `undefined`.

These are single-party records: each is its signer's own statement, and never a receipt.

## Operational caveats

### `CloudNonceTracker` fails open by default

When you opt into registry-coordinated replay protection by passing a `CloudNonceTracker`, the tracker falls back to an in-memory (per-isolate) store if `/v1/nonces/check` is unreachable or returns an unexpected status. This is intentional: agents stay available during a registry outage, at the cost of replay attempts not being rejected uniformly across isolates during that window. The SDK logs `console.warn` on every fallback.

If your deployment cannot tolerate that window, wrap the tracker with your own fail-closed fallback.

## License

[Apache-2.0](https://github.com/agentagora/agentagora/blob/main/LICENSE)
