import { generateSessionKey, signEnd, signReceipt, type EscrowDatum } from "kodesal-off-chain";
import { beforeEach, describe, expect, it } from "vitest";

import type { ChainReader, EscrowOnChain } from "./chain";
import { openDb, type Db } from "./db";
import { ApiError } from "./errors";
import { seedListings } from "./fixtures";
import {
  addReceipt,
  endSession as endSessionSigned,
  getSession,
  latestReceipt,
  noteRefund,
  refreshSettlement,
  registerSession,
} from "./sessions";

const LOCK = "5b".repeat(32);
const NOW = 1_800_000_000_000;
const parties = { seller: "addr_test1seller", claimKey: "ab".repeat(28) };
const key = generateSessionKey();

const datum = (over: Partial<EscrowDatum> = {}): EscrowDatum => ({
  buyer: "addr_test1buyer",
  seller: parties.seller,
  sessionVk: key.publicKey,
  claimKey: parties.claimKey,
  pricePerMinute: 200_000n,
  maxMinutes: 60,
  deadline: NOW + 90 * 60_000,
  listingId: "t4",
  ...over,
});

const onChain = (over: Partial<EscrowOnChain> = {}): EscrowOnChain => ({
  outputIndex: 0,
  lovelace: 12_000_000n,
  datum: datum(),
  ...over,
});

const CLAIM_TX = "c1".repeat(32);

/**
 * A chain that holds the given escrows, by lock transaction, names the
 * transactions that spent some ("down": it cannot say what was spent), and
 * has in its blocks the transactions in `mined` spending output 0 of a lock
 * (unless told otherwise, the ones it names).
 */
const chainWith = (
  escrows: Record<string, EscrowOnChain>,
  spends: Record<string, string> | "down" = {},
  mined: Record<string, string[]> = spends === "down"
    ? {}
    : Object.fromEntries(Object.entries(spends).map(([lock, tx]) => [lock, [tx]])),
): ChainReader => ({
  findEscrow: async (lockTxHash) => escrows[lockTxHash],
  escrows: async () => [],
  findSpend: async (lockTxHash) => {
    if (spends === "down") throw new Error("The chain provider did not answer");
    return spends[lockTxHash];
  },
  spends: async (spendTx, lockTxHash, outputIndex) => outputIndex === 0 && (mined[lockTxHash] ?? []).includes(spendTx),
});

const receipt = (minutes: number, secretKey = key.secretKey, txHash = LOCK) => ({
  minutes,
  signature: signReceipt(secretKey, { escrowRef: { txHash, outputIndex: 0 }, minutes }),
});

/** The status an operation is refused with. */
async function refusal(run: () => unknown): Promise<number> {
  try {
    await run();
  } catch (error) {
    if (error instanceof ApiError) return error.status;
    throw error;
  }
  throw new Error("expected a refusal, but the call went through");
}

let db: Db;
beforeEach(() => {
  db = openDb(":memory:");
  seedListings(
    db,
    [
      {
        id: "t4",
        title: "T4 cloud station",
        gpu: "NVIDIA Tesla T4",
        vramGb: 16,
        cpu: "4 vCPU",
        ramGb: 16,
        os: "Windows Server 2022",
        city: "Stockholm",
        country: "Sweden",
        games: [],
        pricePerMinute: 200_000,
        maxMinutes: 180,
        online: true,
        description: "",
      },
    ],
    parties,
  );
});

/** Register the session of LOCK against a chain that holds `escrow`, or nothing. */
const register = (escrow: EscrowOnChain | "absent" = onChain(), listingId = "t4") =>
  registerSession(
    db,
    chainWith(escrow === "absent" ? {} : { [LOCK]: escrow }),
    { lockTxHash: LOCK, listingId },
    NOW,
  );

describe("registering a session", () => {
  it("records what the escrow datum says, not what the caller says", async () => {
    const session = await register();
    expect(session).toMatchObject({
      lockTxHash: LOCK,
      outputIndex: 0,
      listingId: "t4",
      buyer: "addr_test1buyer",
      sessionVk: key.publicKey,
      pricePerMinute: 200_000,
      maxMinutes: 60,
      lockedLovelace: 12_000_000,
      deadline: NOW + 90 * 60_000,
      status: "active",
      startedAt: NOW,
      minutes: 0,
    });
    expect(getSession(db, LOCK)).toEqual(session);
  });

  it("is repeatable: a second registration returns the first", async () => {
    const first = await register();
    const again = await registerSession(
      db,
      chainWith({ [LOCK]: onChain() }),
      { lockTxHash: LOCK, listingId: "t4" },
      NOW + 5_000,
    );
    expect(again).toEqual(first);
  });

  it("still answers with the session after its escrow is spent", async () => {
    const first = await register();
    expect(await register("absent")).toEqual(first);
  });

  it("answers 404 while the lock is not on-chain yet", async () => {
    expect(await refusal(() => register("absent"))).toBe(404);
    expect(getSession(db, LOCK)).toBeUndefined();
  });

  it("refuses a lock hash that is not a transaction hash", async () => {
    const run = () =>
      registerSession(db, chainWith({}), { lockTxHash: "../etc", listingId: "t4" }, NOW);
    expect(await refusal(run)).toBe(400);
  });

  it("refuses an unknown listing", async () => {
    expect(await refusal(() => register(onChain(), "nope"))).toBe(404);
  });

  // Each escrow is fine in every respect but the one named: it holds plenty
  // and its deadline is far off.
  it.each<[string, Partial<EscrowDatum>]>([
    ["pays another seller", { seller: "addr_test1other" }],
    ["names another claim key", { claimKey: "cd".repeat(28) }],
    ["sets another price", { pricePerMinute: 100_000n }],
    ["names another listing", { listingId: "4090" }],
    ["rents for longer than the listing allows", { maxMinutes: 181 }],
    ["rents for no time", { maxMinutes: 0 }],
  ])("refuses an escrow that %s", async (_, over) => {
    const escrow = onChain({
      lovelace: 500_000_000n,
      datum: datum({ deadline: NOW + 24 * 60 * 60_000, ...over }),
    });
    expect(await refusal(() => register(escrow))).toBe(422);
    expect(getSession(db, LOCK)).toBeUndefined();
  });

  it("accepts the longest rental the listing allows", async () => {
    const escrow = onChain({
      lovelace: 36_000_000n,
      datum: datum({ maxMinutes: 180, deadline: NOW + 180 * 60_000 }),
    });
    expect((await register(escrow)).maxMinutes).toBe(180);
  });

  it("refuses an escrow that could be refunded before its session is over", async () => {
    const early = onChain({ datum: datum({ deadline: NOW + 60 * 60_000 - 1 }) });
    expect(await refusal(() => register(early))).toBe(422);
  });

  it("refuses an escrow that locks less than the whole rental costs", async () => {
    expect(await refusal(() => register(onChain({ lovelace: 11_999_999n })))).toBe(422);
  });
});

describe("receipts", () => {
  beforeEach(async () => {
    await register();
  });

  it("accepts a receipt signed with the session key", () => {
    const session = addReceipt(db, LOCK, receipt(1), NOW + 60_000);
    expect(session.minutes).toBe(1);
    expect(latestReceipt(db, LOCK)).toEqual(receipt(1));
  });

  it("serves the receipt for the most minutes as the latest", () => {
    addReceipt(db, LOCK, receipt(1), NOW);
    addReceipt(db, LOCK, receipt(3), NOW);
    addReceipt(db, LOCK, receipt(2), NOW);
    expect(latestReceipt(db, LOCK)).toEqual(receipt(3));
    expect(getSession(db, LOCK)?.minutes).toBe(3);
  });

  it("takes the same receipt twice without complaint", () => {
    addReceipt(db, LOCK, receipt(2), NOW);
    expect(addReceipt(db, LOCK, receipt(2), NOW).minutes).toBe(2);
  });

  it("accepts a receipt for exactly the maximum", () => {
    expect(addReceipt(db, LOCK, receipt(60), NOW).minutes).toBe(60);
  });

  it("refuses a receipt signed with another key", async () => {
    const other = generateSessionKey();
    expect(await refusal(() => addReceipt(db, LOCK, receipt(1, other.secretKey), NOW))).toBe(422);
    expect(latestReceipt(db, LOCK)).toBeUndefined();
  });

  it("refuses a signature made for other minutes", async () => {
    const forged = { minutes: 30, signature: receipt(1).signature };
    expect(await refusal(() => addReceipt(db, LOCK, forged, NOW))).toBe(422);
  });

  it("refuses a receipt signed for another escrow", async () => {
    const elsewhere = receipt(1, key.secretKey, "6c".repeat(32));
    expect(await refusal(() => addReceipt(db, LOCK, elsewhere, NOW))).toBe(422);
  });

  // Properly signed, so only the number of minutes is wrong.
  it.each([0, 61])("refuses a signed receipt for %s minutes of a 60-minute rental", async (minutes) => {
    expect(await refusal(() => addReceipt(db, LOCK, receipt(minutes), NOW))).toBe(422);
    expect(latestReceipt(db, LOCK)).toBeUndefined();
  });

  it.each([-1, 1.5, Number.NaN])("refuses a receipt for %s minutes", async (minutes) => {
    const signature = receipt(1).signature;
    expect(await refusal(() => addReceipt(db, LOCK, { minutes, signature }, NOW))).toBe(422);
  });

  it("refuses a signature that is not 64 bytes of hex", async () => {
    expect(await refusal(() => addReceipt(db, LOCK, { minutes: 1, signature: "zz" }, NOW))).toBe(422);
  });

  it("knows no session under another lock", async () => {
    expect(await refusal(() => addReceipt(db, "6c".repeat(32), receipt(1), NOW))).toBe(404);
    expect(latestReceipt(db, "6c".repeat(32))).toBeUndefined();
  });
});

describe("ending a session", () => {
  const signed = { signature: signEnd(key.secretKey, LOCK) };
  const endSession = (db: Db, lockTxHash: string, now: number, by = signed) =>
    endSessionSigned(db, lockTxHash, by, now);

  beforeEach(async () => {
    await register();
    addReceipt(db, LOCK, receipt(2), NOW + 120_000);
  });

  it("marks it ended and keeps the receipts for the claim", () => {
    const session = endSession(db, LOCK, NOW + 150_000);
    expect(session).toMatchObject({ status: "ended", endedAt: NOW + 150_000, minutes: 2 });
    expect(latestReceipt(db, LOCK)).toEqual(receipt(2));
  });

  it("keeps the first end time when ended twice", () => {
    endSession(db, LOCK, NOW + 150_000);
    expect(endSession(db, LOCK, NOW + 999_000).endedAt).toBe(NOW + 150_000);
  });

  it("refuses an end the session key did not sign", async () => {
    const stranger = { signature: signEnd(generateSessionKey().secretKey, LOCK) };
    expect(await refusal(() => endSession(db, LOCK, NOW + 150_000, stranger))).toBe(422);
    const otherSession = { signature: signEnd(key.secretKey, "6c".repeat(32)) };
    expect(await refusal(() => endSession(db, LOCK, NOW + 150_000, otherSession))).toBe(422);
    expect(getSession(db, LOCK)?.status).toBe("active");
  });

  it("takes no more receipts afterwards", async () => {
    endSession(db, LOCK, NOW + 150_000);
    expect(await refusal(() => addReceipt(db, LOCK, receipt(3), NOW + 180_000))).toBe(409);
    expect(latestReceipt(db, LOCK)).toEqual(receipt(2));
  });

  it("becomes settled once a transaction has spent the escrow, and names it", async () => {
    endSession(db, LOCK, NOW + 150_000);
    const stillThere = await refreshSettlement(db, chainWith({ [LOCK]: onChain() }), LOCK);
    expect(stillThere).toMatchObject({ status: "ended", settledBy: null });
    const spent = await refreshSettlement(db, chainWith({}, { [LOCK]: CLAIM_TX }), LOCK);
    expect(spent).toMatchObject({ status: "settled", settledBy: CLAIM_TX, endedAt: NOW + 150_000 });
  });

  it("a running session whose escrow is spent is settled too", async () => {
    const spent = await refreshSettlement(db, chainWith({}, { [LOCK]: CLAIM_TX }), LOCK);
    expect(spent).toMatchObject({ status: "settled", settledBy: CLAIM_TX });
  });

  it("is not settled because the escrow is missing from a list of unspent outputs", async () => {
    endSession(db, LOCK, NOW + 150_000);
    const session = await refreshSettlement(db, chainWith({}), LOCK);
    expect(session).toMatchObject({ status: "ended", settledBy: null });
  });

  it("is not settled when the chain cannot be asked, and the lookup failing breaks nothing", async () => {
    endSession(db, LOCK, NOW + 150_000);
    const session = await refreshSettlement(db, chainWith({}, "down"), LOCK);
    expect(session).toMatchObject({ status: "ended", settledBy: null });
  });

  it("is not settled by an answer that is no transaction hash", async () => {
    endSession(db, LOCK, NOW + 150_000);
    const session = await refreshSettlement(db, chainWith({}, { [LOCK]: "yes" }), LOCK);
    expect(session?.status).toBe("ended");
  });

  it("keeps the invite until a transaction has spent the escrow", async () => {
    db.prepare("INSERT INTO invites VALUES (?, 'https://play.example/p/x', '123456', ?)").run(LOCK, NOW);
    await refreshSettlement(db, chainWith({}), LOCK);
    expect(db.prepare("SELECT COUNT(*) AS n FROM invites").get()).toEqual({ n: 1 });
    await refreshSettlement(db, chainWith({}, { [LOCK]: CLAIM_TX }), LOCK);
    expect(db.prepare("SELECT COUNT(*) AS n FROM invites").get()).toEqual({ n: 0 });
  });

  it("takes back a settlement nobody saw a transaction for, when the escrow is in fact unspent", async () => {
    endSession(db, LOCK, NOW + 150_000);
    db.prepare("UPDATE sessions SET status = 'settled' WHERE lock_tx_hash = ?").run(LOCK);

    const unknown = await refreshSettlement(db, chainWith({}, "down"), LOCK);
    expect(unknown?.status).toBe("settled");
    const unspent = await refreshSettlement(db, chainWith({ [LOCK]: onChain() }), LOCK);
    expect(unspent).toMatchObject({ status: "ended", settledBy: null, endedAt: NOW + 150_000 });
    const spent = await refreshSettlement(db, chainWith({}, { [LOCK]: CLAIM_TX }), LOCK);
    expect(spent).toMatchObject({ status: "settled", settledBy: CLAIM_TX });
  });

  describe("with a provider that names no spender for a spent output", () => {
    const REFUND_TX = "e7".repeat(32);
    const claimed = (txHash: string, at: number) =>
      db.prepare("INSERT INTO session_events VALUES (?, 'claimed', ?, ?)").run(LOCK, txHash, at);

    it("settles by the claim the agent reported, once that is in a block spending the escrow", async () => {
      endSession(db, LOCK, NOW + 150_000);
      claimed(CLAIM_TX, NOW + 160_000);
      const sent = await refreshSettlement(db, chainWith({}, {}, {}), LOCK, NOW + 165_000);
      expect(sent).toMatchObject({ status: "ended", settledBy: null });
      const mined = await refreshSettlement(db, chainWith({}, {}, { [LOCK]: [CLAIM_TX] }), LOCK, NOW + 190_000);
      expect(mined).toMatchObject({ status: "settled", settledBy: CLAIM_TX });
    });

    it("tries every claim the agent reported, the newest first", async () => {
      endSession(db, LOCK, NOW + 150_000);
      claimed("c2".repeat(32), NOW + 160_000);
      claimed(CLAIM_TX, NOW + 400_000);
      const asked: string[] = [];
      const chain: ChainReader = {
        ...chainWith({}),
        spends: async (spendTx) => (asked.push(spendTx), spendTx === "c2".repeat(32)),
      };
      expect((await refreshSettlement(db, chain, LOCK))?.settledBy).toBe("c2".repeat(32));
      expect(asked).toEqual([CLAIM_TX, "c2".repeat(32)]);
    });

    it("settles by the refund the buyer's page submitted, once that is in a block spending the escrow", async () => {
      endSession(db, LOCK, NOW + 150_000);
      noteRefund(db, LOCK, REFUND_TX, NOW + 200_000);
      expect((await refreshSettlement(db, chainWith({}), LOCK))?.status).toBe("ended");
      const mined = await refreshSettlement(db, chainWith({}, {}, { [LOCK]: [REFUND_TX] }), LOCK);
      expect(mined).toMatchObject({ status: "settled", settledBy: REFUND_TX });
    });

    it("is not settled by a transaction the chain does not show spending the escrow, named or not", async () => {
      endSession(db, LOCK, NOW + 150_000);
      claimed(CLAIM_TX, NOW + 160_000);
      noteRefund(db, LOCK, REFUND_TX, NOW + 200_000);
      // The provider names a spender that is not in a block spending it.
      const session = await refreshSettlement(db, chainWith({}, { [LOCK]: "d3".repeat(32) }, {}), LOCK);
      expect(session).toMatchObject({ status: "ended", settledBy: null });
    });

    it("is not settled while checking the named transactions fails", async () => {
      endSession(db, LOCK, NOW + 150_000);
      claimed(CLAIM_TX, NOW + 160_000);
      const chain: ChainReader = {
        ...chainWith({}, "down"),
        spends: async () => {
          throw new Error("The chain provider did not answer");
        },
      };
      expect(await refreshSettlement(db, chain, LOCK)).toMatchObject({ status: "ended", settledBy: null });
    });

    it("notes a refund only as a transaction hash, the same one once, and a few at most", async () => {
      expect(await refusal(() => noteRefund(db, LOCK, "not a hash", NOW))).toBe(400);
      expect(await refusal(() => noteRefund(db, "6c".repeat(32), REFUND_TX, NOW))).toBe(404);
      noteRefund(db, LOCK, REFUND_TX, NOW + 1);
      noteRefund(db, LOCK, REFUND_TX, NOW + 2);
      noteRefund(db, LOCK, "e8".repeat(32), NOW + 3);
      noteRefund(db, LOCK, "e9".repeat(32), NOW + 4);
      expect(await refusal(() => noteRefund(db, LOCK, "ea".repeat(32), NOW + 5))).toBe(409);
    });
  });

  it("does not ask the chain again about a settlement it has the transaction of", async () => {
    await refreshSettlement(db, chainWith({}, { [LOCK]: CLAIM_TX }), LOCK);
    const asked: string[] = [];
    const chain: ChainReader = {
      findEscrow: async () => undefined,
      escrows: async () => [],
      findSpend: async (lockTxHash) => (asked.push(lockTxHash), undefined),
      spends: async (spendTx) => (asked.push(spendTx), false),
    };
    expect((await refreshSettlement(db, chain, LOCK))?.status).toBe("settled");
    expect(asked).toEqual([]);
  });
});

describe("a seller's changes and the sessions around them", () => {
  it("a paused machine cannot be rented: its lock is not registered", async () => {
    db.prepare("UPDATE listings SET paused = 1 WHERE id = 't4'").run();
    expect(await refusal(() => register())).toBe(422);
    expect(getSession(db, LOCK)).toBeUndefined();
  });

  it("a session that is running keeps its price when the listing's changes, and is not ended by a pause", async () => {
    await register();
    addReceipt(db, LOCK, receipt(1), NOW + 60_000);
    db.prepare("UPDATE listings SET price_per_minute = 900000, paused = 1 WHERE id = 't4'").run();
    const session = addReceipt(db, LOCK, receipt(2), NOW + 120_000);
    expect(session).toMatchObject({ status: "active", pricePerMinute: 200_000, minutes: 2 });
    expect(latestReceipt(db, LOCK)?.minutes).toBe(2);
  });

  it("a lock made at the old price is not registered at the new one", async () => {
    db.prepare("UPDATE listings SET price_per_minute = 900000 WHERE id = 't4'").run();
    expect(await refusal(() => register())).toBe(422);
  });
});

