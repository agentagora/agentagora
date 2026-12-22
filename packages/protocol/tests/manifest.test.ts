import { describe, expect, it } from "vitest";
import { CapabilitySchema, ManifestSchema, getCapability } from "../src/manifest.js";

const baseCap = {
  name: "review_pull_request",
  input_schema: { type: "object" },
  output_schema: { type: "object" },
};

describe("CapabilitySchema", () => {
  it("accepts a basic capability", () => {
    expect(CapabilitySchema.safeParse(baseCap).success).toBe(true);
  });

  it("keeps members it does not define, such as extension terms", () => {
    const terms = {
      pricing: { model: "per_call", amount: "0.50", currency: "USD" },
      accepts: ["stripe-fiat"],
    };
    const r = CapabilitySchema.safeParse({ ...baseCap, ...terms });
    expect(r.success).toBe(true);
    if (r.success) {
      expect(r.data.pricing).toEqual(terms.pricing);
      expect(r.data.accepts).toEqual(terms.accepts);
    }
  });

  it("does not validate extension members", () => {
    // Settlement terms are checked by @agentagora/settlement, not here.
    const r = CapabilitySchema.safeParse({
      ...baseCap,
      pricing: { model: "per_call" },
      accepts: [],
    });
    expect(r.success).toBe(true);
  });

  it("rejects capability name with invalid identifier characters", () => {
    expect(CapabilitySchema.safeParse({ ...baseCap, name: "review-pr" }).success).toBe(false);
  });
});

describe("ManifestSchema", () => {
  const baseManifest = {
    manifest_version: 1 as const,
    aid: "aid:agentagora:acme/code-review",
    endpoints: { rpc: "https://example.com/aap/v1/rpc" },
    capabilities: [baseCap],
  };

  it("accepts a minimal valid manifest", () => {
    expect(ManifestSchema.safeParse(baseManifest).success).toBe(true);
  });

  it("requires at least one capability", () => {
    const r = ManifestSchema.safeParse({ ...baseManifest, capabilities: [] });
    expect(r.success).toBe(false);
  });

  it("rejects an invalid AID at the top level", () => {
    expect(ManifestSchema.safeParse({ ...baseManifest, aid: "not-an-aid" }).success).toBe(false);
  });

  it("getCapability finds and throws appropriately", () => {
    const m = ManifestSchema.parse(baseManifest);
    expect(getCapability(m, "review_pull_request").name).toBe("review_pull_request");
    expect(() => getCapability(m, "missing")).toThrow(/capability not found/);
  });
});
