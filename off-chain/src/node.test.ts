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

  it("reaches the chain through a given Blockfrost-compatible address when there is no Demeter key", () => {
    set({ AGENT_MNEMONIC: "four five six" });
    delete process.env.DEMETER_API_KEY;
    expect(loadEnv([], "AGENT_MNEMONIC")).toEqual({
      ok: false,
      missing: [expect.stringMatching(/^DEMETER_API_KEY/)],
    });
    const viaBackend = loadEnv([], "AGENT_MNEMONIC", "http://100.64.0.2:3000/api/chain");
    expect(viaBackend.ok && viaBackend.env.provider).toEqual({
      kind: "blockfrost",
      url: "http://100.64.0.2:3000/api/chain",
    });
  });

  it("keeps to Demeter when its key is set, and to a local devnet above both", () => {
    set({ MNEMONIC: "one two three", DEMETER_API_KEY: "dmtr_testkey" });
    const demeter = loadEnv([], "MNEMONIC", "http://100.64.0.2:3000/api/chain");
    expect(demeter.ok && demeter.env.provider.url).toMatch(/dmtr_testkey/);

    set({ MNEMONIC: "one two three", INDEXER_URL: "http://localhost:8080/api/v1" });
    delete process.env.DEMETER_API_KEY;
    const devnet = loadEnv([], "MNEMONIC", "http://100.64.0.2:3000/api/chain");
    expect(devnet.ok && devnet.env.provider).toMatchObject({ kind: "yaci", url: "http://localhost:8080/api/v1" });
  });
});
