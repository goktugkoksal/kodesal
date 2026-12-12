import {
  generateSessionKey,
  signEnd,
  signInviteRequest,
  signPin,
  signReceipt,
  signGame,
  signScreen,
  type AgentReport,
  type AgentSignature,
  type EscrowDatum,
} from "kodesal-off-chain";
import { beforeEach, describe, expect, it } from "vitest";

import type { ChainReader } from "./chain";
import { openDb, type Db } from "./db";
import { ApiError } from "./errors";
import { seedListings } from "./fixtures";
import { getListing, listListings } from "./listings";
import {
  addAgentReport,
  agentView,
  agentViewFor,
  readInvite,
  sessionAnswer,
  submitGame,
  submitPin,
  submitScreen,
} from "./relay";
import { addReceipt, endSession, getSession, refreshSettlement, registerSession } from "./sessions";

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
  escrows: async () => [],
  findSpend: async () => undefined,
  spends: async () => false,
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

describe("the game the buyer picked", () => {
  const game = (appId = 730, secretKey = key.secretKey) => ({ appId, signature: signGame(secretKey, LOCK, appId) });

  it("is held for the agent with the buyer's signature", () => {
    expect(agentView(db, LOCK, NOW).game).toBeNull();
    submitGame(db, LOCK, game(), NOW + 5_000);
    expect(agentView(db, LOCK, NOW + 6_000).game).toEqual(game());
  });

  it("is replaced by a later pick", () => {
    submitGame(db, LOCK, game(), NOW + 5_000);
    submitGame(db, LOCK, game(1245620), NOW + 9_000);
    expect(agentView(db, LOCK, NOW + 10_000).game).toEqual(game(1245620));
  });

  it("is refused unless the session key signed exactly that game", async () => {
    const stranger = generateSessionKey();
    expect(await refusal(() => submitGame(db, LOCK, game(730, stranger.secretKey), NOW))).toBe(422);
    expect(await refusal(() => submitGame(db, LOCK, { ...game(), appId: 570 }, NOW))).toBe(422);
    for (const bad of [{ appId: "730", signature: game().signature }, { appId: 0, signature: "" }, {}, null]) {
      expect(await refusal(() => submitGame(db, LOCK, bad as never, NOW))).toBe(422);
    }
    expect(agentView(db, LOCK, NOW).game).toBeNull();
  });

  it("is refused once the session is over, and for a lock with no session", async () => {
    expect(await refusal(() => submitGame(db, "6c".repeat(32), game(), NOW))).toBe(404);
    endSession(db, LOCK, { signature: signEnd(key.secretKey, LOCK) }, NOW + 1_000);
    expect(await refusal(() => submitGame(db, LOCK, game(), NOW + 2_000))).toBe(409);
  });
});

describe("the buyer's screen", () => {
  const size = { width: 1470, height: 956, hz: 120, scale: 200 };
  const screen = (of = size, secretKey = key.secretKey) => ({ ...of, signature: signScreen(secretKey, LOCK, of) });

  it("is held for the agent with the buyer's signature", () => {
    submitScreen(db, LOCK, screen(), NOW + 5_000);
    expect(agentView(db, LOCK, NOW + 6_000).screen).toEqual(screen());
  });

  it("is nothing until the buyer sent one", () => {
    expect(agentView(db, LOCK, NOW).screen).toBeNull();
  });

  it("is replaced by a later one", () => {
    submitScreen(db, LOCK, screen(), NOW + 5_000);
    submitScreen(db, LOCK, screen({ width: 1920, height: 1080, hz: 60, scale: 100 }), NOW + 9_000);
    expect(agentView(db, LOCK, NOW + 10_000).screen).toMatchObject({ width: 1920, height: 1080, hz: 60, scale: 100 });
  });

  it("is refused unless the session key signed exactly it", async () => {
    const stranger = generateSessionKey();
    expect(await refusal(() => submitScreen(db, LOCK, screen(size, stranger.secretKey), NOW))).toBe(422);
    expect(await refusal(() => submitScreen(db, LOCK, { ...screen(), width: 3840 }, NOW))).toBe(422);
    expect(agentView(db, LOCK, NOW).screen).toBeNull();
  });

  it("is refused when it is no screen", async () => {
    const bad = { width: 10, height: 1080, hz: 60, scale: 100, signature: "00".repeat(64) };
    expect(await refusal(() => submitScreen(db, LOCK, bad, NOW))).toBe(422);
    // A screen as pages told it before: device pixels, no pixel ratio.
    const old = { width: 2940, height: 1912, hz: 60 };
    expect(await refusal(() => submitScreen(db, LOCK, old as never, NOW))).toBe(422);
    expect(await refusal(() => submitScreen(db, LOCK, {} as never, NOW))).toBe(422);
  });

  it("is refused once the session is over, and for a lock with no session", async () => {
    expect(await refusal(() => submitScreen(db, "6c".repeat(32), screen(), NOW))).toBe(404);
    endSession(db, LOCK, { signature: signEnd(key.secretKey, LOCK) }, NOW + 1_000);
    expect(await refusal(() => submitScreen(db, LOCK, screen(), NOW + 2_000))).toBe(409);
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

  it("do not include the backend's own note of the transaction that settled the session", async () => {
    const spent: ChainReader = { ...chain, findSpend: async () => "c1".repeat(32), spends: async () => true };
    expect((await refreshSettlement(db, spent, LOCK, NOW + 5_000))?.settledBy).toBe("c1".repeat(32));
    expect(sessionAnswer(db, LOCK, NOW + 6_000)?.events).toEqual([]);
    expect(agentView(db, LOCK, NOW + 6_000).events).toEqual([]);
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

  it.each(["accepted", "paired", "pairing-failed", "machine-problem", "claimed"] as const)(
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

describe("who is told what the agent is told", () => {
  // Stands in for the CIP-8 check: a signature is the note it is over.
  const signer = async (note: { kind: string; at: number; detail: string }, signature: AgentSignature) =>
    signature.signature === JSON.stringify(note) ? signature.key : undefined;
  const proof = (at = NOW, claimKey = parties.claimKey, lock = LOCK) => ({
    at,
    signature: { key: claimKey, signature: JSON.stringify({ kind: "view", at, detail: lock }) },
  });

  it("the agent of the session's listing, with its signature over this lock and time", async () => {
    submitPin(db, LOCK, pin("4821"), NOW + 5_000);
    const view = await agentViewFor(db, LOCK, proof(NOW + 6_000), NOW + 6_000, signer);
    expect(view.pin).toMatchObject({ pin: "4821" });
    expect(view).toEqual(agentView(db, LOCK, NOW + 6_000));
  });

  it("nobody without a signature", async () => {
    const none = { at: Number.NaN, signature: { key: null, signature: null } } as never;
    expect(await refusal(() => agentViewFor(db, LOCK, none, NOW, signer))).toBe(401);
    expect(await refusal(() => agentViewFor(db, LOCK, undefined as never, NOW, signer))).toBe(401);
  });

  it("nobody with a signature that is none, over another lock, or over another kind of note", async () => {
    const forged = { at: NOW, signature: { key: parties.claimKey, signature: "00" } };
    expect(await refusal(() => agentViewFor(db, LOCK, forged, NOW, signer))).toBe(403);
    expect(await refusal(() => agentViewFor(db, LOCK, proof(NOW, parties.claimKey, "6c".repeat(32)), NOW, signer))).toBe(403);
    const heartbeat = {
      at: NOW,
      signature: { key: parties.claimKey, signature: JSON.stringify({ kind: "heartbeat", at: NOW, detail: LOCK }) },
    };
    expect(await refusal(() => agentViewFor(db, LOCK, heartbeat, NOW, signer))).toBe(403);
  });

  it("not another machine's agent, whatever it signs", async () => {
    expect(await refusal(() => agentViewFor(db, LOCK, proof(NOW, "cd".repeat(28)), NOW, signer))).toBe(403);
  });

  it("nobody with a signature older or newer than five minutes", async () => {
    const late = NOW + 5 * 60_000 + 1;
    expect(await refusal(() => agentViewFor(db, LOCK, proof(NOW), late, signer))).toBe(422);
    expect(await refusal(() => agentViewFor(db, LOCK, proof(late), NOW, signer))).toBe(422);
    expect((await agentViewFor(db, LOCK, proof(NOW), late - 1, signer)).now).toBe(late - 1);
  });

  it("a 404 for the agent when the lock has no session", async () => {
    const other = "6c".repeat(32);
    expect(await refusal(() => agentViewFor(db, other, proof(NOW, parties.claimKey, other), NOW, signer))).toBe(404);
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

describe("a machine that could not get ready", () => {
  const invite = { url: "https://100.64.0.9:8443/p/s3cr3t-t0k3n-s3cr3t-t0k3n", pin: "493027" };
  const ask = (at: number) => ({ at, signature: signInviteRequest(key.secretKey, LOCK, at) });

  it("is shown to the buyer, and takes back an invite made before", async () => {
    await deliver(report("invite", JSON.stringify(invite), NOW + 1_000));
    await deliver(report("machine-problem", "the machine could not get ready for the stream", NOW + 95_000));

    expect(sessionAnswer(db, LOCK, NOW + 96_000)?.events.at(-1)).toEqual({
      kind: "machine-problem",
      detail: "the machine could not get ready for the stream",
      at: NOW + 95_000,
    });
    expect(() => readInvite(db, LOCK, ask(NOW + 96_000), NOW + 96_000)).toThrow(/no invite/);
  });

  it("is not taken from somebody who does not hold the listing's claim key", async () => {
    const forged = report("machine-problem", "x", NOW + 95_000);
    await expect(addAgentReport(db, LOCK, { ...forged, signature: { key: "00", signature: "00" } }, NOW + 95_000, async () => false)).rejects.toThrow(
      /not signed with the claim key/,
    );
    expect(sessionAnswer(db, LOCK, NOW + 96_000)?.events).toEqual([]);
  });
});

describe("the invite to play in the browser", () => {
  const TOKEN = "Zk3v9Qw1".repeat(5);
  const invite = { url: `https://100.64.0.9:8443/p/${TOKEN}`, pin: "493027" };
  const made = (of = invite, at = NOW + 1_000) => report("invite", JSON.stringify(of), at);
  const ask = (at: number, secretKey = key.secretKey, lock = LOCK) => ({
    at,
    signature: signInviteRequest(secretKey, lock, at),
  });
  /** Everything a request without the session key can be answered with. */
  const publicAnswers = (now: number) =>
    JSON.stringify([sessionAnswer(db, LOCK, now), agentView(db, LOCK, now), listListings(db, {}, now), getListing(db, "t4", now)]);

  it("is handed to a request the session key signed", async () => {
    await deliver(made());
    expect(readInvite(db, LOCK, ask(NOW + 2_000), NOW + 2_000)).toEqual(invite);
  });

  it("appears in nothing that is answered without the session key", async () => {
    await deliver(made());
    const answers = publicAnswers(NOW + 2_000);
    expect(answers).not.toContain(TOKEN);
    expect(answers).not.toContain(invite.pin);
    expect(answers).not.toContain("100.64.0.9");
  });

  it("shows only as the fact that there is one", async () => {
    await deliver(made());
    expect(sessionAnswer(db, LOCK, NOW + 2_000)?.events).toEqual([{ kind: "invite", detail: "", at: NOW + 1_000 }]);
    expect(agentView(db, LOCK, NOW + 2_000).events).toEqual([{ kind: "invite", detail: "", at: NOW + 1_000 }]);
  });

  it("is refused to a request another key signed", async () => {
    await deliver(made());
    const stranger = generateSessionKey();
    expect(await refusal(() => readInvite(db, LOCK, ask(NOW + 2_000, stranger.secretKey), NOW + 2_000))).toBe(403);
  });

  it("is refused to a signature made for another session, or for another time", async () => {
    await deliver(made());
    const other = ask(NOW + 2_000, key.secretKey, "6c".repeat(32));
    expect(await refusal(() => readInvite(db, LOCK, other, NOW + 2_000))).toBe(403);
    const moved = { at: NOW + 3_000, signature: ask(NOW + 2_000).signature };
    expect(await refusal(() => readInvite(db, LOCK, moved, NOW + 3_000))).toBe(403);
  });

  it("is refused to a request without a signature", async () => {
    await deliver(made());
    for (const request of [{}, { at: NOW }, { at: NOW, signature: 7 }, { at: "now", signature: "00".repeat(64) }]) {
      expect(await refusal(() => readInvite(db, LOCK, request as never, NOW))).toBe(403);
    }
  });

  it("is refused to a signed request that is more than a minute old or ahead", async () => {
    await deliver(made());
    expect(await refusal(() => readInvite(db, LOCK, ask(NOW + 2_000), NOW + 62_001))).toBe(403);
    expect(await refusal(() => readInvite(db, LOCK, ask(NOW + 62_001), NOW))).toBe(403);
    expect(readInvite(db, LOCK, ask(NOW + 2_000), NOW + 62_000)).toEqual(invite);
  });

  it("says so when the agent has not made one yet, to the buyer only", async () => {
    expect(await refusal(() => readInvite(db, LOCK, ask(NOW), NOW))).toBe(404);
    const stranger = generateSessionKey();
    expect(await refusal(() => readInvite(db, LOCK, ask(NOW, stranger.secretKey), NOW))).toBe(403);
  });

  it("is the latest the agent made", async () => {
    await deliver(made());
    const second = { url: "https://100.64.0.9:8443/p/another-token-entirely", pin: "118204" };
    await deliver(made(second, NOW + 5_000));
    expect(readInvite(db, LOCK, ask(NOW + 6_000), NOW + 6_000)).toEqual(second);
  });

  it("is taken only from the agent of the session's listing", async () => {
    const forged = made();
    const signature = signatureFor(forged, "cd".repeat(28));
    expect(await refusal(() => addAgentReport(db, LOCK, { ...forged, signature }, forged.at, verify))).toBe(403);
    expect(await refusal(() => readInvite(db, LOCK, ask(NOW + 2_000), NOW + 2_000))).toBe(404);
  });

  it("must be a web link and a PIN of digits", async () => {
    const bad = [
      "not json",
      JSON.stringify({ url: invite.url }),
      JSON.stringify({ url: "javascript:alert(1)", pin: "493027" }),
      JSON.stringify({ url: "file:///etc/passwd", pin: "493027" }),
      JSON.stringify({ url: invite.url, pin: "<b>1</b>" }),
      JSON.stringify([invite.url, invite.pin]),
    ];
    for (const detail of bad) {
      expect(await refusal(() => deliver(report("invite", detail)))).toBe(400);
    }
    expect(sessionAnswer(db, LOCK, NOW + 2_000)?.events).toEqual([]);
  });

  it("is forgotten when the session ends", async () => {
    await deliver(made());
    await deliver(report("ended", "the buyer ended the session", NOW + 9_000));
    expect(await refusal(() => readInvite(db, LOCK, ask(NOW + 10_000), NOW + 10_000))).toBe(404);
    expect(JSON.stringify(db.prepare("SELECT * FROM invites").all())).not.toContain(TOKEN);
  });

  it("is forgotten when the buyer ends the session", async () => {
    await deliver(made());
    endSession(db, LOCK, { signature: signEnd(key.secretKey, LOCK) }, NOW + 9_000);
    expect(await refusal(() => readInvite(db, LOCK, ask(NOW + 10_000), NOW + 10_000))).toBe(404);
  });

  it("is not taken for a session that is over", async () => {
    endSession(db, LOCK, { signature: signEnd(key.secretKey, LOCK) }, NOW + 500);
    expect(await refusal(() => deliver(made()))).toBe(409);
  });

  it("is kept out of the table the public events are read from", async () => {
    await deliver(made());
    const events = JSON.stringify(db.prepare("SELECT * FROM session_events").all());
    expect(events).not.toContain(TOKEN);
    expect(events).not.toContain(invite.pin);
  });
});
