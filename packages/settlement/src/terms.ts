/**
 * Payment terms a capability states in its manifest: `pricing` and
 * `accepts` (AAP-ext-settlement §5). The core manifest schema keeps
 * these members as signed and does not check them; this module does.
 *
 * Importable on its own as `@agentagora/settlement/terms`, which loads
 * no settlement channel, so a registry or a UI can check terms without
 * bundling a payment SDK.
 */

import { z } from "zod";

/** Decimal amounts are strings (e.g. "0.50") so no runtime rounds them. */
const DecimalString = z
  .string()
  .regex(/^\d+(\.\d+)?$/, 'amount must match /^\\d+(\\.\\d+)?$/, e.g. "0.50"');

export const PricingModelSchema = z.enum(["free", "per_call", "per_token", "negotiated"]);

export type PricingModel = z.infer<typeof PricingModelSchema>;

export const PricingSchema = z
  .object({
    model: PricingModelSchema,
    amount: DecimalString.optional(),
    currency: z.string().min(1).optional(),
  })
  .superRefine((p, ctx) => {
    if (p.model === "free") {
      if (p.amount !== undefined || p.currency !== undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "free pricing must omit amount and currency",
        });
      }
    } else if (p.amount === undefined || p.currency === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `${p.model} pricing requires amount and currency`,
      });
    }
  });

export type Pricing = z.infer<typeof PricingSchema>;

/**
 * The settlement members of one capability. Both are optional: a
 * capability with neither states no payment terms.
 */
export const SettlementTermsSchema = z
  .object({
    pricing: PricingSchema.optional(),
    accepts: z.array(z.string().min(1)).default([]),
  })
  .superRefine((t, ctx) => {
    // A price with no way to pay it is incoherent.
    if (t.pricing && t.pricing.model !== "free" && t.accepts.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["accepts"],
        message: "a paid capability must accept at least one settlement channel",
      });
    }
  });

export type SettlementTerms = z.infer<typeof SettlementTermsSchema>;

/**
 * Read and check the settlement terms of a capability (or any object
 * carrying `pricing` / `accepts`). Other members are ignored. Throws a
 * `ZodError` when the terms are malformed.
 */
export function settlementTerms(capability: Readonly<Record<string, unknown>>): SettlementTerms {
  return SettlementTermsSchema.parse({
    pricing: capability.pricing,
    accepts: capability.accepts,
  });
}

/**
 * Check the settlement terms of every capability in a manifest. Returns
 * the issues found, each with the capability's index in its path, or an
 * empty list when all terms are well formed.
 */
export function checkManifestTerms(manifest: {
  readonly capabilities: readonly Readonly<Record<string, unknown>>[];
}): z.ZodIssue[] {
  const issues: z.ZodIssue[] = [];
  manifest.capabilities.forEach((cap, i) => {
    const r = SettlementTermsSchema.safeParse({ pricing: cap.pricing, accepts: cap.accepts });
    if (!r.success) {
      for (const issue of r.error.issues) {
        issues.push({ ...issue, path: ["capabilities", i, ...issue.path] });
      }
    }
  });
  return issues;
}
