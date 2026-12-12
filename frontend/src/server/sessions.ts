import { verifyEnd, verifyReceipt } from "kodesal-off-chain";

import type { ChainReader } from "./chain";
import type { Db } from "./db";
import { ApiError } from "./errors";
import { getListing } from "./listings";

/**
 * active   the buyer is playing and sending receipts
 * ended    no more receipts are taken; the escrow waits to be claimed
 * settled  a transaction has spent the escrow: a claim, or a refund after
 *          its deadline
 */
export type SessionStatus = "active" | "ended" | "settled";

export type Session = {
  lockTxHash: string;
  outputIndex: number;
  listingId: string;
  buyer: string;
  /** The session public key of the escrow datum; receipts must verify against it. */
  sessionVk: string;
  pricePerMinute: number;
  maxMinutes: number;
  lockedLovelace: number;
  deadline: number;
  status: SessionStatus;
  /** When the session was registered. */
  startedAt: number;
  /**
   * When the seller's agent first paired the buyer's device: the moment
   * billing counts from. Null until then, and no minute is due.
   */
  pairedAt: number | null;
  endedAt: number | null;
  /** The transaction that spent the escrow; null until one is seen on-chain. */
  settledBy: string | null;
  /** The minutes of the latest receipt; 0 before the first. */
  minutes: number;
};

export type SignedReceipt = { minutes: number; signature: string };

const TX_HASH = /^[0-9a-f]{64}$/;
const SIGNATURE = /^[0-9a-f]{128}$/;

const SELECT_SESSION = `
  SELECT
    lock_tx_hash AS lockTxHash, output_index AS outputIndex, listing_id AS listingId,
    buyer, session_vk AS sessionVk, price_per_minute AS pricePerMinute,
    max_minutes AS maxMinutes, locked_lovelace AS lockedLovelace, deadline, status,
    started_at AS startedAt, ended_at AS endedAt,
    (SELECT MIN(at) FROM session_events
      WHERE session_events.lock_tx_hash = sessions.lock_tx_hash AND kind = 'paired') AS pairedAt,
    (SELECT detail FROM session_events
      WHERE session_events.lock_tx_hash = sessions.lock_tx_hash AND kind = 'settled-by'
      ORDER BY at LIMIT 1) AS settledBy,
    (SELECT COALESCE(MAX(minutes), 0) FROM receipts
      WHERE receipts.lock_tx_hash = sessions.lock_tx_hash) AS minutes
  FROM sessions WHERE lock_tx_hash = ?
`;

export function getSession(db: Db, lockTxHash: string): Session | undefined {
  return db.prepare(SELECT_SESSION).get(lockTxHash) as Session | undefined;
}

export function requireSession(db: Db, lockTxHash: string): Session {
  const session = getSession(db, lockTxHash);
  if (session === undefined) throw new ApiError(404, "No session is registered for this lock");
  return session;
}

/**
 * Start tracking the session of a lock transaction. Everything recorded comes
 * from the escrow on-chain, and the escrow has to be one the listing's agent
 * can and would claim: the terms in its datum are the listing's.
 *
 * 404 while the lock is not in a block yet: the caller retries.
 */
export async function registerSession(
  db: Db,
  chain: ChainReader,
  request: { lockTxHash: string; listingId: string },
  now: number,
): Promise<Session> {
  const { lockTxHash, listingId } = request;
  if (!TX_HASH.test(lockTxHash)) {
    throw new ApiError(400, "lockTxHash must be a transaction hash: 64 hex characters");
  }
  const listing = getListing(db, listingId);
  if (listing === undefined) throw new ApiError(404, `No listing "${listingId}"`);

  const known = getSession(db, lockTxHash);
  if (known !== undefined) return known;

  const escrow = await chain.findEscrow(lockTxHash);
  if (escrow === undefined) {
    throw new ApiError(404, "No unspent escrow from this transaction is on-chain yet");
  }
  const { datum, lovelace } = escrow;
  const refuse = (why: string) => new ApiError(422, `This escrow ${why}`);
  if (listing.paused) throw refuse("was locked for a machine its seller has paused");
  if (datum.listingId !== listing.id) throw refuse("was locked for another listing");
  if (datum.seller !== listing.seller) throw refuse("does not pay the listing's seller");
  if (datum.claimKey !== listing.claimKey) throw refuse("cannot be claimed by the listing's agent");
  if (datum.pricePerMinute !== BigInt(listing.pricePerMinute)) {
    throw refuse("does not carry the listing's price");
  }
  if (datum.maxMinutes < 1 || datum.maxMinutes > listing.maxMinutes) {
    throw refuse(`must rent between 1 and ${listing.maxMinutes} minutes`);
  }
  if (lovelace < datum.pricePerMinute * BigInt(datum.maxMinutes)) {
    throw refuse("locks less than its full duration costs");
  }
  if (datum.deadline < now + datum.maxMinutes * 60_000) {
    throw refuse("could be refunded before its session is over");
  }

  db.prepare(
    `INSERT INTO sessions VALUES (
       @lockTxHash, @outputIndex, @listingId, @buyer, @sessionVk, @pricePerMinute,
       @maxMinutes, @lockedLovelace, @deadline, 'active', @startedAt, NULL
     ) ON CONFLICT (lock_tx_hash) DO NOTHING`,
  ).run({
    lockTxHash,
    outputIndex: escrow.outputIndex,
    listingId,
    buyer: datum.buyer,
    sessionVk: datum.sessionVk,
    pricePerMinute: listing.pricePerMinute,
    maxMinutes: datum.maxMinutes,
    lockedLovelace: Number(lovelace),
    deadline: datum.deadline,
    startedAt: now,
  });
  return requireSession(db, lockTxHash);
}

/**
 * Keep a receipt the buyer signed. Only receipts the validator would accept
 * are kept: signed by the escrow's session key, over this escrow, for a
 * number of minutes within the rental.
 */
export function addReceipt(db: Db, lockTxHash: string, receipt: SignedReceipt, now: number): Session {
  const session = requireSession(db, lockTxHash);
  const { minutes, signature } = receipt;
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > session.maxMinutes) {
    throw new ApiError(422, `minutes must be a whole number from 1 to ${session.maxMinutes}`);
  }
  if (typeof signature !== "string" || !SIGNATURE.test(signature)) {
    throw new ApiError(422, "signature must be an ed25519 signature: 128 hex characters");
  }
  const escrowRef = { txHash: session.lockTxHash, outputIndex: session.outputIndex };
  if (!verifyReceipt(session.sessionVk, { escrowRef, minutes }, signature)) {
    throw new ApiError(422, "The signature is not the session key's over this receipt");
  }
  if (session.status !== "active") {
    throw new ApiError(409, "This session is over and takes no more receipts");
  }
  db.prepare(
    `INSERT INTO receipts VALUES (?, ?, ?, ?) ON CONFLICT (lock_tx_hash, minutes) DO NOTHING`,
  ).run(lockTxHash, minutes, signature, now);
  return requireSession(db, lockTxHash);
}

/** The receipt a claim should use: the one for the most minutes. */
export function latestReceipt(db: Db, lockTxHash: string): SignedReceipt | undefined {
  return db
    .prepare(
      `SELECT minutes, signature FROM receipts
       WHERE lock_tx_hash = ? ORDER BY minutes DESC LIMIT 1`,
    )
    .get(lockTxHash) as SignedReceipt | undefined;
}

/** The kind the buyer's end signal is filed under among a session's events. */
export const END_SIGNAL = "end-signal";
/** The kind the transaction that spent the escrow is filed under; detail: its hash. */
export const SETTLED_BY = "settled-by";

/**
 * The buyer ends the session: no more receipts are taken. The request has to
 * be signed with the session key, and the signature is kept for the seller's
 * agent, which closes the machine and claims on the strength of it. Ending
 * twice keeps the first end time.
 */
export function endSession(
  db: Db,
  lockTxHash: string,
  request: { signature: string },
  now: number,
): Session {
  const session = requireSession(db, lockTxHash);
  const { signature } = request;
  if (typeof signature !== "string" || !verifyEnd(session.sessionVk, lockTxHash, signature)) {
    throw new ApiError(422, "The signature is not the session key's over the end of this session");
  }
  db.prepare(
    `INSERT INTO session_events VALUES (?, '${END_SIGNAL}', ?, ?)
     ON CONFLICT (lock_tx_hash, kind, at) DO NOTHING`,
  ).run(lockTxHash, signature, now);
  return closeSession(db, lockTxHash, now);
}

/** Mark a running session ended at `at`; one that is already over stays as it is. */
export function closeSession(db: Db, lockTxHash: string, at: number): Session {
  db.prepare(
    `UPDATE sessions SET status = 'ended', ended_at = ?
     WHERE lock_tx_hash = ? AND status = 'active'`,
  ).run(at, lockTxHash);
  // The buyer's invite to the stream is of no use from here on.
  db.prepare("DELETE FROM invites WHERE lock_tx_hash = ?").run(lockTxHash);
  return requireSession(db, lockTxHash);
}

/** The kind a refund the buyer's page submitted is filed under; detail: its hash, not checked yet. */
export const REFUND_SENT = "refund-sent";
/** At most this many named transactions are checked in one look for a settlement. */
const MAX_CANDIDATES = 4;
/** At most this many refunds are noted for one session. */
const MAX_REFUNDS = 3;

/**
 * The buyer's page submitted a refund of the session's escrow: its hash is
 * kept as a transaction to check for the settlement. Anybody may say so;
 * nothing counts until the chain shows that transaction spending the escrow.
 */
export function noteRefund(db: Db, lockTxHash: string, refundTx: unknown, now: number): Session {
  const session = requireSession(db, lockTxHash);
  if (typeof refundTx !== "string" || !TX_HASH.test(refundTx)) {
    throw new ApiError(400, "A refund is { txHash }: the hash of the transaction that was submitted");
  }
  const noted = db
    .prepare(`SELECT detail FROM session_events WHERE lock_tx_hash = ? AND kind = '${REFUND_SENT}'`)
    .all(lockTxHash) as { detail: string }[];
  if (noted.some((row) => row.detail === refundTx)) return session;
  if (noted.length >= MAX_REFUNDS) throw new ApiError(409, "Enough refunds of this session are noted already");
  db.prepare(
    `INSERT INTO session_events VALUES (?, '${REFUND_SENT}', ?, ?)
     ON CONFLICT (lock_tx_hash, kind, at) DO NOTHING`,
  ).run(lockTxHash, refundTx, now);
  return session;
}

/**
 * The transactions that may have spent a session's escrow: the claims its
 * agent reported, then the refunds the buyer's page submitted, each newest
 * first.
 */
function namedSpends(db: Db, lockTxHash: string): string[] {
  const rows = db
    .prepare(
      `SELECT detail FROM session_events
       WHERE lock_tx_hash = ? AND kind IN ('claimed', '${REFUND_SENT}')
       ORDER BY kind = 'claimed' DESC, at DESC, rowid DESC`,
    )
    .all(lockTxHash) as { detail: string }[];
  return rows.map((row) => row.detail).filter((detail) => TX_HASH.test(detail));
}

/**
 * Look on-chain for the transaction that spent the escrow of a session, and
 * mark the session settled when there is one. Only a named transaction
 * settles a session, and only once the chain shows it in a block spending
 * exactly the escrow's output: the one the provider names as the spender
 * (some name none for an output that is spent), a claim the agent reported,
 * or a refund the buyer's page submitted. A lookup that fails, is slow or
 * comes back empty says nothing about the escrow and leaves the session as
 * it is.
 *
 * A session marked settled with no such transaction on record is looked up
 * again, and goes back to ended when the chain still holds its escrow.
 */
export async function refreshSettlement(
  db: Db,
  chain: ChainReader,
  lockTxHash: string,
  now = Date.now(),
): Promise<Session | undefined> {
  const session = getSession(db, lockTxHash);
  if (session === undefined || session.settledBy !== null) return session;
  let named: string | undefined;
  try {
    named = await chain.findSpend(lockTxHash, session.outputIndex);
  } catch {
    named = undefined;
  }
  const candidates = [...new Set([...(named !== undefined && TX_HASH.test(named) ? [named] : []), ...namedSpends(db, lockTxHash)])];
  let spender: string | undefined;
  for (const candidate of candidates.slice(0, MAX_CANDIDATES)) {
    try {
      if (await chain.spends(candidate, lockTxHash, session.outputIndex)) {
        spender = candidate;
        break;
      }
    } catch {
      // Not known now; another look tries again.
    }
  }
  if (spender === undefined) {
    if (session.status === "settled") {
      let held = false;
      try {
        held = (await chain.findEscrow(lockTxHash)) !== undefined;
      } catch {
        held = false;
      }
      if (held) {
        db.prepare(
          `UPDATE sessions SET status = 'ended', ended_at = COALESCE(ended_at, ?)
           WHERE lock_tx_hash = ? AND status = 'settled'`,
        ).run(now, lockTxHash);
      }
    }
    return getSession(db, lockTxHash);
  }
  db.prepare(
    `INSERT INTO session_events VALUES (?, '${SETTLED_BY}', ?, ?)
     ON CONFLICT (lock_tx_hash, kind, at) DO NOTHING`,
  ).run(lockTxHash, spender, now);
  db.prepare(
    `UPDATE sessions SET status = 'settled', ended_at = COALESCE(ended_at, ?)
     WHERE lock_tx_hash = ?`,
  ).run(now, lockTxHash);
  // The buyer's invite to the stream is of no use from here on.
  db.prepare("DELETE FROM invites WHERE lock_tx_hash = ?").run(lockTxHash);
  return getSession(db, lockTxHash);
}
