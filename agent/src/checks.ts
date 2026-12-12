import { sameWallet, type EscrowDatum } from "kodesal-off-chain";

// The checks an agent makes before it serves a session. No validator runs
// when an escrow is locked, so nothing on-chain says its datum is sane: a
// buyer can write anything into it. The agent serves only escrows it will be
// able to claim in full, on the terms of its own listing.

/** An unspent output at the escrow address whose datum decodes. */
export type Escrow = {
  lockTxHash: string;
  outputIndex: number;
  lovelace: bigint;
  /** False when the output also carries native tokens. */
  onlyAda: boolean;
  datum: EscrowDatum;
};

/** The terms of a listing, as the backend publishes them. */
export type ListingTerms = {
  id: string;
  /** Null while no seller has signed for the listing. */
  seller: string | null;
  claimKey: string;
  /** Lovelace. */
  pricePerMinute: number;
  maxMinutes: number;
  /** The seller has paused the machine: it takes no new rental. */
  paused?: boolean;
};

/** Time the agent wants between the last minute of a session and the deadline. */
export const CLAIM_MARGIN_MS = 10 * 60_000;
/** Funds may stay locked this long after the session at most. */
export const MAX_GRACE_MS = 24 * 60 * 60_000;

const SESSION_KEY = /^[0-9a-f]{64}$/i;

/**
 * Why this escrow will not be served, or undefined when it passes.
 *
 * `at` is when the session starts: now for a new lock, the recorded start for
 * a session already running (so a restarted agent judges it the same way).
 * That the output is at the script address and in a block is settled by where
 * it was read from: the unspent outputs of the escrow address.
 */
export function checkEscrow(
  escrow: Escrow,
  listing: ListingTerms | undefined,
  own: { claimKey: string; seller: string; at: number },
): string | undefined {
  const { datum, lovelace } = escrow;
  if (own.seller === "") return "this agent has no seller yet";
  if (datum.claimKey !== own.claimKey) return "its claim key is not this agent's key";
  if (listing === undefined || listing.id !== datum.listingId) {
    return `it names a listing the marketplace does not know ("${datum.listingId}")`;
  }
  if (listing.claimKey !== own.claimKey || listing.seller !== own.seller) {
    return `listing "${listing.id}" does not belong to this agent's seller`;
  }
  if (datum.seller !== own.seller) return "it does not pay this seller's address";
  // A seller renting their own machine pays only the protocol fee for a
  // session on their record, so it is not served. Told by the payment key:
  // another address of the same wallet is the same buyer.
  if (sameWallet(datum.buyer, own.seller)) {
    return "its buyer is this machine's own seller (self-rental); the lock can be refunded after its deadline";
  }
  if (listing.paused === true) return "the seller has paused this machine";
  if (datum.pricePerMinute !== BigInt(listing.pricePerMinute)) {
    return "its price per minute is not the listing's price";
  }
  if (!Number.isInteger(datum.maxMinutes) || datum.maxMinutes < 1 || datum.maxMinutes > listing.maxMinutes) {
    return `it must rent between 1 and ${listing.maxMinutes} minutes`;
  }
  if (!escrow.onlyAda) return "it must hold only ADA, and it carries native tokens";
  if (lovelace < datum.pricePerMinute * BigInt(datum.maxMinutes)) {
    return "it locks less than its full duration costs";
  }
  if (!SESSION_KEY.test(datum.sessionVk)) return "its session key is not 32 bytes";
  const sessionOver = own.at + datum.maxMinutes * 60_000;
  if (datum.deadline < sessionOver + CLAIM_MARGIN_MS) {
    return "its deadline leaves no time to claim after the session";
  }
  if (datum.deadline > sessionOver + MAX_GRACE_MS) {
    return "its deadline is more than a day after the session";
  }
  return undefined;
}
