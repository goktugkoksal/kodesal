import { generateSessionKey, signEnd, signReceipt } from "kodesal-off-chain";
import { describe, expect, it } from "vitest";

import { sessionEnd, trustedReceipt, type Timing } from "./session.js";

const LOCK = "5b".repeat(32);
const NOW = 1_800_000_000_000;
const key = generateSessionKey();
const timing: Timing = { intervalMs: 60_000, toleranceMs: 30_000, pairingMs: 300_000 };
const terms = { lockTxHash: LOCK, outputIndex: 0, sessionVk: key.publicKey, maxMinutes: 10 };

const receipt = (minutes: number, secretKey = key.secretKey) => ({
  minutes,
  signature: signReceipt(secretKey, { escrowRef: { txHash: LOCK, outputIndex: 0 }, minutes }),
});

// Accepted at NOW - 2 minutes, paired at NOW: billing counts from NOW.
const ACCEPTED = NOW - 120_000;
const end = (over: { minutes?: number; endSignal?: string | null; pairedAt?: number | null; now: number }) =>
  sessionEnd(
    {
      ...terms,
      acceptedAt: ACCEPTED,
      pairedAt: over.pairedAt === undefined ? NOW : over.pairedAt,
      minutes: over.minutes ?? 0,
      endSignal: over.endSignal ?? null,
    },
    timing,
    over.now,
  );

describe("the receipt an agent trusts", () => {
  it("is one the session key signed for this escrow", () => {
    expect(trustedReceipt(terms, receipt(3))).toEqual(receipt(3));
  });

  it("is not one signed with another key, altered, or out of range", () => {
    expect(trustedReceipt(terms, receipt(3, generateSessionKey().secretKey))).toBeUndefined();
    expect(trustedReceipt(terms, { ...receipt(3), minutes: 4 })).toBeUndefined();
    expect(trustedReceipt(terms, receipt(11))).toBeUndefined();
    expect(trustedReceipt(terms, receipt(0))).toBeUndefined();
    expect(trustedReceipt(terms, null)).toBeUndefined();
  });

  it("is not one signed for another output of the lock transaction", () => {
    expect(trustedReceipt({ ...terms, outputIndex: 1 }, receipt(3))).toBeUndefined();
  });
});

describe("the end of a session", () => {
  it("has not come while receipts arrive on time", () => {
    expect(end({ now: NOW + 89_999 })).toBeUndefined();
    expect(end({ minutes: 1, now: NOW + 149_999 })).toBeUndefined();
  });

  it("comes when the buyer signs it", () => {
    expect(end({ endSignal: signEnd(key.secretKey, LOCK), now: NOW + 5_000 })).toMatch(/buyer ended/);
  });

  it("does not come from an end signal somebody else signed", () => {
    const forged = signEnd(generateSessionKey().secretKey, LOCK);
    expect(end({ endSignal: forged, now: NOW + 5_000 })).toBeUndefined();
    const otherSession = signEnd(key.secretKey, "6c".repeat(32));
    expect(end({ endSignal: otherSession, now: NOW + 5_000 })).toBeUndefined();
  });

  it("comes when the first receipt is overdue by more than the tolerance", () => {
    expect(end({ now: NOW + 90_000 })).toBeUndefined();
    expect(end({ now: NOW + 90_001 })).toMatch(/no receipt .* first minute/);
  });

  it("comes when a later receipt is overdue by more than the tolerance", () => {
    expect(end({ minutes: 4, now: NOW + 5 * 60_000 + 30_000 })).toBeUndefined();
    expect(end({ minutes: 4, now: NOW + 5 * 60_000 + 30_001 })).toMatch(/no receipt .* minute 5/);
  });

  it("comes with the receipt for the last rented minute", () => {
    expect(end({ minutes: 9, now: NOW + 9 * 60_000 })).toBeUndefined();
    expect(end({ minutes: 10, now: NOW + 10 * 60_000 })).toMatch(/rented time/);
  });

  it("follows a shorter receipt interval", () => {
    const fast: Timing = { intervalMs: 10_000, toleranceMs: 5_000, pairingMs: 300_000 };
    const session = { ...terms, acceptedAt: ACCEPTED, pairedAt: NOW, minutes: 2, endSignal: null };
    expect(sessionEnd(session, fast, NOW + 35_000)).toBeUndefined();
    expect(sessionEnd(session, fast, NOW + 35_001)).toMatch(/minute 3/);
  });
});

describe("a session nobody has paired a device for", () => {
  it("is not billed and not timed by receipts", () => {
    expect(end({ pairedAt: null, now: ACCEPTED + 200_000 })).toBeUndefined();
  });

  it("ends when the time to pair runs out", () => {
    expect(end({ pairedAt: null, now: ACCEPTED + 300_000 })).toBeUndefined();
    expect(end({ pairedAt: null, now: ACCEPTED + 300_001 })).toMatch(/no device was paired/);
  });

  it("ends when the buyer says so", () => {
    expect(end({ pairedAt: null, endSignal: signEnd(key.secretKey, LOCK), now: ACCEPTED + 1_000 })).toMatch(/buyer ended/);
  });

  it("counts the first minute from the pairing, however late it came", () => {
    const pairedAt = ACCEPTED + 290_000;
    expect(end({ pairedAt, now: pairedAt + 90_000 })).toBeUndefined();
    expect(end({ pairedAt, now: pairedAt + 90_001 })).toMatch(/first minute/);
  });
});
