/**
 * Whether the dashboard shows the settlement extension's pages
 * (disputes, earnings, Stripe onboarding).
 *
 * Settlement is not part of the AAP core, and the registry mounts its
 * routes only when its own `SETTLEMENT_ENABLED` is "true". Set the same
 * variable here to match; otherwise those pages are hidden and answer 404.
 * Read on the server at request time.
 */
export function settlementEnabled(): boolean {
  return process.env.SETTLEMENT_ENABLED === "true";
}
