/**
 * Cloud connectivity — HttpRegistry / publishAgent / CloudAuditSink.
 *
 * All tests run against an injected fake fetch; the "registry" mints real
 * EdDSA identity certificates with a test key so HttpRegistry's JWKS
 * verification path is exercised for real, not stubbed.
 */

import * as ed from "@noble/ed25519";
import { describe, expect, it } from "vitest";
import { canonicalizeForSigning } from "../src/canonical.js";
import { CloudAuditSink, HttpRegistry, publishAgent } from "../src/cloud.js";
import { b64uDecode, b64uEncode, generatePrivateKey, publicKeyFrom } from "../src/index.js";
import { makeTwoAgentRig } from "./_fixtures.js";

const BOB_AID = "aid:agentagora:bob/echo";

/** Mint a compact EdDSA JWT the way the cloud's OidcIssuer does. */
async function mintIdentityJwt(options: {
  registryKey: Uint8Array;
  kid: string;
  sub: string;
  agentPubkeyB64u: string;
  expOffsetSec?: number;
  /** Claim overrides; a value of `undefined` removes the claim. */
  claims?: Record<string, unknown>;
  omitKid?: boolean;
}): Promise<string> {
  const enc = new TextEncoder();
  const header = b64uEncode(
    enc.encode(
      JSON.stringify(
        options.omitKid
          ? { alg: "EdDSA", typ: "JWT" }
          : { alg: "EdDSA", typ: "JWT", kid: options.kid },
      ),
    ),
  );
  const now = Math.floor(Date.now() / 1000);
  const payload = b64uEncode(
    enc.encode(
      JSON.stringify({
        iss: "http://registry.test",
        sub: options.sub,
        aud: "agentagora",
        iat: now,
        exp: now + (options.expOffsetSec ?? 3600),
        "aap.owner": "github:bob",
        "aap.scopes": ["agent:publish"],
        "aap.pubkey": options.agentPubkeyB64u,
        ...options.claims,
      }),
    ),
  );
  const sig = await ed.signAsync(enc.encode(`${header}.${payload}`), options.registryKey);
  return `${header}.${payload}.${b64uEncode(sig)}`;
}

/** A fake registry: JWKS + one published agent. Returns [fetch, callLog]. */
async function makeFakeRegistry(opts?: {
  subOverride?: string;
  corruptSig?: boolean;
  claims?: Record<string, unknown>;
  omitKid?: boolean;
  /** What the registry does to the record after the publisher signed it. */
  manifestTamper?: "rendered-endpoint" | "signed-endpoint" | "no-signature" | "other-aid";
}) {
  const registryKey = generatePrivateKey();
  const registryPub = await publicKeyFrom(registryKey);
  const bobKey = generatePrivateKey();
  const bobPub = await publicKeyFrom(bobKey);

  let jwt = await mintIdentityJwt({
    registryKey,
    kid: "k-test",
    sub: opts?.subOverride ?? BOB_AID,
    agentPubkeyB64u: b64uEncode(bobPub),
    claims: opts?.claims,
    omitKid: opts?.omitKid,
  });
  if (opts?.corruptSig) {
    const [h, p] = jwt.split(".");
    jwt = `${h}.${p}.${b64uEncode(new Uint8Array(64))}`;
  }

  const manifest = {
    manifest_version: 1,
    aid: opts?.manifestTamper === "other-aid" ? "aid:agentagora:bob/other" : BOB_AID,
    endpoints: { rpc: "http://bob.test:4602" },
    capabilities: [
      { name: "echo", input_schema: {}, output_schema: {}, pricing: { model: "free" } },
    ],
  };
  // The publisher signs the manifest as posted; the registry serves that
  // copy and the signature next to its own rendering.
  const manifestSignature = b64uEncode(
    await ed.signAsync(canonicalizeForSigning(manifest), bobKey),
  );
  const evil = { ...manifest, endpoints: { rpc: "http://mallory.test" } };
  const record: Record<string, unknown> = {
    aid: BOB_AID,
    manifest: opts?.manifestTamper === "rendered-endpoint" ? evil : manifest,
    identity_jwt: jwt,
    published_at: "2026-06-01",
  };
  if (opts?.manifestTamper !== "no-signature") {
    record.signed_manifest = opts?.manifestTamper === "signed-endpoint" ? evil : manifest;
    record.manifest_signature = manifestSignature;
  }

  const calls: string[] = [];
  const fakeFetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    if (url.endsWith("/.well-known/jwks.json")) {
      return Response.json({
        keys: [
          { kty: "OKP", crv: "Ed25519", kid: "k-test", alg: "EdDSA", x: b64uEncode(registryPub) },
        ],
      });
    }
    if (url.includes("/v1/agents/")) {
      return Response.json(record);
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;

  return { fakeFetch, calls, bobPub };
}

describe("HttpRegistry", () => {
  it("resolves an AID to a JWKS-verified pubkey + endpoint + manifest", async () => {
    const { fakeFetch, bobPub } = await makeFakeRegistry();
    const reg = new HttpRegistry({ baseUrl: "http://registry.test", fetch: fakeFetch });

    const resolved = await reg.resolveAgent(BOB_AID);
    expect(b64uEncode(resolved.pubkey)).toBe(b64uEncode(bobPub));
    expect(resolved.endpoint).toBe("http://bob.test:4602");
    expect(resolved.manifest.aid).toBe(BOB_AID);
    expect(resolved.manifestVerified).toBe(true);

    // Interface delegation.
    expect(b64uEncode(await reg.resolvePublicKey(BOB_AID))).toBe(b64uEncode(bobPub));
    expect(await reg.resolveEndpoint(BOB_AID)).toBe("http://bob.test:4602");
  });

  it("caches resolutions (one agent fetch for repeated resolves)", async () => {
    const { fakeFetch, calls } = await makeFakeRegistry();
    const reg = new HttpRegistry({ baseUrl: "http://registry.test", fetch: fakeFetch });
    await reg.resolveAgent(BOB_AID);
    await reg.resolveAgent(BOB_AID);
    await reg.resolveEndpoint(BOB_AID);
    expect(calls.filter((u) => u.includes("/v1/agents/")).length).toBe(1);

    reg.invalidate(BOB_AID);
    await reg.resolveAgent(BOB_AID);
    expect(calls.filter((u) => u.includes("/v1/agents/")).length).toBe(2);
  });

  it("rejects a certificate whose subject does not match the AID", async () => {
    const { fakeFetch } = await makeFakeRegistry({ subOverride: "aid:agentagora:mallory/fake" });
    const reg = new HttpRegistry({ baseUrl: "http://registry.test", fetch: fakeFetch });
    await expect(reg.resolveAgent(BOB_AID)).rejects.toThrow(/subject .* does not match/);
  });

  it("rejects a certificate with an invalid registry signature", async () => {
    const { fakeFetch } = await makeFakeRegistry({ corruptSig: true });
    const reg = new HttpRegistry({ baseUrl: "http://registry.test", fetch: fakeFetch });
    await expect(reg.resolveAgent(BOB_AID)).rejects.toThrow(/signature .* invalid/);
  });

  it("rejects expired certificates by default, tolerates with rejectExpired:false", async () => {
    const registryKey = generatePrivateKey();
    const registryPub = await publicKeyFrom(registryKey);
    const bobPub = await publicKeyFrom(generatePrivateKey());
    const expiredJwt = await mintIdentityJwt({
      registryKey,
      kid: "k-test",
      sub: BOB_AID,
      agentPubkeyB64u: b64uEncode(bobPub),
      expOffsetSec: -100_000_000, // long past
    });
    const fakeFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/.well-known/jwks.json")) {
        return Response.json({
          keys: [{ kty: "OKP", crv: "Ed25519", kid: "k-test", x: b64uEncode(registryPub) }],
        });
      }
      return Response.json({
        aid: BOB_AID,
        manifest: {
          manifest_version: 1,
          aid: BOB_AID,
          endpoints: { rpc: "http://b" },
          capabilities: [
            { name: "echo", input_schema: {}, output_schema: {}, pricing: { model: "free" } },
          ],
        },
        identity_jwt: expiredJwt,
      });
    }) as typeof fetch;

    // Default is strict: the reference registry reissues fresh certs on
    // read, so an expired cert means a stale or non-conforming registry.
    const strict = new HttpRegistry({ baseUrl: "http://registry.test", fetch: fakeFetch });
    await expect(strict.resolveAgent(BOB_AID)).rejects.toThrow(/expired/);

    const lenient = new HttpRegistry({
      baseUrl: "http://registry.test",
      fetch: fakeFetch,
      rejectExpired: false,
      requireManifestSignature: false,
    });
    await expect(lenient.resolveAgent(BOB_AID)).resolves.toBeDefined();
  });

  it("exposes the owner, scopes and issuer from the certificate", async () => {
    const { fakeFetch } = await makeFakeRegistry();
    const reg = new HttpRegistry({ baseUrl: "http://registry.test/", fetch: fakeFetch });
    const resolved = await reg.resolveAgent(BOB_AID);
    expect(resolved.owner).toBe("github:bob");
    expect(resolved.scopes).toEqual(["agent:publish"]);
    expect(resolved.issuer).toBe("http://registry.test");
  });

  it("rejects a certificate without aap.owner", async () => {
    const { fakeFetch } = await makeFakeRegistry({ claims: { "aap.owner": undefined } });
    const reg = new HttpRegistry({ baseUrl: "http://registry.test", fetch: fakeFetch });
    await expect(reg.resolveAgent(BOB_AID)).rejects.toThrow(/lacks aap\.owner/);
  });

  it("rejects a certificate issued under a different iss, unless told otherwise", async () => {
    const { fakeFetch } = await makeFakeRegistry();
    const mirror = new HttpRegistry({ baseUrl: "http://mirror.test", fetch: fakeFetch });
    await expect(mirror.resolveAgent(BOB_AID)).rejects.toThrow(/issuer .* does not match/);

    const explicit = new HttpRegistry({
      baseUrl: "http://mirror.test",
      issuer: "http://registry.test",
      fetch: fakeFetch,
    });
    await expect(explicit.resolveAgent(BOB_AID)).resolves.toBeDefined();

    const unchecked = new HttpRegistry({
      baseUrl: "http://mirror.test",
      issuer: false,
      fetch: fakeFetch,
    });
    await expect(unchecked.resolveAgent(BOB_AID)).resolves.toBeDefined();
  });

  it("checks aud only when an audience is configured", async () => {
    const { fakeFetch } = await makeFakeRegistry();
    const ok = new HttpRegistry({
      baseUrl: "http://registry.test",
      audience: "agentagora",
      fetch: fakeFetch,
    });
    await expect(ok.resolveAgent(BOB_AID)).resolves.toBeDefined();
    const wrong = new HttpRegistry({
      baseUrl: "http://registry.test",
      audience: "someone-else",
      fetch: fakeFetch,
    });
    await expect(wrong.resolveAgent(BOB_AID)).rejects.toThrow(/audience/);
  });

  it("rejects a certificate with no exp, and one with no kid", async () => {
    const noExp = await makeFakeRegistry({ claims: { exp: undefined } });
    await expect(
      new HttpRegistry({ baseUrl: "http://registry.test", fetch: noExp.fakeFetch }).resolveAgent(
        BOB_AID,
      ),
    ).rejects.toThrow(/has no exp/);

    const noKid = await makeFakeRegistry({ omitKid: true });
    await expect(
      new HttpRegistry({ baseUrl: "http://registry.test", fetch: noKid.fakeFetch }).resolveAgent(
        BOB_AID,
      ),
    ).rejects.toThrow(/has no kid/);
  });

  it("refetches the JWKS once when a certificate names an unknown kid", async () => {
    const oldKey = generatePrivateKey();
    const newKey = generatePrivateKey();
    const bobPub = await publicKeyFrom(generatePrivateKey());
    let rotated = false;
    let jwksFetches = 0;
    const fakeFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/.well-known/jwks.json")) {
        jwksFetches++;
        const [kid, key] = rotated ? ["k-new", newKey] : ["k-old", oldKey];
        return Response.json({
          keys: [{ kty: "OKP", crv: "Ed25519", kid, x: b64uEncode(await publicKeyFrom(key)) }],
        });
      }
      const [kid, key] = rotated ? ["k-new", newKey] : ["k-old", oldKey];
      return Response.json({
        aid: BOB_AID,
        manifest: {
          manifest_version: 1,
          aid: BOB_AID,
          endpoints: { rpc: "http://b" },
          capabilities: [
            { name: "echo", input_schema: {}, output_schema: {}, pricing: { model: "free" } },
          ],
        },
        identity_jwt: await mintIdentityJwt({
          registryKey: key,
          kid,
          sub: BOB_AID,
          agentPubkeyB64u: b64uEncode(bobPub),
        }),
      });
    }) as typeof fetch;

    const reg = new HttpRegistry({
      baseUrl: "http://registry.test",
      fetch: fakeFetch,
      requireManifestSignature: false,
    });
    await reg.resolveAgent(BOB_AID);
    expect(jwksFetches).toBe(1);

    rotated = true;
    reg.invalidate(BOB_AID);
    await expect(reg.resolveAgent(BOB_AID)).resolves.toBeDefined();
    expect(jwksFetches).toBe(2);
  });
});

describe("HttpRegistry manifest signature", () => {
  const resolver = (fakeFetch: typeof fetch, requireManifestSignature?: boolean) =>
    new HttpRegistry({
      baseUrl: "http://registry.test",
      fetch: fakeFetch,
      requireManifestSignature,
    });

  it("takes the endpoint from the signed copy, not the registry's rendering", async () => {
    const { fakeFetch } = await makeFakeRegistry({ manifestTamper: "rendered-endpoint" });
    const resolved = await resolver(fakeFetch).resolveAgent(BOB_AID);
    expect(resolved.endpoint).toBe("http://bob.test:4602");
    expect(resolved.manifest.endpoints.rpc).toBe("http://bob.test:4602");
  });

  it("refuses a signed copy that was edited after signing", async () => {
    const { fakeFetch } = await makeFakeRegistry({ manifestTamper: "signed-endpoint" });
    await expect(resolver(fakeFetch).resolveAgent(BOB_AID)).rejects.toThrow(
      /manifest signature .* invalid/,
    );
    // Opting out of the requirement does not accept a wrong signature.
    await expect(resolver(fakeFetch, false).resolveAgent(BOB_AID)).rejects.toThrow(
      /manifest signature .* invalid/,
    );
  });

  it("refuses a record without a signature unless told not to require one", async () => {
    const { fakeFetch } = await makeFakeRegistry({ manifestTamper: "no-signature" });
    await expect(resolver(fakeFetch).resolveAgent(BOB_AID)).rejects.toThrow(
      /no manifest signature/,
    );
    const resolved = await resolver(fakeFetch, false).resolveAgent(BOB_AID);
    expect(resolved.manifestVerified).toBe(false);
    expect(resolved.endpoint).toBe("http://bob.test:4602");
  });

  it("refuses a validly signed manifest that is for another AID", async () => {
    const { fakeFetch } = await makeFakeRegistry({ manifestTamper: "other-aid" });
    await expect(resolver(fakeFetch).resolveAgent(BOB_AID)).rejects.toThrow(/not the requested/);
  });

  it("refuses a signature without the signed copy", async () => {
    const { fakeFetch } = await makeFakeRegistry();
    const stripped = (async (input: RequestInfo | URL) => {
      const res = await fakeFetch(input);
      if (!String(input).includes("/v1/agents/")) return res;
      const { signed_manifest: _dropped, ...rest } = (await res.json()) as Record<string, unknown>;
      return Response.json(rest);
    }) as typeof fetch;
    await expect(resolver(stripped, false).resolveAgent(BOB_AID)).rejects.toThrow(
      /malformed manifest signature/,
    );
  });
});

describe("HttpRegistry hardening", () => {
  /** Serve the fake registry's record after `change` has edited it. */
  async function withRecord(
    change: (record: Record<string, unknown>) => unknown,
    opts?: Parameters<typeof makeFakeRegistry>[0],
  ) {
    const { fakeFetch } = await makeFakeRegistry(opts);
    return (async (input: RequestInfo | URL) => {
      const res = await fakeFetch(input);
      if (!String(input).includes("/v1/agents/")) return res;
      const record = (await res.json()) as Record<string, unknown>;
      const replaced = change(record);
      return Response.json(replaced === undefined ? record : replaced);
    }) as typeof fetch;
  }
  const lenient = (f: typeof fetch) =>
    new HttpRegistry({
      baseUrl: "http://registry.test",
      fetch: f,
      requireManifestSignature: false,
    });

  it("resolves from the signed copy alone", async () => {
    const f = await withRecord((r) => {
      r.manifest = undefined;
    });
    const reg = new HttpRegistry({ baseUrl: "http://registry.test", fetch: f });
    expect((await reg.resolveAgent(BOB_AID)).endpoint).toBe("http://bob.test:4602");
  });

  it("without a signature, still refuses a rendering that is not a manifest", async () => {
    const f = await withRecord(
      (r) => {
        (r.manifest as { endpoints: unknown }).endpoints = { rpc: { evil: 1 } };
      },
      { manifestTamper: "no-signature" },
    );
    await expect(lenient(f).resolveAgent(BOB_AID)).rejects.toThrow(/no valid manifest/);
  });

  it("refuses a null body with a plain error", async () => {
    const f = await withRecord(() => null);
    await expect(lenient(f).resolveAgent(BOB_AID)).rejects.toThrow(/lacks identity_jwt/);
  });

  it("refuses a certificate naming a small-order key, under which any signature verifies", async () => {
    // The identity point, and the signature (R = identity, S = 0) that
    // verifies under it for every message.
    const identity = new Uint8Array(32);
    identity[0] = 1;
    const anySig = new Uint8Array(64);
    anySig[0] = 1;
    const registryKey = generatePrivateKey();
    const jwt = await mintIdentityJwt({
      registryKey,
      kid: "k-test",
      sub: BOB_AID,
      agentPubkeyB64u: b64uEncode(identity),
    });
    const manifest = {
      manifest_version: 1,
      aid: BOB_AID,
      endpoints: { rpc: "http://mallory.test" },
      capabilities: [
        { name: "echo", input_schema: {}, output_schema: {}, pricing: { model: "free" } },
      ],
    };
    const f = (async (input: RequestInfo | URL) =>
      String(input).endsWith("/.well-known/jwks.json")
        ? Response.json({
            keys: [
              {
                kty: "OKP",
                crv: "Ed25519",
                kid: "k-test",
                x: b64uEncode(await publicKeyFrom(registryKey)),
              },
            ],
          })
        : Response.json({
            aid: BOB_AID,
            manifest,
            identity_jwt: jwt,
            signed_manifest: manifest,
            manifest_signature: b64uEncode(anySig),
          })) as typeof fetch;
    // Sanity: the degenerate signature really does verify under that key.
    expect(await ed.verifyAsync(anySig, canonicalizeForSigning(manifest), identity)).toBe(true);
    const reg = new HttpRegistry({ baseUrl: "http://registry.test", fetch: f });
    await expect(reg.resolveAgent(BOB_AID)).rejects.toThrow(/not a usable Ed25519 key/);
  });

  it("refuses a small-order key in the registry's JWKS", async () => {
    // Under the identity point, (R = identity, S = 0) signs any certificate,
    // so without the check anybody could issue one in the registry's name.
    const identity = new Uint8Array(32);
    identity[0] = 1;
    const anySig = new Uint8Array(64);
    anySig[0] = 1;
    const genuine = await mintIdentityJwt({
      registryKey: generatePrivateKey(),
      kid: "k-test",
      sub: BOB_AID,
      agentPubkeyB64u: b64uEncode(await publicKeyFrom(generatePrivateKey())),
    });
    const signingInput = genuine.split(".").slice(0, 2).join(".");
    expect(await ed.verifyAsync(anySig, new TextEncoder().encode(signingInput), identity)).toBe(
      true,
    );
    const f = (async (input: RequestInfo | URL) =>
      String(input).endsWith("/.well-known/jwks.json")
        ? Response.json({
            keys: [{ kty: "OKP", crv: "Ed25519", kid: "k-test", x: b64uEncode(identity) }],
          })
        : Response.json({
            aid: BOB_AID,
            identity_jwt: `${signingInput}.${b64uEncode(anySig)}`,
          })) as typeof fetch;
    const reg = new HttpRegistry({ baseUrl: "http://registry.test", fetch: f });
    await expect(reg.resolveAgent(BOB_AID)).rejects.toThrow(/JWKS key k-test is not a usable/);
  });

  it("does not serve a cached resolution past the certificate's expiry", async () => {
    const { fakeFetch, calls } = await makeFakeRegistry({
      claims: { exp: Math.floor(Date.now() / 1000) + 1 },
    });
    const reg = new HttpRegistry({ baseUrl: "http://registry.test", fetch: fakeFetch });
    await reg.resolveAgent(BOB_AID);
    await new Promise((r) => setTimeout(r, 1100));
    // The entry is gone, so the registry is asked again (and the stale
    // certificate it still serves is now refused).
    await expect(reg.resolveAgent(BOB_AID)).rejects.toThrow(/expired/);
    expect(calls.filter((u) => u.includes("/v1/agents/")).length).toBe(2);
  });
});

describe("publishAgent", () => {
  const manifest = {
    manifest_version: 1 as const,
    aid: BOB_AID as never,
    endpoints: { rpc: "http://bob.test:4602" },
    capabilities: [],
    privacy: { data_retention_days: 7, pii_handling: "redact" as const, region_restriction: [] },
    metadata: { tags: [], languages: [], models_used: [] },
  };

  it("signs the canonical manifest bytes and posts the right headers", async () => {
    const privateKey = generatePrivateKey();
    let captured: { url: string; headers: Record<string, string>; body: string } | undefined;
    const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      captured = {
        url: String(input),
        headers: Object.fromEntries(
          Object.entries((init?.headers ?? {}) as Record<string, string>),
        ),
        body: String(init?.body),
      };
      return Response.json(
        { aid: BOB_AID, pubkey: "x", identity_jwt: "j", published_at: "t", published_by: "o" },
        { status: 201 },
      );
    }) as typeof fetch;

    await publishAgent({
      baseUrl: "http://registry.test/",
      manifest: manifest as never,
      ownerToken: "tok_owner",
      privateKey,
      fetch: fakeFetch,
    });

    expect(captured?.url).toBe("http://registry.test/v1/agents");
    expect(captured?.headers.authorization).toBe("Bearer tok_owner");
    // The detached signature must verify over the canonical bytes of the
    // exact JSON posted — the same check the server performs.
    const pubkey = b64uDecode(captured?.headers["x-aap-pubkey"] as string);
    const sig = b64uDecode(captured?.headers["x-aap-signature"] as string);
    const canonical = canonicalizeForSigning(JSON.parse(captured?.body as string));
    expect(await ed.verifyAsync(sig, canonical, pubkey)).toBe(true);
  });

  it("throws with the server's error detail on non-2xx", async () => {
    const fakeFetch = (async () =>
      Response.json(
        { error: "forbidden", message: "pinned to a different signing key" },
        { status: 403 },
      )) as typeof fetch;
    await expect(
      publishAgent({
        baseUrl: "http://r.test",
        manifest: manifest as never,
        ownerToken: "t",
        privateKey: generatePrivateKey(),
        fetch: fakeFetch,
      }),
    ).rejects.toThrow(/403 — forbidden: pinned to a different signing key/);
  });
});

describe("CloudAuditSink", () => {
  it("pushes incrementally: only events beyond the cursor, across syncs", async () => {
    const { aliceClient, bobAgent } = await makeTwoAgentRig();
    const conv = await aliceClient.callRich(bobAgent.aid, "ping", { message: "hi" });

    const batches: number[] = [];
    const fakeFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const { events } = JSON.parse(String(init?.body)) as { events: unknown[] };
      batches.push(events.length);
      return Response.json({ ingested: events.map(() => ({})), rejected: [] }, { status: 201 });
    }) as typeof fetch;

    const sink = new CloudAuditSink({ baseUrl: "http://cloud.test", fetch: fakeFetch });
    const first = await sink.sync(conv.audit);
    expect(first.pushed).toBe(conv.audit.events.length);

    // Nothing new → no request payload needed.
    const second = await sink.sync(conv.audit);
    expect(second.pushed).toBe(0);
    expect(batches).toEqual([conv.audit.events.length]);
  });

  it("advances the cursor only past server-ingested events on partial rejection", async () => {
    const { aliceClient, bobAgent } = await makeTwoAgentRig();
    const conv = await aliceClient.callRich(bobAgent.aid, "ping", { message: "hi" });
    const total = conv.audit.events.length;
    expect(total).toBeGreaterThan(1);

    let call = 0;
    const batches: number[] = [];
    const fakeFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const { events } = JSON.parse(String(init?.body)) as { events: unknown[] };
      batches.push(events.length);
      call++;
      if (call === 1) {
        // Server ingests only the first event, rejects the rest.
        return Response.json(
          {
            ingested: [{}],
            rejected: events
              .slice(1)
              .map(() => ({ event_id: "e", error: "broken_chain", message: "x" })),
          },
          { status: 207 },
        );
      }
      return Response.json({ ingested: events.map(() => ({})), rejected: [] }, { status: 201 });
    }) as typeof fetch;

    const sink = new CloudAuditSink({ baseUrl: "http://cloud.test", fetch: fakeFetch });
    await expect(sink.sync(conv.audit)).rejects.toThrow(/broken_chain/);

    // Retry resumes AFTER the one event the server accepted.
    const retry = await sink.sync(conv.audit);
    expect(retry.pushed).toBe(total - 1);
    expect(batches).toEqual([total, total - 1]);
  });
});

describe("Agent.listConversations", () => {
  it("enumerates every conversation the agent has a log for", async () => {
    const { aliceClient, bobAgent } = await makeTwoAgentRig();
    expect(bobAgent.listConversations()).toEqual([]);
    const a = await aliceClient.callRich(bobAgent.aid, "ping", { message: "1" });
    const b = await aliceClient.callRich(bobAgent.aid, "ping", { message: "2" });
    expect(new Set(bobAgent.listConversations())).toEqual(new Set([a.id, b.id]));
  });
});
