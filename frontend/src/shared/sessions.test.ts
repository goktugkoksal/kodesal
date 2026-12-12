import { describe, expect, it } from "vitest";

import type { WalletSession } from "@/server/reputation";
import type { Session } from "@/server/sessions";

import { mergeSessions, runningSession, sessionState, type BrowserSession } from "./sessions";

const NOW = 1_800_000_000_000;
const hash = (byte: string) => byte.repeat(32);

const session = (lockTxHash: string, over: Partial<Session> = {}): Session => ({
  lockTxHash,
  outputIndex: 0,
  listingId: "t4",
  buyer: "addr_test1buyer",
  sessionVk: "cd".repeat(32),
  pricePerMinute: 200_000,
  maxMinutes: 60,
  lockedLovelace: 12_000_000,
  deadline: NOW + 90 * 60_000,
  status: "active",
  startedAt: NOW,
  pairedAt: null,
  endedAt: null,
  settledBy: null,
  minutes: 0,
  ...over,
});

const escrow = { lovelace: 12_000_000, pricePerMinute: 200_000, maxMinutes: 60, deadline: NOW + 90 * 60_000 };

const inBrowser = (lockTxHash: string, over: Partial<Session> | null = {}): BrowserSession => ({
  lockTxHash,
  listingId: "t4",
  title: "T4 · Stockholm",
  session: over === null ? null : session(lockTxHash, over),
});

const ofWallet = (lockTxHash: string, over: Partial<WalletSession> = {}): WalletSession => ({
  lockTxHash,
  listingId: "t4",
  title: "T4 · Stockholm",
  session: session(lockTxHash),
  escrow,
  ...over,
});

describe("the list of my sessions", () => {
  it("names a lock once when this browser and the wallet both know it", () => {
    const rows = mergeSessions([inBrowser(hash("a1"))], [ofWallet(hash("a1"))]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ lockTxHash: hash("a1"), here: true, escrow });
  });

  it("adds the wallet's sessions from other browsers, marked as not followable here", () => {
    const rows = mergeSessions(
      [inBrowser(hash("a1"))],
      [ofWallet(hash("a1")), ofWallet(hash("b2"), { session: session(hash("b2"), { startedAt: NOW + 1 }) })],
    );
    expect(rows.map((row) => [row.lockTxHash, row.here])).toEqual([
      [hash("b2"), false],
      [hash("a1"), true],
    ]);
  });

  it("leaves out this browser's sessions that belong to another wallet", () => {
    const rows = mergeSessions([inBrowser(hash("a1")), inBrowser(hash("c3"))], [ofWallet(hash("a1"))]);
    expect(rows.map((row) => row.lockTxHash)).toEqual([hash("a1")]);
    expect(mergeSessions([inBrowser(hash("c3"))], [])).toEqual([]);
  });

  it("is this browser's sessions alone with no wallet connected, without those the backend does not know", () => {
    const rows = mergeSessions([inBrowser(hash("a1")), inBrowser(hash("d4"), null), inBrowser(hash("a1"))], undefined);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ lockTxHash: hash("a1"), here: true, escrow: null });
  });

  it("keeps a lock the wallet made that was never registered: known from the chain alone", () => {
    const rows = mergeSessions([], [ofWallet(hash("e5"), { session: null })]);
    expect(rows[0]).toMatchObject({ lockTxHash: hash("e5"), session: null, here: false });
  });

  it("does not double a lock the wallet's list names twice", () => {
    expect(mergeSessions([], [ofWallet(hash("a1")), ofWallet(hash("a1"))])).toHaveLength(1);
  });

  it("is newest first, an unregistered lock placed by what its deadline allows for", () => {
    const old = ofWallet(hash("a1"), { session: session(hash("a1"), { startedAt: NOW - 86_400_000 }) });
    const fresh = ofWallet(hash("b2"), { session: session(hash("b2"), { startedAt: NOW + 3_600_000 }) });
    // Deadline 90 minutes after NOW for 60 minutes: locked around NOW + 30 min.
    const unregistered = ofWallet(hash("c3"), { session: null });
    expect(mergeSessions([], [old, unregistered, fresh]).map((row) => row.lockTxHash)).toEqual([
      hash("b2"),
      hash("c3"),
      hash("a1"),
    ]);
  });
});

describe("where a session stands", () => {
  it("is live while it runs and settling once it is over, before the deadline", () => {
    expect(sessionState({ session: session(hash("a1")), escrow }, NOW)).toBe("live");
    expect(sessionState({ session: session(hash("a1"), { status: "ended" }), escrow }, NOW)).toBe("settling");
  });

  it("is settled once its escrow is spent, whatever the time", () => {
    const settled = session(hash("a1"), { status: "settled", settledBy: hash("c1") });
    expect(sessionState({ session: settled, escrow: null }, NOW + 10 * 86_400_000)).toBe("settled");
  });

  it("is refundable after the deadline while the escrow is unspent, registered or not", () => {
    const late = escrow.deadline + 1;
    expect(sessionState({ session: session(hash("a1")), escrow }, late)).toBe("refundable");
    expect(sessionState({ session: null, escrow }, late)).toBe("refundable");
    // The chain could not be asked: the deadline on record still says so.
    expect(sessionState({ session: session(hash("a1"), { status: "ended" }), escrow: null }, late)).toBe("refundable");
    expect(sessionState({ session: null, escrow }, escrow.deadline)).toBe("locked");
  });

  it("is only locked when it is on-chain and no session was started for it", () => {
    expect(sessionState({ session: null, escrow }, NOW)).toBe("locked");
  });
});

describe("the session running in this browser", () => {
  it("is the newest live one", () => {
    const older = inBrowser(hash("a1"), { startedAt: NOW - 60_000 });
    const newer = inBrowser(hash("b2"));
    expect(runningSession([older, newer], NOW)).toBe(hash("b2"));
  });

  it("is none when every session is over, unknown or past its deadline", () => {
    const ended = inBrowser(hash("a1"), { status: "ended" });
    const settled = inBrowser(hash("b2"), { status: "settled", settledBy: hash("c1") });
    const unknown = inBrowser(hash("c3"), null);
    expect(runningSession([ended, settled, unknown], NOW)).toBeUndefined();
    expect(runningSession([inBrowser(hash("d4"))], NOW + 91 * 60_000)).toBeUndefined();
    expect(runningSession([], NOW)).toBeUndefined();
  });
});
