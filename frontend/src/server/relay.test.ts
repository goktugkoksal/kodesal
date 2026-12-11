import {
  generateSessionKey,
  signEnd,
  signPin,
  signReceipt,
  type AgentReport,
  type AgentSignature,
  type EscrowDatum,
} from "kodesal-off-chain";
import { beforeEach, describe, expect, it } from "vitest";

import type { ChainReader } from "./chain";
import { openDb, type Db } from "./db";
import { ApiError } from "./errors";
import { getListing, listListings, seedListings } from "./listings";
import { addAgentReport, agentView, sessionAnswer, submitPin } from "./relay";
import { addReceipt, endSession, getSession, registerSession } from "./sessions";

const LOCK = "5b".repeat(32);
const NOW = 1_800_000_000_000;
const parties = { seller: "addr_test1seller", claimKey: "ab".repeat(28) };
const key = generateSessionKey();

const datum: EscrowDatum = {
  buyer: "addr_test1buyer",
  seller: parties.seller,
  sessionVk: key.publicKey,
  claimKey: parties.claimKey,
  pricePerMinute: 200_000n,
  maxMinutes: 60,
  deadline: NOW + 90 * 60_000,
  listingId: "t4",
};
const chain: ChainReader = {
  findEscrow: async (lockTxHash) =>
    lockTxHash === LOCK ? { outputIndex: 0, lovelace: 12_000_000n, datum } : undefined,
};

async function refusal(run: () => unknown): Promise<number> {
  try {
    await run();
  } catch (error) {
    if (error instanceof ApiError) return error.status;
    throw error;
  }
  throw new Error("expected a refusal, but the call went through");
}

// Stands in for the CIP-8 check, which the off-chain library tests: a
// signature is "good" for exactly one claim key and one report.
const signatureFor = (report: AgentReport, claimKey = parties.claimKey): AgentSignature => ({
  key: claimKey,
  signature: JSON.stringify(report),
});
const verify = async (report: AgentReport, signature: AgentSignature, claimKey: string) =>
  signature.key === claimKey && signature.signature === JSON.stringify(report);

const report = (kind: AgentReport["kind"], detail = "", at = NOW + 1_000): AgentReport => ({
  lockTxHash: LOCK,
  kind,
  detail,
  at,
});
const deliver = (made: AgentReport, now = made.at, signature = signatureFor(made)) =>
  addAgentReport(db, LOCK, { ...made, signature }, now, verify);

const pin = (digits: string, secretKey = key.secretKey) => ({
  pin: digits,
  signature: signPin(secretKey, LOCK, digits),
});

let db: Db;
beforeEach(async () => {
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
  await registerSession(db, chain, { lockTxHash: LOCK, listingId: "t4" }, NOW);
});

describe("the pairing PIN", () => {
  it("is held for the agent with the buyer's signature", () => {
    submitPin(db, LOCK, pin("4821"), NOW + 5_000);
    expect(agentView(db, LOCK, NOW + 6_000).pin).toEqual({ ...pin("4821"), submittedAt: NOW + 5_000 });
  });

  it("is replaced by a later one", () => {
    submitPin(db, LOCK, pin("4821"), NOW + 5_000);
    submitPin(db, LOCK, pin("0007"), NOW + 9_000);
    expect(agentView(db, LOCK, NOW + 10_000).pin).toMatchObject({ pin: "0007", submittedAt: NOW + 9_000 });
  });

  it("is refused unless the session key signed it", async () => {
    const stranger = generateSessionKey();
    expect(await refusal(() => submitPin(db, LOCK, pin("4821", stranger.secretKey), NOW))).toBe(422);
    const forOther = { pin: "4821", signature: signPin(key.secretKey, LOCK, "4822") };
    expect(await refusal(() => submitPin(db, LOCK, forOther, NOW))).toBe(422);
    expect(agentView(db, LOCK, NOW).pin).toBeNull();
  });

  it("is refused when it is not four digits", async () => {
    expect(await refusal(() => submitPin(db, LOCK, { pin: "48211", signature: "00".repeat(64) }, NOW))).toBe(422);
  });

  it("is refused once the session is over", async () => {
    endSession(db, LOCK, { signature: signEnd(key.secretKey, LOCK) }, NOW + 1_000);
    expect(await refusal(() => submitPin(db, LOCK, pin("4821"), NOW + 2_000))).toBe(409);
  });

  it("is refused for a lock with no session", async () => {
    expect(await refusal(() => submitPin(db, "6c".repeat(32), pin("4821"), NOW))).toBe(404);
  });

  it("is never part of what the page is told", () => {
    submitPin(db, LOCK, pin("4821"), NOW + 5_000);
    const answer = sessionAnswer(db, LOCK, NOW + 6_000);
    expect(answer?.pinSubmittedAt).toBe(NOW + 5_000);
    expect(JSON.stringify(answer)).not.toContain("4821");
  });
});

describe("an agent's reports", () => {
  it("are kept in order and shown to the page", async () => {
    await deliver(report("accepted", "cafe-t4.example", NOW + 1_000));
    await deliver(report("paired", "", NOW + 9_000));
    expect(sessionAnswer(db, LOCK, NOW + 10_000)?.events).toEqual([
      { kind: "accepted", detail: "cafe-t4.example", at: NOW + 1_000 },
      { kind: "paired", detail: "", at: NOW + 9_000 },
    ]);
  });

  it("are refused unless signed by the claim key of the session's listing", async () => {
    const made = report("ended", "no receipt");
    const other = signatureFor(made, "cd".repeat(28));
    expect(await refusal(() => deliver(made, made.at, other))).toBe(403);
    const changed = signatureFor({ ...made, detail: "something else" });
    expect(await refusal(() => deliver(made, made.at, changed))).toBe(403);
    expect(getSession(db, LOCK)?.status).toBe("active");
    expect(sessionAnswer(db, LOCK, NOW)?.events).toEqual([]);
  });

  it("are refused when signed for another lock than the one they are posted to", async () => {
    const made = { ...report("ended"), lockTxHash: "6c".repeat(32) };
    expect(
      await refusal(() => addAgentReport(db, LOCK, { ...made, signature: signatureFor(made) }, made.at, verify)),
    ).toBe(400);
  });

  it("are refused when older or newer than five minutes", async () => {
    const made = report("accepted");
    expect(await refusal(() => deliver(made, made.at + 5 * 60_000 + 1))).toBe(422);
    expect(await refusal(() => deliver(made, made.at - 5 * 60_000 - 1))).toBe(422);
    await deliver(made, made.at + 5 * 60_000);
  });

  it("are refused for an unknown kind or an oversized detail", async () => {
    expect(await refusal(() => deliver(report("exploded" as never)))).toBe(400);
    expect(await refusal(() => deliver(report("refused", "x".repeat(301))))).toBe(400);
  });

  it("are refused for a lock with no session", async () => {
    const made = { ...report("accepted"), lockTxHash: "6c".repeat(32) };
    expect(
      await refusal(() =>
        addAgentReport(db, made.lockTxHash, { ...made, signature: signatureFor(made) }, made.at, verify),
      ),
    ).toBe(404);
  });

  it("count once when delivered twice", async () => {
    await deliver(report("accepted"));
    await deliver(report("accepted"));
    expect(sessionAnswer(db, LOCK, NOW + 2_000)?.events).toHaveLength(1);
  });

  it.each(["ended", "refused"] as const)("end the session when the agent says %s", async (kind) => {
    await deliver(report(kind, "why", NOW + 70_000));
    expect(getSession(db, LOCK)).toMatchObject({ status: "ended", endedAt: NOW + 70_000 });
  });

  it.each(["accepted", "paired", "pairing-failed", "claimed"] as const)(
    "leave the session running when the agent says %s",
    async (kind) => {
      await deliver(report(kind));
      expect(getSession(db, LOCK)?.status).toBe("active");
    },
  );
});

describe("the time billing starts", () => {
  it("is unknown until the agent reports a pairing", async () => {
    expect(getSession(db, LOCK)?.pairedAt).toBeNull();
    await deliver(report("accepted", "host", NOW + 1_000));
    await deliver(report("pairing-failed", "wrong PIN", NOW + 20_000));
    expect(getSession(db, LOCK)?.pairedAt).toBeNull();
  });

  it("is the first pairing, whatever is paired later", async () => {
    await deliver(report("paired", "", NOW + 45_000));
    await deliver(report("paired", "", NOW + 200_000));
    expect(getSession(db, LOCK)?.pairedAt).toBe(NOW + 45_000);
    expect(sessionAnswer(db, LOCK, NOW + 201_000)?.session.pairedAt).toBe(NOW + 45_000);
    expect(agentView(db, LOCK, NOW + 201_000).session.pairedAt).toBe(NOW + 45_000);
  });
});

describe("what the agent is told", () => {
  it("has the latest receipt, the buyer's end signal and the server's clock", () => {
    const signature = signReceipt(key.secretKey, { escrowRef: { txHash: LOCK, outputIndex: 0 }, minutes: 2 });
    addReceipt(db, LOCK, { minutes: 2, signature }, NOW + 120_000);
    const end = { signature: signEnd(key.secretKey, LOCK) };
    endSession(db, LOCK, end, NOW + 150_000);
    expect(agentView(db, LOCK, NOW + 151_000)).toMatchObject({
      session: { lockTxHash: LOCK, status: "ended", startedAt: NOW, minutes: 2 },
      receipt: { minutes: 2, signature },
      endSignal: end.signature,
      pin: null,
      now: NOW + 151_000,
    });
  });

  it("has nothing yet for a fresh session", () => {
    expect(agentView(db, LOCK, NOW)).toMatchObject({ receipt: null, endSignal: null, pin: null, events: [] });
  });

  it("is a 404 for a lock with no session", async () => {
    expect(await refusal(() => agentView(db, "6c".repeat(32), NOW))).toBe(404);
  });
});

describe("a station with a running session", () => {
  it("shows as in use until the session ends", () => {
    expect(getListing(db, "t4", NOW)?.inUse).toBe(true);
    expect(listListings(db, {}, NOW)[0].inUse).toBe(true);
    endSession(db, LOCK, { signature: signEnd(key.secretKey, LOCK) }, NOW + 1_000);
    expect(getListing(db, "t4", NOW + 2_000)?.inUse).toBe(false);
  });

  it("counts the rented time from the pairing", async () => {
    await deliver(report("paired", "", NOW + 4 * 60_000));
    expect(getListing(db, "t4", NOW + 64 * 60_000 - 1)?.inUse).toBe(true);
    expect(getListing(db, "t4", NOW + 64 * 60_000)?.inUse).toBe(false);
  });

  it("is free again once the rented time is over, even if nobody ended it", () => {
    expect(getListing(db, "t4", NOW + 60 * 60_000 - 1)?.inUse).toBe(true);
    expect(getListing(db, "t4", NOW + 60 * 60_000)?.inUse).toBe(false);
  });
});
