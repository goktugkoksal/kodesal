import { afterEach, describe, expect, it } from "vitest";

import { claimKeyOf } from "./escrow.js";
import { createWallet, loadEnv, newWalletKey, type GiftCardEnv } from "./node.js";

describe("a new wallet key", () => {
  it("is a 24-word mnemonic with the address and key hash of its first account", async () => {
    const key = await newWalletKey("preprod");
    expect(key.mnemonic).toHaveLength(24);
    expect(key.address).toMatch(/^addr_test1/);
    expect(key.keyHash).toBe(claimKeyOf(key.address));

    const env = { networkId: 0, mnemonic: key.mnemonic } as GiftCardEnv;
    const wallet = await createWallet(env, undefined as never);
    expect(await wallet.getChangeAddress()).toBe(key.address);
  });

  it("is different every time", async () => {
    const [one, two] = [await newWalletKey("preprod"), await newWalletKey("preprod")];
    expect(one.mnemonic).not.toEqual(two.mnemonic);
    expect(one.keyHash).not.toBe(two.keyHash);
  });

  it("gets a mainnet address on mainnet", async () => {
    expect((await newWalletKey("mainnet")).address).toMatch(/^addr1/);
  });
});

describe("the environment", () => {
  const touched = ["MNEMONIC", "AGENT_MNEMONIC", "DEMETER_API_KEY", "INDEXER_URL", "CARDANO_NETWORK"];
  const before = Object.fromEntries(touched.map((name) => [name, process.env[name]]));
  afterEach(() => {
    for (const name of touched) {
      if (before[name] === undefined) delete process.env[name];
      else process.env[name] = before[name];
    }
  });
  const set = (values: Record<string, string>) => {
    for (const name of touched) delete process.env[name];
    Object.assign(process.env, { CARDANO_NETWORK: "preprod", DEMETER_API_KEY: "k", ...values });
  };

  it("takes the wallet from MNEMONIC unless another variable is named", () => {
    set({ MNEMONIC: "one two three", AGENT_MNEMONIC: "four five six" });
    const main = loadEnv([]);
    expect(main.ok && main.env.mnemonic).toEqual(["one", "two", "three"]);
    const agent = loadEnv([], "AGENT_MNEMONIC");
    expect(agent.ok && agent.env.mnemonic).toEqual(["four", "five", "six"]);
  });

  it("does not fall back to MNEMONIC when the named variable is empty", () => {
    set({ MNEMONIC: "one two three" });
    expect(loadEnv([], "AGENT_MNEMONIC")).toEqual({ ok: false, missing: ["AGENT_MNEMONIC"] });
  });
});
