import type { WalletSession } from "@/server/reputation";
import type { Session } from "@/server/sessions";

// The list on "My sessions". A session is known from two places: this
// browser, which keeps the session key of what was rented in it, and the
// connected wallet, whose locks the backend finds on record and on-chain
// whichever browser made them.

/** A session this browser holds the key of, with what the backend says of it. */
export type BrowserSession = {
  lockTxHash: string;
  listingId: string;
  title: string | null;
  /** Null while the backend knows no session for the lock. */
  session: Session | null;
};

export type SessionRow = WalletSession & {
  /** This browser holds the session key: the session can be followed and ended from here. */
  here: boolean;
};

/** Roughly when a lock was made: its registration, else the start of the time its deadline allows for. */
export function lockedAt(row: Pick<WalletSession, "session" | "escrow">): number {
  if (row.session !== null) return row.session.startedAt;
  if (row.escrow !== null) return row.escrow.deadline - row.escrow.maxMinutes * 60_000;
  return 0;
}

/**
 * One list out of both, each lock once, newest first.
 *
 * With a wallet connected (`ofWallet` given) the list is the wallet's: a
 * session of this browser shows only when it is among them, so that a browser
 * shared by two wallets shows each its own. With none, it is this browser's
 * sessions the backend knows.
 */
export function mergeSessions(browser: readonly BrowserSession[], ofWallet: readonly WalletSession[] | undefined): SessionRow[] {
  const here = new Set(browser.map((one) => one.lockTxHash));
  const rows = new Map<string, SessionRow>();
  if (ofWallet === undefined) {
    for (const one of browser) {
      if (one.session === null || rows.has(one.lockTxHash)) continue;
      rows.set(one.lockTxHash, { ...one, escrow: null, here: true });
    }
  } else {
    for (const one of ofWallet) {
      if (!rows.has(one.lockTxHash)) rows.set(one.lockTxHash, { ...one, here: here.has(one.lockTxHash) });
    }
  }
  return [...rows.values()].sort((a, b) => lockedAt(b) - lockedAt(a) || a.lockTxHash.localeCompare(b.lockTxHash));
}

/**
 * Where a session stands:
 *
 *   live        the buyer can be playing
 *   settling    over, its escrow waiting for the seller's claim
 *   settled     its escrow is spent: claimed, or refunded
 *   refundable  the deadline has passed with the escrow unspent: the buyer
 *               can take the whole lock back
 *   locked      locked on-chain, and no session was ever started for it
 */
export type SessionState = "live" | "settling" | "settled" | "refundable" | "locked";

export function sessionState(row: Pick<SessionRow, "session" | "escrow">, now: number): SessionState {
  const { session, escrow } = row;
  if (session?.status === "settled") return "settled";
  const deadline = escrow?.deadline ?? session?.deadline;
  if (deadline !== undefined && now > deadline) return "refundable";
  if (session === null) return "locked";
  return session.status === "active" ? "live" : "settling";
}

/**
 * The session of this browser that is running now, for the banner on every
 * page: the newest one that is live, or undefined when none is.
 */
export function runningSession(browser: readonly BrowserSession[], now: number): string | undefined {
  const live = browser.filter((one) => one.session !== null && sessionState({ session: one.session, escrow: null }, now) === "live");
  live.sort((a, b) => lockedAt({ session: b.session, escrow: null }) - lockedAt({ session: a.session, escrow: null }));
  return live[0]?.lockTxHash;
}
