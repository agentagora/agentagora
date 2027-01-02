/**
 * AP2 mandate carriage: the request member, the digests both sides record,
 * and the two extensions that do it.
 *
 * The initiator puts the mandates in `params.mandates` and records their
 * digests in `aap.conversation.opened`. The responder validates them and
 * records the same digests in `aap.invocation.started`. Both hash the
 * object as sent, never a schema-parsed copy, so the digests match. See
 * `docs/AAP-ext-settlement.md` §5.
 */

import { type CallExtension, ErrorCodes, type InvokeExtension, hashJson } from "@agentagora/sdk";
import { type MandatesBlock, MandatesBlockSchema } from "./ap2-schemas.js";
import { Ap2, MANDATES_PARAM } from "./constants.js";

/**
 * SHA-256 over the RFC 8785 form of a mandate, as `sha256:<hex>`, with the
 * SDK's `hashJson`: plain JCS without the AAP rule against non-integer
 * numbers, because a mandate is a third-party payload whose untyped fields
 * may hold any JSON number. Not salted: both parties hold the mandate, and
 * the digest names a payment authorization, not a secret.
 */
export function hashMandate(mandate: unknown): string {
  return hashJson(mandate);
}

/**
 * Digests of whichever mandates are present, keyed for an event's `data`:
 * `intent_mandate_hash`, `cart_mandate_hash`, `payment_mandate_hash`.
 */
export function mandateHashes(mandates: MandatesBlock | undefined): Record<string, string> {
  if (!mandates) return {};
  const out: Record<string, string> = {};
  const intent = mandates[Ap2.MandateKeys.Intent];
  const cart = mandates[Ap2.MandateKeys.Cart];
  const payment = mandates[Ap2.MandateKeys.Payment];
  if (intent) out.intent_mandate_hash = hashMandate(intent);
  if (cart) out.cart_mandate_hash = hashMandate(cart);
  if (payment) out.payment_mandate_hash = hashMandate(payment);
  return out;
}

/**
 * Initiator side: carry `mandates` in the request and record their digests
 * in `aap.conversation.opened`.
 */
export function carryMandates(mandates: MandatesBlock): CallExtension {
  const hashes = mandateHashes(mandates);
  return {
    prepare: () => ({ params: { [MANDATES_PARAM]: mandates }, opened: hashes }),
  };
}

/**
 * Responder side: validate `params.mandates` when present and record the
 * digests in `aap.invocation.started`. Malformed mandates are refused with
 * -32004. A request without mandates passes unchanged.
 *
 * This checks the shape only. Each mandate's own proof (typically ES256)
 * is not verified here; verify it before acting on a mandate.
 */
export function acceptMandates(): InvokeExtension {
  return {
    inspect(params) {
      const mandates = params[MANDATES_PARAM];
      if (mandates === undefined) return {};
      const parsed = MandatesBlockSchema.safeParse(mandates);
      if (!parsed.success) {
        return {
          refuse: {
            code: ErrorCodes.InputInvalid,
            message: "mandates failed schema validation",
            data: { issues: parsed.error.issues },
          },
        };
      }
      try {
        // The object as received: parsing re-shapes the copy.
        return { started: mandateHashes(mandates as MandatesBlock) };
      } catch (e) {
        return {
          refuse: {
            code: ErrorCodes.InputInvalid,
            message: `mandates could not be canonicalized: ${e instanceof Error ? e.message : String(e)}`,
          },
        };
      }
    },
  };
}
