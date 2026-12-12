import { describe, expect, it, vi } from "vitest";

import { guardNetwork, networkIdFor, networkProblem, WrongNetworkError } from "./network-guard";

/** A stand-in for a CIP-30 wallet whose network can change under the page, as Lace's does. */
class FakeWallet {
  signed: string[] = [];
  constructor(public networkId: number) {}
  async getNetworkId() {
    return this.networkId;
  }
  async getChangeAddress() {
    return "addr_test1q";
  }
  async signTx(tx: string) {
    this.signed.push(tx);
    return `${tx}+witness`;
  }
  async signData(payload: string) {
    this.signed.push(payload);
    return { signature: "s", key: "k" };
  }
  async submitTx(tx: string) {
    this.signed.push(`submit ${tx}`);
    return "hash";
  }
}

describe("the network a wallet must be on", () => {
  it("is 0 for testnets and 1 for mainnet", () => {
    expect(networkIdFor("preprod")).toBe(0);
    expect(networkIdFor("preview")).toBe(0);
    expect(networkIdFor("mainnet")).toBe(1);
  });

  it("names a mainnet wallet on a testnet site", () => {
    expect(networkProblem(1, "preprod")).toBe("mainnet");
    expect(networkProblem(0, "preprod")).toBeUndefined();
    expect(networkProblem(0, "mainnet")).toBe("testnet");
  });
});

describe("a guarded wallet", () => {
  it("signs on the site's network", async () => {
    const wallet = new FakeWallet(0);
    const guarded = guardNetwork(wallet, "preprod", () => undefined);
    await expect(guarded.signTx("tx")).resolves.toBe("tx+witness");
    await expect(guarded.getChangeAddress()).resolves.toBe("addr_test1q");
    expect(wallet.signed).toEqual(["tx"]);
  });

  it("never lets a mainnet wallet sign or submit, and says so", async () => {
    const wallet = new FakeWallet(1);
    const onWrong = vi.fn();
    const guarded = guardNetwork(wallet, "preprod", onWrong);
    await expect(guarded.signTx("tx")).rejects.toBeInstanceOf(WrongNetworkError);
    await expect(guarded.signData("payload")).rejects.toThrow(/mainnet/);
    await expect(guarded.submitTx("tx")).rejects.toThrow(/Nothing was signed/);
    expect(wallet.signed).toEqual([]);
    expect(onWrong).toHaveBeenCalledWith("mainnet");
  });

  it("checks again at each signature, for a wallet switched to mainnet after connecting", async () => {
    const wallet = new FakeWallet(0);
    const guarded = guardNetwork(wallet, "preprod", () => undefined);
    await guarded.signTx("first");
    wallet.networkId = 1;
    await expect(guarded.signTx("second")).rejects.toBeInstanceOf(WrongNetworkError);
    expect(wallet.signed).toEqual(["first"]);
  });
});
