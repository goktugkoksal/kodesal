import { existsSync, readFileSync } from "node:fs";

import { settingsDatumToData } from "@contracts-library/meshjs";
import { deserializeAddress, pubKeyAddress, serializeAddressObj, serializeData } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { hasBundledBlueprint } from "./contract.js";
import {
  claimKeyOf,
  paymentKeyOf,
  sameWallet,
  defaultDeadline,
  EscrowContract,
  escrowDatumFromCbor,
  escrowDatumToData,
  payouts,
  type EscrowDatum,
} from "./escrow.js";
import type { Deployment } from "./node.js";
import {
  protocolSettingsFromData,
  protocolSettingsToData,
  settingsDatumFromCbor,
  settingsInstance,
} from "./settings.js";

// Pure checks: no wallet, no network. The blueprint is bundled before tests
// run (the npm "pretest" hook), so the script-derivation tests run only once
// the on-chain component has been built.
const bundled = hasBundledBlueprint();

// Throwaway preprod addresses: a base address (payment + stake key) and an
// enterprise address (payment key only).
const BUYER =
  "addr_test1qrx74r972hha4usn5xzlez2e6n6z8wk9uhkl4ytl48equufzfsnqyaa8ahx3yt49xt6vcd5fxcquaph833jwf32n3ffqrjertm";
const SELLER = "addr_test1vqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqd9tg5t";

const DATUM: EscrowDatum = {
  buyer: BUYER,
  seller: SELLER,
  sessionVk: "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a",
  claimKey: "c1".repeat(28),
  pricePerMinute: 100_000n,
  maxMinutes: 180,
  deadline: 1_800_000_000_000,
  listingId: "listing-1",
};

describe("payouts", () => {
  // The same numbers as the Aiken tests.
  it("splits partial usage between seller, treasury and buyer", () => {
    expect(payouts(18_000_000n, 100_000n, 90, 500)).toEqual({
      sellerAmount: 8_550_000n,
      fee: 450_000n,
      refund: 9_000_000n,
    });
  });

  it("leaves nothing to refund for the full duration", () => {
    expect(payouts(18_000_000n, 100_000n, 180, 500)).toEqual({
      sellerAmount: 17_100_000n,
      fee: 900_000n,
      refund: 0n,
    });
  });

  it("rounds the fee down, in the seller's favour", () => {
    // used 233_331; 5% is 11_666.55
    expect(payouts(1_000_000n, 33_333n, 7, 500)).toEqual({
      sellerAmount: 221_665n,
      fee: 11_666n,
      refund: 766_669n,
    });
  });

  it("refuses what the validator would refuse", () => {
    expect(() => payouts(18_000_000n, 100_000n, 0, 500)).toThrow(/minutes/);
    expect(() => payouts(18_000_000n, 100_000n, 90, 10_001)).toThrow(/fee/);
    expect(() => payouts(18_000_000n, 100_000n, 90, -1)).toThrow(/fee/);
    expect(() => payouts(8_999_999n, 100_000n, 90, 500)).toThrow(/cover/);
  });
});

describe("escrow datum", () => {
  it("survives a round trip through its on-chain encoding", () => {
    const cbor = serializeData(escrowDatumToData(DATUM));
    expect(escrowDatumFromCbor(cbor, 0)).toEqual(DATUM);
  });

  it("encodes the fields in the order of the Aiken type", () => {
    const cbor = serializeData(escrowDatumToData(DATUM));
    // buyer and seller addresses, then session_vk, claim_key, price,
    // max_minutes, deadline, listing_id
    expect(
      cbor.endsWith(
        `5820${DATUM.sessionVk}581c${DATUM.claimKey}` +
          // 100_000, 180, 1_800_000_000_000, "listing-1"
          "1a000186a0" + "18b4" + "1b000001a3185c5000" + "496c697374696e672d31" + "ff",
      ),
    ).toBe(true);
  });

  it("refuses a datum the agent would not serve", () => {
    const encode = (patch: Partial<EscrowDatum>) => () =>
      escrowDatumToData({ ...DATUM, ...patch });
    expect(encode({ sessionVk: "00" })).toThrow(/session key/);
    expect(encode({ claimKey: "c1".repeat(27) })).toThrow(/claim key/);
    expect(encode({ pricePerMinute: 0n })).toThrow(/price/);
    expect(encode({ maxMinutes: 0 })).toThrow(/minutes/);
    expect(encode({ maxMinutes: 1.5 })).toThrow(/minutes/);
  });

  it("puts the default deadline 30 minutes after the session can end", () => {
    const now = 1_700_000_000_000;
    expect(defaultDeadline(180, now)).toBe(now + 210 * 60_000);
  });
});

describe("protocol settings", () => {
  it("survive a round trip through the Settings datum", () => {
    const settings = { feeBps: 500, treasury: SELLER };
    const cbor = serializeData(
      settingsDatumToData({
        current: protocolSettingsToData(settings),
        next: null,
        nextApply: null,
      }),
    );
    const datum = settingsDatumFromCbor(cbor);
    expect(protocolSettingsFromData(datum.current, 0)).toEqual(settings);
  });

  it("are a single-field constructor, as settings_typed requires", () => {
    const cbor = serializeData(
      protocolSettingsToData({ feeBps: 500, treasury: SELLER }),
    );
    // Constr 0 [ Constr 0 [ 500, address ] ]
    expect(cbor.startsWith("d8799fd8799f1901f4d8799f")).toBe(true);
  });

  it("refuse a fee outside 0..10000 basis points", () => {
    const encode = (feeBps: number) => () =>
      protocolSettingsToData({ feeBps, treasury: SELLER });
    expect(encode(10_001)).toThrow(/fee/);
    expect(encode(-1)).toThrow(/fee/);
    expect(encode(2.5)).toThrow(/fee/);
    expect(encode(0)).not.toThrow();
    expect(encode(10_000)).not.toThrow();
  });
});

describe("escrow script", () => {
  const contract = () =>
    new EscrowContract({
      // Pure derivation does not touch these; cast for the offline test.
      provider: undefined as never,
      wallet: undefined as never,
      network: "preprod",
      settingsPolicyId: "ab".repeat(28),
    });

  it.runIf(bundled)("derives the script address from the Settings policy", () => {
    const escrow = contract();
    expect(escrow.scriptHash).toMatch(/^[0-9a-f]{56}$/);
    expect(escrow.address.startsWith("addr_test1w")).toBe(true);
    // The Settings UTxO lives at the script address of its own policy.
    expect(escrow.settingsAddress.startsWith("addr_test1w")).toBe(true);
    expect(escrow.settingsUnit).toBe("ab".repeat(28) + "73657474696e6773");
  });

  it.runIf(bundled)("is a different script for a different Settings policy", () => {
    const other = new EscrowContract({
      provider: undefined as never,
      wallet: undefined as never,
      network: "preprod",
      settingsPolicyId: "cd".repeat(28),
    });
    expect(other.scriptHash).not.toBe(contract().scriptHash);
  });

  it("refuses a Settings policy id that is not 28 bytes", () => {
    expect(
      () =>
        new EscrowContract({
          provider: undefined as never,
          wallet: undefined as never,
          network: "preprod",
          settingsPolicyId: "ab",
        }),
    ).toThrow(/policy id/);
  });
});

// The addresses published in the README come from this record. If the
// validator changes, the escrow gets a new hash and has to be deployed again:
// this fails until the record (and the README) match the code once more.
describe("preprod deployment record", () => {
  const path = "deployments/preprod.json";
  const recorded = existsSync(path);
  const deployment = (): Deployment => JSON.parse(readFileSync(path, "utf-8"));

  it.runIf(recorded && bundled)("names the escrow script this code builds", () => {
    const { settings, escrow } = deployment();
    const contract = new EscrowContract({
      provider: undefined as never,
      wallet: undefined as never,
      network: "preprod",
      settingsPolicyId: settings.policyId,
    });
    expect(contract.scriptHash).toBe(escrow.scriptHash);
    expect(contract.address).toBe(escrow.address);
    expect(contract.settingsAddress).toBe(settings.address);
  });

  it.runIf(recorded)("names the Settings policy its parameters give", () => {
    const { settings } = deployment();
    const instance = settingsInstance(settings.params, 0);
    expect(instance.policyId).toBe(settings.policyId);
    expect(instance.address).toBe(settings.address);
  });

  // Listings are seeded from these: a claim key that is not the agent's would
  // lock funds nobody can claim, and a seller equal to the treasury would hide
  // the fee split.
  it.runIf(recorded)("names a seller, and the agent whose key is the claim key", () => {
    const { parties, treasury } = deployment();
    expect(claimKeyOf(parties.agent)).toBe(parties.claimKey);
    expect(deserializeAddress(parties.seller).pubKeyHash).toHaveLength(56);
    expect(parties.seller).not.toBe(treasury);
    expect(parties.seller).not.toBe(parties.agent);
  });
});

describe("whose an address is", () => {
  const key = deserializeAddress(BUYER).pubKeyHash;
  // The same payment key with no staking part: another address of the wallet.
  const bare = serializeAddressObj(pubKeyAddress(key), 0);

  it("is told by its payment key hash", () => {
    expect(paymentKeyOf(BUYER)).toBe(key);
    expect(bare).not.toBe(BUYER);
    expect(paymentKeyOf(bare)).toBe(key);
  });

  it("is nobody's for a script address or for something that is no address", () => {
    expect(paymentKeyOf("addr_test1wzjd3pt2pqydv9akruy35w92nrhfys4p98us2330ydp55wcum8ae3")).toBeUndefined();
    expect(paymentKeyOf("addr_test1buyer")).toBeUndefined();
    expect(paymentKeyOf("")).toBeUndefined();
  });

  it("is the same wallet's when the payment keys match, whatever the staking part", () => {
    expect(sameWallet(BUYER, bare)).toBe(true);
    expect(sameWallet(BUYER, BUYER)).toBe(true);
    expect(sameWallet(BUYER, SELLER)).toBe(false);
  });

  it("never matches two unreadable addresses unless they are the same text", () => {
    expect(sameWallet("addr_test1buyer", "addr_test1seller")).toBe(false);
    expect(sameWallet("addr_test1seller", "addr_test1seller")).toBe(true);
  });
});
