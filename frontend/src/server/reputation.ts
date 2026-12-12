import {
  isRating,
  RATING_TAGS,
  verifyRating,
  verifyRatingByWallet,
  type AgentSignature,
  type Rating,
  type RatingTag,
} from "kodesal-off-chain";

import { settlement } from "../shared/money";
import { lockedAt } from "../shared/sessions";

import type { EscrowOnChain } from "./chain";
import type { Db } from "./db";
import { ApiError } from "./errors";
import { walletId } from "./keys";
import { listingsOfSeller, type Listing } from "./listings";
import { UPTIME_SLOT_MS } from "./sellers";
import { getSession, requireSession, SETTLED_BY, type Session } from "./sessions";

// What the marketplace knows about its sellers and buyers, worked out from
// the sessions on record: who was paid for what, what a wallet rented, how a
// seller's machines have done. A wallet is told by its payment key hash
// (keys.ts), so it is the same seller or buyer under any of its addresses.
//
// A session whose buyer is its own machine's seller counts nowhere here: not
// as a session, not as a player, not as a rating. Renting from yourself costs
// only the protocol fee, so it must not buy a record. (A second wallet still
// can; see the README's threat model.)

/** A session as its history tells it, with who was on each side. */
export type SessionRecord = {
  lockTxHash: string;
  listingId: string;
  /** The wallet ids of the buyer and of the listing's seller. */
  buyerKey: string;
  sellerKey: string;
  pricePerMinute: number;
  lockedLovelace: number;
  startedAt: number;
  /** The minutes of the latest receipt. */
  minutes: number;
  /** The transaction that spent the escrow, once one was seen on-chain. */
  settledBy: string | null;
  settledAt: number | null;
  /** That transaction is the claim the seller's agent reported: the seller was paid. */
  claimed: boolean;
  /** The agent took the session on. */
  accepted: boolean;
  /** When the buyer's stream first ran. */
  pairedAt: number | null;
};

const RECORDS = `
  SELECT
    s.lock_tx_hash AS lockTxHash, s.listing_id AS listingId, s.buyer, l.seller,
    s.price_per_minute AS pricePerMinute, s.locked_lovelace AS lockedLovelace, s.started_at AS startedAt,
    (SELECT COALESCE(MAX(minutes), 0) FROM receipts r WHERE r.lock_tx_hash = s.lock_tx_hash) AS minutes,
    spent.detail AS settledBy, spent.at AS settledAt,
    EXISTS (SELECT 1 FROM session_events c
             WHERE c.lock_tx_hash = s.lock_tx_hash AND c.kind = 'claimed' AND c.detail = spent.detail) AS claimed,
    EXISTS (SELECT 1 FROM session_events a
             WHERE a.lock_tx_hash = s.lock_tx_hash AND a.kind = 'accepted') AS accepted,
    (SELECT MIN(at) FROM session_events p
      WHERE p.lock_tx_hash = s.lock_tx_hash AND p.kind = 'paired') AS pairedAt
  FROM sessions s
  JOIN listings l ON l.id = s.listing_id
  LEFT JOIN session_events spent
    ON spent.lock_tx_hash = s.lock_tx_hash AND spent.kind = '${SETTLED_BY}'
   AND spent.at = (SELECT MIN(at) FROM session_events f
                    WHERE f.lock_tx_hash = s.lock_tx_hash AND f.kind = '${SETTLED_BY}')
`;

type Row = Omit<SessionRecord, "buyerKey" | "sellerKey" | "claimed" | "accepted"> & {
  buyer: string;
  seller: string;
  claimed: number;
  accepted: number;
};

const toRecord = ({ buyer, seller, claimed, accepted, ...rest }: Row): SessionRecord => ({
  ...rest,
  buyerKey: walletId(buyer),
  sellerKey: walletId(seller),
  claimed: claimed === 1,
  accepted: accepted === 1,
});

/** Whether the buyer of a session is the seller of the machine it was on. */
export const isSelfRental = (record: { buyerKey: string; sellerKey: string }) => record.buyerKey === record.sellerKey;

/** Every session on record that is not a seller renting their own machine, oldest first. */
export function records(db: Db): SessionRecord[] {
  return (db.prepare(`${RECORDS} ORDER BY s.started_at, s.lock_tx_hash`).all() as Row[])
    .map(toRecord)
    .filter((record) => !isSelfRental(record));
}

/** The record of one session, self-rental or not. */
export function recordOf(db: Db, lockTxHash: string): SessionRecord | undefined {
  const row = db.prepare(`${RECORDS} WHERE s.lock_tx_hash = ?`).get(lockTxHash) as Row | undefined;
  return row && toRecord(row);
}

/** A session the seller was paid for: its escrow was spent by the claim of their agent. */
export type Claim = {
  lockTxHash: string;
  listingId: string;
  claimTx: string;
  minutes: number;
  /** What the seller received, in lovelace: the minutes played less the protocol fee. */
  lovelace: number;
  at: number;
};

const toClaim = (record: SessionRecord, feeBps: number): Claim => ({
  lockTxHash: record.lockTxHash,
  listingId: record.listingId,
  claimTx: record.settledBy!,
  minutes: record.minutes,
  lovelace: settlement(record, feeBps).seller,
  at: record.settledAt ?? record.startedAt,
});

const paid = (record: SessionRecord) => record.claimed && record.settledBy !== null;

// --- Ratings ---------------------------------------------------------------

export type RatingSummary = {
  count: number;
  /** The mean of the stars; null while there is no rating. */
  average: number | null;
  /** How often each tag was given. */
  tags: { tag: RatingTag; count: number }[];
};

export type RatingRequest = Rating & {
  /** The session key's signature (128 hex characters), or the buyer's wallet's (CIP-8). */
  signature: string | AgentSignature;
};

/** The checks that need cryptography, so tests can stand in for the wallet's. */
export type RatingChecks = {
  byWallet(buyer: string, lockTxHash: string, rating: Rating, signature: AgentSignature): Promise<boolean>;
};
const REAL: RatingChecks = { byWallet: verifyRatingByWallet };

/** The rating its buyer gave a session, if they gave one. */
export function ratingOf(db: Db, lockTxHash: string): Rating | undefined {
  const row = db.prepare("SELECT stars, tags FROM ratings WHERE lock_tx_hash = ?").get(lockTxHash) as
    | { stars: number; tags: string }
    | undefined;
  return row && { stars: row.stars, tags: JSON.parse(row.tags) as RatingTag[] };
}

/**
 * Keep a buyer's rating of a session. Taken only for a session that was paid
 * for and has settled on-chain (its escrow spent by its seller's claim), from
 * its buyer (signed with the session key of the escrow, or with the wallet
 * the escrow names as buyer), when that buyer is not the machine's seller,
 * and once.
 */
export async function addRating(
  db: Db,
  lockTxHash: string,
  request: RatingRequest,
  now: number,
  checks = REAL,
): Promise<Rating> {
  const session = requireSession(db, lockTxHash);
  const rating = { stars: request?.stars, tags: request?.tags };
  const signature = request?.signature;
  const bySessionKey = typeof signature === "string";
  const byWallet =
    !bySessionKey && typeof signature?.key === "string" && typeof signature?.signature === "string";
  if (!isRating(rating) || !(bySessionKey || byWallet)) {
    throw new ApiError(400, `A rating is { stars: 1 to 5, tags: any of ${RATING_TAGS.join(", ")}, signature }`);
  }
  const record = recordOf(db, lockTxHash);
  if (record === undefined || !paid(record) || record.minutes < 1) {
    throw new ApiError(409, "A session can be rated once it has settled on-chain with the seller paid");
  }
  if (isSelfRental(record)) throw new ApiError(403, "A seller cannot rate a session on their own machine");
  const signed = bySessionKey
    ? verifyRating(session.sessionVk, lockTxHash, rating, signature)
    : await checks.byWallet(session.buyer, lockTxHash, rating, signature as AgentSignature);
  if (!signed) {
    throw new ApiError(403, "The rating is not signed by this session's key or its buyer's wallet");
  }
  const tags = RATING_TAGS.filter((tag) => rating.tags.includes(tag));
  const kept = db
    .prepare("INSERT INTO ratings VALUES (?, ?, ?, ?, ?) ON CONFLICT (lock_tx_hash) DO NOTHING")
    .run(lockTxHash, rating.stars, JSON.stringify(tags), JSON.stringify(signature), now);
  if (kept.changes === 0) throw new ApiError(409, "This session has already been rated");
  return { stars: rating.stars, tags };
}

function summarise(ratings: Rating[]): RatingSummary {
  const stars = ratings.reduce((sum, rating) => sum + rating.stars, 0);
  return {
    count: ratings.length,
    average: ratings.length === 0 ? null : stars / ratings.length,
    tags: RATING_TAGS.map((tag) => ({ tag, count: ratings.filter((rating) => rating.tags.includes(tag)).length })).filter(
      ({ count }) => count > 0,
    ),
  };
}

/** The ratings of the sessions among `of`: only paid ones carry any. */
function ratingsOf(db: Db, of: SessionRecord[]): Rating[] {
  const all = db.prepare("SELECT lock_tx_hash AS lockTxHash, stars, tags FROM ratings").all() as {
    lockTxHash: string;
    stars: number;
    tags: string;
  }[];
  const wanted = new Set(of.filter(paid).map((record) => record.lockTxHash));
  return all
    .filter((row) => wanted.has(row.lockTxHash))
    .map((row) => ({ stars: row.stars, tags: JSON.parse(row.tags) as RatingTag[] }));
}

// --- Sellers ---------------------------------------------------------------

/** A seller in one line, for a machine's card. Parts that are not known are null or 0. */
export type SellerSummary = {
  id: string;
  rating: number | null;
  ratings: number;
  /** Distinct wallets that paid for a session. */
  players: number;
  /** When the seller's first machine was bound to their wallet. */
  since: number | null;
};

export type Refund = { lockTxHash: string; refundTx: string; at: number };

export type SellerProfile = SellerSummary & {
  /** The payout address of their machines. */
  address: string;
  machines: Listing[];
  /** Sessions they were paid for, newest first. */
  claims: Claim[];
  minutes: number;
  /** Sessions their agent took on whose whole lock went back to the buyer, newest first. */
  refunds: Refund[];
  /** The share of the last seven days their machines were heard from, and since when that is measured. */
  uptime: { share: number; since: number } | null;
  /** From the lock being registered to the stream running, on average; null with no stream yet. */
  lockToStreamMs: number | null;
  summary: RatingSummary;
};

const WEEK_MS = 7 * 24 * 60 * 60_000;
/** Less than an hour on record says nothing about a machine yet. */
const LEAST_SLOTS = 12;

/**
 * The share of the last seven days in which the machines were heard from. A
 * machine is measured from its first heartbeat on record when that is less
 * than seven days ago: nothing is assumed about the time before. Unknown
 * until there is an hour to go by.
 */
export function uptime(db: Db, listingIds: string[], now: number): { share: number; since: number } | null {
  const nowSlot = Math.floor(now / UPTIME_SLOT_MS);
  const weekAgo = nowSlot - WEEK_MS / UPTIME_SLOT_MS + 1;
  let up = 0;
  let possible = 0;
  let since: number | undefined;
  for (const id of listingIds) {
    const { first } = db.prepare("SELECT MIN(slot) AS first FROM uptime WHERE listing_id = ?").get(id) as {
      first: number | null;
    };
    if (first === null) continue;
    const from = Math.max(first, weekAgo);
    const { slots } = db
      .prepare("SELECT COUNT(*) AS slots FROM uptime WHERE listing_id = ? AND slot BETWEEN ? AND ?")
      .get(id, from, nowSlot) as { slots: number };
    up += slots;
    possible += nowSlot - from + 1;
    since = Math.min(since ?? Infinity, from * UPTIME_SLOT_MS);
  }
  return possible < LEAST_SLOTS || since === undefined ? null : { share: up / possible, since };
}

function boundAt(db: Db, listingIds: string[]): number | null {
  if (listingIds.length === 0) return null;
  const marks = listingIds.map(() => "?").join(", ");
  return (
    db.prepare(`SELECT MIN(bound_at) AS since FROM listings WHERE id IN (${marks})`).get(...listingIds) as {
      since: number | null;
    }
  ).since;
}

function summaryFrom(db: Db, id: string, machines: Listing[], own: SessionRecord[]): SellerSummary {
  const { average, count } = summarise(ratingsOf(db, own));
  return {
    id,
    rating: average,
    ratings: count,
    players: new Set(own.filter(paid).map((record) => record.buyerKey)).size,
    since: boundAt(db, machines.map((machine) => machine.id)),
  };
}

/** Every seller with a machine on offer, in one line each, by wallet id. */
export function sellerSummaries(db: Db, listings: Listing[]): Map<string, SellerSummary> {
  const all = records(db);
  const found = new Map<string, SellerSummary>();
  for (const { sellerKey } of listings) {
    if (sellerKey === null || found.has(sellerKey)) continue;
    const machines = listings.filter((listing) => listing.sellerKey === sellerKey);
    found.set(sellerKey, summaryFrom(db, sellerKey, machines, all.filter((record) => record.sellerKey === sellerKey)));
  }
  return found;
}

/** A seller's public record; undefined for a wallet with no machine. */
export function sellerProfile(db: Db, id: string, feeBps: number, now: number): SellerProfile | undefined {
  const machines = listingsOfSeller(db, id, now);
  if (machines.length === 0) return undefined;
  const own = records(db).filter((record) => record.sellerKey === id);
  const claims = own.filter(paid).map((record) => toClaim(record, feeBps)).reverse();
  const refunds = own
    .filter((record) => record.accepted && record.settledBy !== null && !record.claimed)
    .map((record) => ({ lockTxHash: record.lockTxHash, refundTx: record.settledBy!, at: record.settledAt ?? 0 }))
    .reverse();
  const waits = own
    .filter((record) => record.pairedAt !== null && record.pairedAt >= record.startedAt)
    .map((record) => record.pairedAt! - record.startedAt);
  return {
    ...summaryFrom(db, id, machines, own),
    address: machines[0]!.seller ?? "",
    machines,
    claims,
    minutes: claims.reduce((sum, claim) => sum + claim.minutes, 0),
    refunds,
    uptime: uptime(db, machines.map((machine) => machine.id), now),
    lockToStreamMs: waits.length === 0 ? null : waits.reduce((sum, wait) => sum + wait, 0) / waits.length,
    summary: summarise(ratingsOf(db, own)),
  };
}

/** One of a seller's machines with what it has earned. */
export type OwnMachine = {
  listing: Listing;
  /** The sessions it was paid for, newest first. */
  claims: Claim[];
  /** What those paid the seller in all, in lovelace. */
  earned: number;
};

/** The machines a wallet is the seller of, for their own eyes; `seller` is any address of the wallet. */
export function machinesOf(db: Db, seller: string, feeBps: number, now: number): OwnMachine[] {
  const id = walletId(seller);
  const own = records(db).filter((record) => record.sellerKey === id && paid(record));
  return listingsOfSeller(db, id, now).map((listing) => {
    const claims = own
      .filter((record) => record.listingId === listing.id)
      .map((record) => toClaim(record, feeBps))
      .reverse();
    return { listing, claims, earned: claims.reduce((sum, claim) => sum + claim.lovelace, 0) };
  });
}

// --- Buyers ----------------------------------------------------------------

/** A lock of a wallet's: the session the backend knows for it, and the escrow while it is unspent. */
export type WalletSession = {
  lockTxHash: string;
  listingId: string;
  /** The machine's name; null for one no longer listed. */
  title: string | null;
  /** Null for a lock that was never registered here. */
  session: Session | null;
  /**
   * What the contract holds for it right now. Null once it is spent, and
   * also when the chain could not be asked (see `chainSeen` of the answer).
   */
  escrow: { lovelace: number; pricePerMinute: number; maxMinutes: number; deadline: number } | null;
};

/**
 * Everything a wallet rented: the sessions on record whose escrow names it as
 * buyer, and the escrows on-chain that do (given as `escrows`; undefined when
 * the chain could not be read), each lock once. Newest first.
 */
export function sessionsOfWallet(
  db: Db,
  buyer: string,
  escrows: (EscrowOnChain & { lockTxHash: string })[] | undefined,
): WalletSession[] {
  const id = walletId(buyer);
  const titles = new Map(
    (db.prepare("SELECT id, name, gpu, city FROM listings").all() as { id: string; name: string; gpu: string; city: string }[]).map(
      (row) => [row.id, `${row.name.trim() || row.gpu} · ${row.city}`],
    ),
  );
  const unspent = new Map((escrows ?? []).map((escrow) => [escrow.lockTxHash, escrow]));
  const held = (lockTxHash: string): WalletSession["escrow"] => {
    const escrow = unspent.get(lockTxHash);
    return escrow === undefined
      ? null
      : {
          lovelace: Number(escrow.lovelace),
          pricePerMinute: Number(escrow.datum.pricePerMinute),
          maxMinutes: escrow.datum.maxMinutes,
          deadline: escrow.datum.deadline,
        };
  };
  const found = new Map<string, WalletSession>();
  const mine = db.prepare("SELECT lock_tx_hash AS lockTxHash, buyer FROM sessions").all() as {
    lockTxHash: string;
    buyer: string;
  }[];
  for (const { lockTxHash, buyer: of } of mine) {
    if (walletId(of) !== id) continue;
    const session = getSession(db, lockTxHash)!;
    found.set(lockTxHash, {
      lockTxHash,
      listingId: session.listingId,
      title: titles.get(session.listingId) ?? null,
      session,
      escrow: held(lockTxHash),
    });
  }
  for (const escrow of escrows ?? []) {
    if (found.has(escrow.lockTxHash) || walletId(escrow.datum.buyer) !== id) continue;
    found.set(escrow.lockTxHash, {
      lockTxHash: escrow.lockTxHash,
      listingId: escrow.datum.listingId,
      title: titles.get(escrow.datum.listingId) ?? null,
      session: null,
      escrow: held(escrow.lockTxHash),
    });
  }
  return [...found.values()].sort((a, b) => lockedAt(b) - lockedAt(a));
}
