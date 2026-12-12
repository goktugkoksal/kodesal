import type { Db } from "./db";
import { records } from "./reputation";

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
 * the latest. A seller's rental of their own machine is left out.
 */
export function totals(db: Db): Totals {
  const claimed = records(db).filter((record) => record.claimed && record.settledBy !== null);
  return { sessions: claimed.length, minutes: claimed.reduce((sum, record) => sum + record.minutes, 0) };
}
