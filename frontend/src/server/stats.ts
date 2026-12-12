import type { Db } from "./db";
import { SETTLED_BY } from "./sessions";

/** What the marketplace has settled on-chain so far. */
export type Totals = {
  /** Sessions whose escrow was spent by their seller's claim. */
  sessions: number;
  /** The minutes those claims were paid for. */
  minutes: number;
};

/**
 * Sessions claimed on-chain, and the minutes billed in them. A session counts
 * only when the transaction seen spending its escrow is the claim its agent
 * reported: one that is merely over, or whose ADA went back to the buyer in a
 * refund, billed nothing. The minutes are those of the receipt a claim uses,
 * the latest.
 */
export function totals(db: Db): Totals {
  return db
    .prepare(
      `SELECT COUNT(*) AS sessions, COALESCE(SUM(minutes), 0) AS minutes FROM (
         SELECT (SELECT COALESCE(MAX(minutes), 0) FROM receipts
                  WHERE receipts.lock_tx_hash = sessions.lock_tx_hash) AS minutes
         FROM sessions
         WHERE EXISTS (
           SELECT 1 FROM session_events spent
           JOIN session_events claim
             ON claim.lock_tx_hash = spent.lock_tx_hash
            AND claim.kind = 'claimed' AND claim.detail = spent.detail
           WHERE spent.lock_tx_hash = sessions.lock_tx_hash AND spent.kind = '${SETTLED_BY}'
         )
       )`,
    )
    .get() as Totals;
}
