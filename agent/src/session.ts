import { verifyEnd, verifyReceipt } from "kodesal-off-chain";

// When a session is over, and which receipt it is settled with. The backend
// only relays what the buyer's browser sent; whatever the agent acts on, it
// first verifies against the session key in the escrow datum.

export type SignedReceipt = { minutes: number; signature: string };

export type Timing = {
  /** How long a billed minute lasts: 60 s, or less on a demo clock. */
  intervalMs: number;
  /** How late a receipt may be before the session counts as abandoned. */
  toleranceMs: number;
  /** How long an accepted buyer has to pair a device before the machine is freed. */
  pairingMs: number;
};

/**
 * The usual timing. A receipt may be two and a half minutes late: a browser
 * tab in the background can be held back for a minute at a time, and one late
 * receipt must not cost the buyer the session. Waiting costs the seller
 * nothing but the wait, since only minutes with a receipt are ever billed.
 */
export const DEFAULT_TIMING: Timing = { intervalMs: 60_000, toleranceMs: 150_000, pairingMs: 300_000 };

type Terms = {
  lockTxHash: string;
  outputIndex: number;
  sessionVk: string;
  maxMinutes: number;
};

/** The relayed receipt, if the validator would accept it on a claim. */
export function trustedReceipt(
  terms: Terms,
  receipt: SignedReceipt | null,
): SignedReceipt | undefined {
  if (receipt === null) return undefined;
  const { minutes, signature } = receipt;
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > terms.maxMinutes) return undefined;
  const escrowRef = { txHash: terms.lockTxHash, outputIndex: terms.outputIndex };
  if (!verifyReceipt(terms.sessionVk, { escrowRef, minutes }, signature)) return undefined;
  return { minutes, signature };
}

/**
 * Why the session is over, or undefined while it runs:
 *
 *   the buyer signed its end,
 *   nobody paired a device in the time allowed after it was accepted,
 *   the receipt for the last rented minute is in, or
 *   the next receipt is overdue by more than the tolerance.
 *
 * Billing starts when the buyer's device is paired: the first minute is due
 * one interval after `pairedAt`. `minutes` is that of the trusted receipt, 0
 * before the first.
 */
export function sessionEnd(
  session: Terms & {
    acceptedAt: number;
    /** Null until Sunshine has paired the buyer's device. */
    pairedAt: number | null;
    minutes: number;
    endSignal: string | null;
  },
  timing: Timing,
  now: number,
): string | undefined {
  const { endSignal, minutes, maxMinutes, pairedAt } = session;
  if (endSignal !== null && verifyEnd(session.sessionVk, session.lockTxHash, endSignal)) {
    return "the buyer ended it";
  }
  if (minutes >= maxMinutes) return "the rented time is used up";
  if (pairedAt === null) {
    return now > session.acceptedAt + timing.pairingMs
      ? `no device was paired within ${Math.round(timing.pairingMs / 60_000)} minutes`
      : undefined;
  }
  const due = pairedAt + (minutes + 1) * timing.intervalMs;
  if (now > due + timing.toleranceMs) {
    const late = `within ${Math.round(timing.toleranceMs / 1000)} seconds of when it was due`;
    return minutes === 0
      ? `no receipt arrived for the first minute ${late}`
      : `no receipt arrived for minute ${minutes + 1} ${late}`;
  }
  return undefined;
}
