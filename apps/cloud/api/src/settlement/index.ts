/**
 * The registry's settlement module.
 *
 * Settlement is an AAP extension, not part of the core registry
 * (docs/AAP-ext-settlement.md). This module holds everything the
 * reference registry does for it:
 *
 *   POST /v1/disputes               file a dispute case  [Bearer]
 *   GET  /v1/disputes?filer=…       list disputes filed by the AID [Bearer]
 *   GET  /v1/disputes?respondent=…  list disputes against the AID [Bearer]
 *   GET  /v1/disputes/:id           read a case file (public-by-ID)
 *   POST /v1/connect/onboarding     Stripe Express onboarding link [Bearer]
 *   GET  /v1/connect/account        owner's Connect account status [Bearer]
 *   GET  /v1/connect/accounts/:aid  payee's Connect account for an AID
 *   POST /v1/stripe/webhook         Stripe → registry event ingestion (HMAC)
 *
 * Stripe webhook event coverage:
 *   - account.updated   refresh stripe_accounts cached flags
 *   - charge.refunded   record into `refunds` + auto-resolve any open
 *                       dispute against the same conversation
 *
 * `createApi` mounts it only when given `settlement` options; the Worker
 * does so when `SETTLEMENT_ENABLED` is "true". Unmounted, these paths
 * answer 404 like any unknown path. Mounted without a Stripe key or
 * webhook secret, the Connect and webhook routes answer 503.
 */

import type { Context, Hono } from "hono";
import type { OwnerAuthenticator } from "../auth.js";
import type { RateLimiter } from "../rate-limit.js";
import type { Storage } from "../storage.js";
import { createConnectRouter } from "./routes/connect.js";
import { createDisputesRouter } from "./routes/disputes.js";
import { createStripeWebhookRouter } from "./routes/stripe-webhook.js";
import { InMemorySettlementStorage, type SettlementStorage } from "./storage.js";
import type { WebhookVerifier } from "./stripe-webhook.js";
import type { StripeApiClient } from "./stripe.js";

export interface SettlementOptions {
  /** Dispute, refund and Connect-account records. Defaults to in-memory. */
  storage?: SettlementStorage;
  /**
   * Stripe API client. When absent, the /v1/connect/* routes return
   * 503 not_configured. Production wires HttpStripeApiClient with
   * STRIPE_SECRET_KEY; tests pass an in-memory mock.
   */
  stripe?: StripeApiClient;
  /**
   * Stripe webhook verifier. When absent, /v1/stripe/webhook returns
   * 503 not_configured. Tests pass a fixed-secret verifier.
   */
  webhookVerifier?: WebhookVerifier;
}

export interface MountSettlementDeps {
  /** Core registry storage, for agent and conversation lookups. */
  storage: Storage;
  ownerAuth: OwnerAuthenticator;
  rateLimiter?: RateLimiter;
}

/** Pull the bearer token out of an Authorization header value. */
function extractBearer(header: string | undefined): string | undefined {
  if (!header) return undefined;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match?.[1]?.trim();
}

/** Mount the settlement routes on `app`. */
export function mountSettlement(
  app: Hono,
  deps: MountSettlementDeps,
  options: SettlementOptions,
): void {
  const { storage, ownerAuth, rateLimiter } = deps;
  const settlement = options.storage ?? new InMemorySettlementStorage();

  app.route("/v1/disputes", createDisputesRouter({ storage, settlement, ownerAuth, rateLimiter }));

  if (options.stripe) {
    app.route(
      "/v1/connect",
      createConnectRouter({ storage, settlement, ownerAuth, stripe: options.stripe }),
    );
  } else {
    // security-review-2026-05-07 §L4: check auth FIRST, then signal
    // service-unavailable. Stripe-unconfigured dev candidates would
    // otherwise leak that the route exists to anonymous probes.
    // GET /v1/connect/accounts/:aid is the only intentionally public
    // route under /connect/* (resolver-style lookup); keep that on
    // the 503 short-circuit path.
    const authedNotConfigured = async (c: Context) => {
      const bearer = extractBearer(c.req.header("authorization"));
      if (!bearer) {
        return c.json({ error: "unauthorized", message: "missing bearer token" }, 401);
      }
      const ownerId = await ownerAuth.resolve(bearer);
      if (!ownerId) {
        return c.json({ error: "unauthorized", message: "invalid bearer token" }, 401);
      }
      return c.json({ error: "not_configured", message: "STRIPE_SECRET_KEY is not set" }, 503);
    };
    app.all("/v1/connect/onboarding", authedNotConfigured);
    app.all("/v1/connect/account", authedNotConfigured);
    app.all("/v1/connect/*", (c) =>
      c.json({ error: "not_configured", message: "STRIPE_SECRET_KEY is not set" }, 503),
    );
  }

  if (options.webhookVerifier) {
    app.route(
      "/v1/stripe/webhook",
      createStripeWebhookRouter({ storage: settlement, verifier: options.webhookVerifier }),
    );
  } else {
    app.all("/v1/stripe/webhook", (c) =>
      c.json({ error: "not_configured", message: "STRIPE_WEBHOOK_SECRET is not set" }, 503),
    );
  }
}

export { D1SettlementStorage } from "./d1-storage.js";
export {
  type DisputeReason,
  type DisputeRecord,
  InMemorySettlementStorage,
  type RefundRecord,
  type SettlementStorage,
  type StripeAccountRecord,
} from "./storage.js";
export { HmacWebhookVerifier, type StripeEvent, type WebhookVerifier } from "./stripe-webhook.js";
export { HttpStripeApiClient, type StripeApiClient } from "./stripe.js";
