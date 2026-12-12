/**
 * The least an agent should hold to settle a session: a claim spends a 5 ADA
 * collateral output of its own, next to the ADA that pays its fee and tops up
 * any payout under the minimum an output must hold (about 2 ADA at most).
 */
export const AGENT_MIN_LOVELACE = 7_000_000;

/** What the seller is offered to send their agent at once: enough for a claim and many fees after it. */
export const AGENT_SUGGESTED_ADA = 10;

/**
 * What closing a session pays, in lovelace, by the contract's own rule: the
 * minutes played at the listed price, of which the platform keeps `feeBps`
 * basis points (rounded down) and the seller the rest; everything not played
 * goes back to the buyer.
 */
export function settlement(
  session: { lockedLovelace: number; pricePerMinute: number; minutes: number },
  feeBps: number,
): { played: number; seller: number; fee: number; back: number } {
  const played = Math.min(session.minutes * session.pricePerMinute, session.lockedLovelace);
  const fee = Math.floor((played * feeBps) / 10_000);
  return { played, seller: played - fee, fee, back: session.lockedLovelace - played };
}

/**
 * A playing time shorter than the one chosen, for the rent card's "play this
 * long, get that much back" line. Undefined when nothing shorter exists.
 */
export function exampleMinutes(chosen: number): number | undefined {
  if (chosen < 2) return undefined;
  if (chosen > 20) return 20;
  if (chosen > 10) return 10;
  return Math.floor(chosen / 2);
}

/** "12 min ago" for a moment in the past; "never" for none. */
export function ago(at: number | null, now: number): string {
  if (at === null) return "never";
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)} h ago`;
  const days = Math.floor(minutes / 1440);
  return `${days} ${days === 1 ? "day" : "days"} ago`;
}

/** The lowest price per minute among machines, in lovelace; nothing for none. */
export function cheapestPerMinute(listings: readonly { pricePerMinute: number }[]): number | undefined {
  if (listings.length === 0) return undefined;
  return Math.min(...listings.map((listing) => listing.pricePerMinute));
}
