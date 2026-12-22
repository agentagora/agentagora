/**
 * The settlement module is mounted only when `createApi` gets
 * `settlement` options. Without them the registry is core-only and the
 * module's paths answer 404 like any unknown path.
 */

import { describe, expect, it } from "vitest";
import { StaticOwnerAuth } from "../src/auth.js";
import { buildApp, createApi } from "../src/index.js";

const ownerAuth = new StaticOwnerAuth({ "tok-alice": "alice" });
const auth = { authorization: "Bearer tok-alice" };

const PATHS: [string, string][] = [
  ["POST", "/v1/disputes"],
  ["GET", "/v1/disputes?filer=aid:agentagora:alice/x"],
  ["GET", "/v1/disputes/disp_1"],
  ["POST", "/v1/connect/onboarding"],
  ["GET", "/v1/connect/account"],
  ["GET", "/v1/connect/accounts/aid:agentagora:alice/x"],
  ["POST", "/v1/stripe/webhook"],
];

describe("settlement module mounting", () => {
  it("answers 404 on every settlement path when not mounted", async () => {
    const app = createApi({ ownerAuth });
    for (const [method, path] of PATHS) {
      const res = await app.request(path, {
        method,
        headers: { ...auth, "content-type": "application/json" },
        ...(method === "POST" ? { body: "{}" } : {}),
      });
      expect(res.status, `${method} ${path}`).toBe(404);
      const body = (await res.json()) as { error: string; path?: string };
      expect(body.error).toBe("not_found");
      expect(body.path).toBeDefined();
    }
  });

  it("answers 404, not 413, to an oversized body when not mounted", async () => {
    const app = createApi({ ownerAuth });
    const res = await app.request("/v1/disputes", {
      method: "POST",
      headers: { ...auth, "content-type": "application/json" },
      body: JSON.stringify({ pad: "x".repeat(32 * 1024) }),
    });
    expect(res.status).toBe(404);
  });

  it("serves the settlement paths when mounted", async () => {
    const app = createApi({ ownerAuth, settlement: {} });
    for (const [method, path] of PATHS) {
      const res = await app.request(path, {
        method,
        headers: { ...auth, "content-type": "application/json" },
        ...(method === "POST" ? { body: "{}" } : {}),
      });
      // A route's own answer, not the app's catch-all (which echoes `path`).
      const body = (await res.json()) as { path?: string };
      expect(body.path, `${method} ${path}`).toBeUndefined();
    }
  });

  it('the Worker mounts it only when SETTLEMENT_ENABLED is "true"', async () => {
    const off = await buildApp({});
    expect((await off.request("/v1/stripe/webhook", { method: "POST", body: "{}" })).status).toBe(
      404,
    );
    const on = await buildApp({ SETTLEMENT_ENABLED: "true" });
    expect((await on.request("/v1/stripe/webhook", { method: "POST", body: "{}" })).status).toBe(
      503,
    );
  });
});
