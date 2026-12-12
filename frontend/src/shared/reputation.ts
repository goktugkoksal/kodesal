import type { RatingTag } from "kodesal-off-chain";

// How a seller's record reads on the pages.

/** What a rating's tags are called, in the order of the library's RATING_TAGS. */
export const TAG_LABELS: Record<RatingTag, string> = {
  smooth: "Smooth",
  "low-lag": "Low lag",
  laggy: "Laggy",
  "didnt-start": "Didn't start",
  "great-games": "Great games",
};

/** "4.8" for a mean of stars. */
export const stars = (average: number) => average.toFixed(1);

/** "Dec 2026" for a moment, by the UTC calendar so that every visitor reads the same. */
export const monthOf = (at: number) =>
  new Date(at).toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });

/**
 * A seller in one line on a machine's card: "★ 4.8 (23) · 31 players ·
 * seller since Dec 2026". A part that is zero or not known is left out; with
 * no rating yet the line starts "New seller".
 */
export function sellerLine(seller: {
  rating: number | null;
  ratings: number;
  players: number;
  since: number | null;
}): string {
  const parts: string[] = [];
  parts.push(seller.rating !== null && seller.ratings > 0 ? `★ ${stars(seller.rating)} (${seller.ratings})` : "New seller");
  if (seller.players > 0) parts.push(`${seller.players} ${seller.players === 1 ? "player" : "players"}`);
  if (seller.since !== null && seller.since > 0) parts.push(`seller since ${monthOf(seller.since)}`);
  return parts.join(" · ");
}

/** "★ 4.8 · 23 ratings from paid sessions", or what stands in its place before the first rating. */
export function ratingLine(seller: { rating: number | null; ratings: number }): string {
  if (seller.rating === null || seller.ratings === 0) return "New seller · no ratings yet";
  return `★ ${stars(seller.rating)} · ${seller.ratings} ${seller.ratings === 1 ? "rating" : "ratings"} from paid sessions`;
}

/** "42 s" or "1 min 20 s" for a wait. */
export function waitText(ms: number): string {
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds} s`;
  const rest = seconds % 60;
  return rest === 0 ? `${Math.floor(seconds / 60)} min` : `${Math.floor(seconds / 60)} min ${rest} s`;
}
