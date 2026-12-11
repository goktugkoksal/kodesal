import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import {
  BuiltTx,
  deserializeAddress,
  MeshWallet,
  NetworkInput,
  YaciProvider,
} from "@meshsdk/core";
import { beforeAll, describe, expect, it } from "vitest";

import { hasBundledBlueprint } from "./contract.js";
import { EscrowContract, escrowRefOf, lovelaceOf } from "./escrow.js";
import { resolveNetwork } from "./node.js";
import { generateSessionKey, signReceipt, verifyReceipt } from "./receipt.js";
import { SettingsContract, type SettingsInstance } from "./settings.js";

// End-to-end tests of the real flow against a local devnet (Yaci DevKit):
//
//   deploy Settings → lock → sign receipts → claim → check every balance
//   lock → deadline → refund
//
// Gated like the GiftCard round-trip: they run only when a devnet is up
// (INDEXER_URL) and the on-chain blueprint has been bundled, and skip
// otherwise. `just test` starts a throwaway devnet and runs them against it.

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}

const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "" && hasBundledBlueprint();

const ADA = 1_000_000n;
const FEE_BPS = 500;

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Poll `fn` until `ok(result)` or we run out of tries. */
async function poll<T>(
  fn: () => Promise<T>,
  ok: (v: T) => boolean,
  tries = 90,
  ms = 1000,
): Promise<T> {
  let last!: T;
  for (let i = 0; i < tries; i++) {
    last = await fn();
    if (ok(last)) return last;
    await wait(ms);
  }
  throw new Error("timed out waiting for the devnet to reach the expected state");
}

(canRun ? describe : describe.skip)("Escrow on a Yaci devnet", () => {
  let provider: YaciProvider;
  let network: NetworkInput;

  type Account = { wallet: MeshWallet; address: string; keyHash: string };

  /** A throwaway wallet; funded from the faucet when `ada` amounts are given. */
  async function account(...ada: string[]): Promise<Account> {
    const brewed = MeshWallet.brew();
    const words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
    const wallet = new MeshWallet({
      networkId: 0,
      fetcher: provider,
      submitter: provider,
      key: { type: "mnemonic", words },
    });
    await wallet.init();
    const address = await wallet.getChangeAddress();
    // Yaci's top-up amount is in ADA, not lovelace.
    for (const amount of ada) await topUp(address, amount);
    await poll(
      () => provider.fetchAddressUTxOs(address),
      (utxos) => utxos.length >= ada.length,
    );
    return { wallet, address, keyHash: deserializeAddress(address).pubKeyHash };
  }

  /** Fund an address from the faucet, which can fail while it is busy. */
  async function topUp(address: string, ada: string, tries = 5): Promise<void> {
    for (let attempt = 1; ; attempt++) {
      try {
        await provider.addressTopup(address, ada);
        return;
      } catch (error) {
        if (attempt >= tries) throw error;
        await wait(2000);
      }
    }
  }

  /** Total lovelace at an address. */
  async function balance(address: string): Promise<bigint> {
    const utxos = await provider.fetchAddressUTxOs(address);
    return utxos.reduce((sum, utxo) => sum + lovelaceOf(utxo), 0n);
  }

  /** Sign with the wallet that built it, submit, and wait until it is indexed. */
  async function submit(built: BuiltTx): Promise<string> {
    await built.sign();
    await built.submit();
    await confirmed(built.txHash);
    return built.txHash;
  }

  /** Wait until a submitted transaction's outputs are queryable. */
  async function confirmed(txHash: string): Promise<void> {
    await poll(
      () => provider.fetchUTxOs(txHash).catch(() => []),
      (utxos) => utxos.length > 0,
    );
  }

  /** POSIX milliseconds of the devnet's latest block. */
  async function chainTime(): Promise<number> {
    const block = await provider.get("blocks/latest");
    return Number(block.time) * 1000;
  }

  /** Deploy a Settings instance paying fees to `treasury`. */
  async function deploySettings(
    admin: Account,
    treasury: string,
  ): Promise<SettingsInstance> {
    const settings = new SettingsContract({ provider, network, wallet: admin.wallet });
    const { built, instance } = await settings.deploy({ feeBps: FEE_BPS, treasury });
    await submit(built);
    // What was written is what the escrow will read.
    expect(await settings.read(instance.policyId)).toEqual({
      feeBps: FEE_BPS,
      treasury,
    });
    return instance;
  }

  beforeAll(async () => {
    provider = new YaciProvider(indexerUrl, adminUrl);
    network = await resolveNetwork(
      {
        network: "preprod",
        networkId: 0,
        provider: { kind: "yaci", url: indexerUrl, adminUrl },
        mnemonic: [],
      },
      provider,
    );
  }, 60_000);

  it("locks, signs receipts and claims: seller, treasury and buyer are paid", async () => {
    // The agent's hot wallet needs a small pure-ada UTxO for collateral next
    // to its funds. Seller and treasury only receive, so they stay unfunded.
    const admin = await account("10", "100");
    const buyer = await account("100");
    const agent = await account("10", "100");
    const seller = await account();
    const treasury = await account();

    const settings = await deploySettings(admin, treasury.address);
    const config = { provider, network, settingsPolicyId: settings.policyId };

    // Buyer: a fresh session key, then lock 10 minutes at 1 ADA per minute.
    const session = generateSessionKey();
    const buyerEscrow = new EscrowContract({ ...config, wallet: buyer.wallet });
    const lock = await buyerEscrow.lock({
      seller: seller.address,
      claimKey: agent.keyHash,
      sessionVk: session.publicKey,
      pricePerMinute: 1n * ADA,
      maxMinutes: 10,
      listingId: "e2e-listing",
    });
    await submit(lock);

    // Agent: find the escrow and check its datum before serving.
    const agentEscrow = new EscrowContract({ ...config, wallet: agent.wallet });
    const escrowUtxo = await agentEscrow.getEscrowUtxo(lock.txHash);
    expect(escrowUtxo, "the lock tx should create an escrow UTxO").toBeDefined();
    expect(lovelaceOf(escrowUtxo!)).toBe(10n * ADA);
    const datum = agentEscrow.readDatum(escrowUtxo!);
    expect(datum).toMatchObject({
      buyer: buyer.address,
      seller: seller.address,
      sessionVk: session.publicKey,
      claimKey: agent.keyHash,
      pricePerMinute: 1n * ADA,
      maxMinutes: 10,
      listingId: "e2e-listing",
    });

    // Buyer signs a cumulative receipt per minute; the agent verifies each one
    // and keeps the latest.
    const escrowRef = escrowRefOf(escrowUtxo!);
    let latest = { minutes: 0, signature: "" };
    for (const minutes of [1, 2, 3]) {
      const signature = signReceipt(session.secretKey, { escrowRef, minutes });
      expect(verifyReceipt(datum.sessionVk, { escrowRef, minutes }, signature)).toBe(true);
      latest = { minutes, signature };
    }

    const buyerBefore = await balance(buyer.address);
    const agentBefore = await balance(agent.address);

    // Agent claims 3 of 10 minutes: used 3 ADA = 2.85 seller + 0.15 fee.
    const claim = await agentEscrow.claim({ escrowUtxo: escrowUtxo!, ...latest });
    await submit(claim);

    // The seller is paid exactly the amount used minus the fee.
    expect(await balance(seller.address)).toBe(2_850_000n);
    // The 0.15 ADA fee is below the minimum an output can hold, so the agent
    // topped it up: the treasury gets at least the fee, in a single output.
    const treasuryUtxos = await provider.fetchAddressUTxOs(treasury.address);
    expect(treasuryUtxos).toHaveLength(1);
    expect(lovelaceOf(treasuryUtxos[0]!)).toBeGreaterThanOrEqual(150_000n);
    const feeTopUp = lovelaceOf(treasuryUtxos[0]!) - 150_000n;
    // The buyer gets the 7 unused ADA back without doing anything.
    expect(await balance(buyer.address)).toBe(buyerBefore + 7n * ADA);
    // The agent paid only the network fee and the top-up.
    expect(await balance(agent.address)).toBe(agentBefore - claim.fee - feeTopUp);
    // The escrow is spent.
    expect(await agentEscrow.getEscrowUtxos()).toHaveLength(0);
  }, 240_000);

  it("refunds the buyer in full once the deadline has passed", async () => {
    const admin = await account("10", "100");
    const buyer = await account("100");
    const anyone = await account("10", "100");
    const seller = await account();
    const treasury = await account();

    const settings = await deploySettings(admin, treasury.address);
    const config = { provider, network, settingsPolicyId: settings.policyId };

    // A session the seller never serves, with a deadline 20 seconds away.
    const deadline = (await chainTime()) + 20_000;
    const buyerEscrow = new EscrowContract({ ...config, wallet: buyer.wallet });
    const lock = await buyerEscrow.lock({
      seller: seller.address,
      claimKey: anyone.keyHash,
      sessionVk: generateSessionKey().publicKey,
      pricePerMinute: 1n * ADA,
      maxMinutes: 5,
      listingId: "e2e-unserved",
      deadline,
    });
    await submit(lock);
    const buyerAfterLock = await balance(buyer.address);

    const refunder = new EscrowContract({ ...config, wallet: anyone.wallet });
    const escrowUtxo = await refunder.getEscrowUtxo(lock.txHash);
    expect(escrowUtxo).toBeDefined();

    // Before the deadline the chain refuses the refund: its validity range
    // starts after the deadline, as the validator demands.
    expect(await chainTime()).toBeLessThan(deadline);
    const refund = await refunder.refund(escrowUtxo!);
    await refund.sign();
    await expect(refund.submit()).rejects.toThrow();
    expect(await refunder.getEscrowUtxos()).toHaveLength(1);

    // After it, the very same transaction goes through.
    await poll(chainTime, (time) => time > deadline + 2_000);
    await refund.submit();
    await confirmed(refund.txHash);

    expect(await balance(buyer.address)).toBe(buyerAfterLock + 5n * ADA);
    expect(await balance(seller.address)).toBe(0n);
    expect(await balance(treasury.address)).toBe(0n);
    expect(await refunder.getEscrowUtxos()).toHaveLength(0);
  }, 240_000);
});
