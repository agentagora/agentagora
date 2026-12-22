import { ManifestSchema } from "@agentagora/protocol";
import { describe, expect, it } from "vitest";
import {
  PricingSchema,
  SettlementTermsSchema,
  checkManifestTerms,
  settlementTerms,
} from "../src/terms.js";

describe("PricingSchema", () => {
  it("paid pricing requires amount and currency", () => {
    expect(PricingSchema.safeParse({ model: "per_call" }).success).toBe(false);
  });

  it("free pricing rejects amount", () => {
    expect(
      PricingSchema.safeParse({ model: "free", amount: "1.00", currency: "USD" }).success,
    ).toBe(false);
  });

  it("free pricing without amount/currency is OK", () => {
    expect(PricingSchema.safeParse({ model: "free" }).success).toBe(true);
  });

  it("rejects malformed decimal amounts", () => {
    expect(
      PricingSchema.safeParse({ model: "per_call", amount: "0.5.0", currency: "USD" }).success,
    ).toBe(false);
  });
});

describe("SettlementTermsSchema", () => {
  const paid = { model: "per_call", amount: "0.50", currency: "USD" };

  it("accepts paid terms with a channel", () => {
    expect(
      SettlementTermsSchema.safeParse({ pricing: paid, accepts: ["stripe-fiat"] }).success,
    ).toBe(true);
  });

  it("rejects a price with no channel", () => {
    expect(SettlementTermsSchema.safeParse({ pricing: paid, accepts: [] }).success).toBe(false);
    expect(SettlementTermsSchema.safeParse({ pricing: paid }).success).toBe(false);
  });

  it("free terms need no channel", () => {
    expect(SettlementTermsSchema.safeParse({ pricing: { model: "free" } }).success).toBe(true);
  });

  it("no terms at all is valid and reads as no pricing, no channels", () => {
    expect(settlementTerms({})).toEqual({ accepts: [] });
  });

  it("rejects a non-string channel id", () => {
    expect(SettlementTermsSchema.safeParse({ accepts: [1] }).success).toBe(false);
  });
});

describe("settlementTerms", () => {
  it("reads the terms off a parsed core capability and ignores other members", () => {
    const manifest = ManifestSchema.parse({
      manifest_version: 1,
      aid: "aid:agentagora:acme/code-review",
      endpoints: { rpc: "https://example.com/aap/v1/rpc" },
      capabilities: [
        {
          name: "review",
          input_schema: { type: "object" },
          output_schema: { type: "object" },
          pricing: { model: "per_call", amount: "0.50", currency: "USD" },
          accepts: ["stripe-fiat"],
        },
      ],
    });
    const cap = manifest.capabilities[0];
    if (!cap) throw new Error("no capability");
    expect(settlementTerms(cap)).toEqual({
      pricing: { model: "per_call", amount: "0.50", currency: "USD" },
      accepts: ["stripe-fiat"],
    });
  });

  it("throws on malformed terms", () => {
    expect(() => settlementTerms({ pricing: { model: "per_call" }, accepts: ["x"] })).toThrow();
  });
});

describe("checkManifestTerms", () => {
  it("reports each bad capability by index", () => {
    const issues = checkManifestTerms({
      capabilities: [
        { pricing: { model: "free" } },
        { pricing: { model: "per_call", amount: "1", currency: "USD" }, accepts: [] },
      ],
    });
    expect(issues).toHaveLength(1);
    expect(issues[0]?.path).toEqual(["capabilities", 1, "accepts"]);
  });

  it("returns no issues for well-formed terms", () => {
    expect(checkManifestTerms({ capabilities: [{}, { pricing: { model: "free" } }] })).toEqual([]);
  });
});
