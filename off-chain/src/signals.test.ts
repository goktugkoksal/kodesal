import { MeshWallet, deserializeAddress } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { encodeReceipt, generateSessionKey, signReceipt, verifyReceipt } from "./receipt.js";
import {
  type AgentReport,
  signAgentReport,
  signEnd,
  signInviteRequest,
  signPin,
  verifyAgentReport,
  verifyEnd,
  verifyInviteRequest,
  verifyPin,
} from "./signals.js";

const LOCK = "5b".repeat(32);
const OTHER_LOCK = "6c".repeat(32);
const key = generateSessionKey();
const stranger = generateSessionKey();

describe("the buyer's PIN", () => {
  it("verifies against the session key that signed it", () => {
    expect(verifyPin(key.publicKey, LOCK, "4821", signPin(key.secretKey, LOCK, "4821"))).toBe(true);
  });

  it("is not another key's, another PIN's, or another session's", () => {
    const signature = signPin(key.secretKey, LOCK, "4821");
    expect(verifyPin(stranger.publicKey, LOCK, "4821", signature)).toBe(false);
    expect(verifyPin(key.publicKey, LOCK, "4822", signature)).toBe(false);
    expect(verifyPin(key.publicKey, OTHER_LOCK, "4821", signature)).toBe(false);
  });

  it("is four digits", () => {
    for (const pin of ["", "123", "12345", "12a4", " 1234"]) {
      expect(() => signPin(key.secretKey, LOCK, pin)).toThrow(/four digits/);
      expect(verifyPin(key.publicKey, LOCK, pin, "00".repeat(64))).toBe(false);
    }
  });

  it("answers false for a malformed signature", () => {
    expect(verifyPin(key.publicKey, LOCK, "4821", "zz")).toBe(false);
  });
});

describe("the buyer's end signal", () => {
  it("verifies against the session key that signed it", () => {
    expect(verifyEnd(key.publicKey, LOCK, signEnd(key.secretKey, LOCK))).toBe(true);
  });

  it("is not another key's or another session's", () => {
    const signature = signEnd(key.secretKey, LOCK);
    expect(verifyEnd(stranger.publicKey, LOCK, signature)).toBe(false);
    expect(verifyEnd(key.publicKey, OTHER_LOCK, signature)).toBe(false);
  });
});

describe("the buyer's request for the invite", () => {
  const AT = 1_800_000_000_000;

  it("verifies against the session key that signed it", () => {
    const signature = signInviteRequest(key.secretKey, LOCK, AT);
    expect(verifyInviteRequest(key.publicKey, LOCK, AT, signature)).toBe(true);
  });

  it("is not another key's, another session's or another moment's", () => {
    const signature = signInviteRequest(key.secretKey, LOCK, AT);
    expect(verifyInviteRequest(stranger.publicKey, LOCK, AT, signature)).toBe(false);
    expect(verifyInviteRequest(key.publicKey, OTHER_LOCK, AT, signature)).toBe(false);
    expect(verifyInviteRequest(key.publicKey, LOCK, AT + 1, signature)).toBe(false);
  });

  it("is not an end signal or a PIN under another name", () => {
    expect(verifyInviteRequest(key.publicKey, LOCK, AT, signEnd(key.secretKey, LOCK))).toBe(false);
    expect(verifyEnd(key.publicKey, LOCK, signInviteRequest(key.secretKey, LOCK, AT))).toBe(false);
  });

  it("carries a whole number of milliseconds", () => {
    for (const at of [1.5, -1, Number.NaN]) {
      expect(() => signInviteRequest(key.secretKey, LOCK, at)).toThrow(/time/);
      expect(verifyInviteRequest(key.publicKey, LOCK, at, "00".repeat(64))).toBe(false);
    }
  });
});

describe("signals and receipts", () => {
  const receipt = { escrowRef: { txHash: LOCK, outputIndex: 0 }, minutes: 4821 };

  it("cannot stand in for each other", () => {
    expect(verifyReceipt(key.publicKey, receipt, signPin(key.secretKey, LOCK, "4821"))).toBe(false);
    expect(verifyReceipt(key.publicKey, receipt, signEnd(key.secretKey, LOCK))).toBe(false);
    expect(verifyPin(key.publicKey, LOCK, "4821", signReceipt(key.secretKey, receipt))).toBe(false);
    expect(verifyEnd(key.publicKey, LOCK, signPin(key.secretKey, LOCK, "4821"))).toBe(false);
  });

  it("never share a first byte: a receipt is CBOR, a signal is text", () => {
    expect(encodeReceipt(receipt)[0]).toBe(0xd8);
  });
});

describe("an agent's report", () => {
  const report: AgentReport = { lockTxHash: LOCK, kind: "claimed", detail: "ab".repeat(32), at: 1_800_000_000_000 };

  const wallet = async (accountIndex: number) => {
    const made = new MeshWallet({
      networkId: 0,
      key: { type: "mnemonic", words: "solution,".repeat(24).split(",").slice(0, 24) },
      accountIndex,
    });
    await made.init();
    const address = await made.getChangeAddress();
    return { made, address, keyHash: deserializeAddress(address).pubKeyHash };
  };

  it("verifies against the claim key of the wallet that signed it", async () => {
    const agent = await wallet(3);
    const signature = await signAgentReport(agent.made, agent.address, report);
    expect(await verifyAgentReport(report, signature, agent.keyHash)).toBe(true);
  });

  it("is refused for another claim key", async () => {
    const agent = await wallet(3);
    const seller = await wallet(2);
    const signature = await signAgentReport(agent.made, agent.address, report);
    expect(await verifyAgentReport(report, signature, seller.keyHash)).toBe(false);
  });

  it("is refused when any field was changed after signing", async () => {
    const agent = await wallet(3);
    const signature = await signAgentReport(agent.made, agent.address, report);
    const changes: Partial<AgentReport>[] = [
      { lockTxHash: OTHER_LOCK },
      { kind: "ended" },
      { detail: "cd".repeat(32) },
      { at: report.at + 1 },
    ];
    for (const change of changes) {
      expect(await verifyAgentReport({ ...report, ...change }, signature, agent.keyHash)).toBe(false);
    }
  });

  it("answers false for a malformed signature", async () => {
    const agent = await wallet(3);
    expect(await verifyAgentReport(report, { key: "00", signature: "00" }, agent.keyHash)).toBe(false);
  });
});
