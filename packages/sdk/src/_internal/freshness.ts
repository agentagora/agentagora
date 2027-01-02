/**
 * The freshness window of v0.3 draft §6.1 and §7.5: a request, or a receipt,
 * is dated no more than 5 minutes in the past and 30 seconds in the future.
 */
export const TIMESTAMP_PAST_TOLERANCE_MS = 5 * 60_000;
export const TIMESTAMP_FUTURE_TOLERANCE_MS = 30_000;

/** Whether `timestamp` parses and lies within the window around `nowMs`. */
export function isFresh(timestamp: string, nowMs: number): boolean {
  const ms = Date.parse(timestamp);
  return (
    !Number.isNaN(ms) &&
    ms >= nowMs - TIMESTAMP_PAST_TOLERANCE_MS &&
    ms <= nowMs + TIMESTAMP_FUTURE_TOLERANCE_MS
  );
}
