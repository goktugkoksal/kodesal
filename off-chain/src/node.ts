import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { config as loadDotenv } from "dotenv";
import {
  BlockfrostProvider,
  customNetwork,
  deserializeAddress,
  MeshWallet,
  NetworkInput,
  YaciProvider,
} from "@meshsdk/core";

import type { SettingsParams } from "@contracts-library/meshjs";

import { GiftCardContract } from "./contract.js";
import { EscrowContract } from "./escrow.js";
import { SettingsContract } from "./settings.js";

// Node-only helpers: reading configuration from the environment and wiring up a
// provider + wallet. Importing this in a browser bundle would pull in `node:fs`
// (via dotenv); frontends import the package root ("." → ./contract), which
// already carries the bundled blueprint, and build their own BrowserWallet.

const NETWORK_IDS = { preview: 0, preprod: 0, mainnet: 1 } as const;
export type Network = keyof typeof NETWORK_IDS;

// Demeter's Blockfrost-compatible API, authenticated by the key in the hostname.
const demeterUrl = (network: Network, apiKey: string) =>
  `https://${apiKey}.cardano-${network}.blockfrost-m1.demeter.run/api/v0`;

// How this project reaches the chain. The choice is driven entirely by the
// shared ../.env, which is the cardano-init interface contract's connection
// seam — this code never names the tool that wrote it:
//
//   • INDEXER_URL set → a local devnet is up (e.g. Yaci DevKit). Use a
//     YaciProvider against its Blockfrost-compatible API; no API key is
//     needed, and the devnet's faucet (YACI_ADMIN_URL) can fund wallets.
//   • INDEXER_URL absent → Demeter's Blockfrost-compatible API, which needs
//     DEMETER_API_KEY.
export type ChainProvider = BlockfrostProvider | YaciProvider;

export type ProviderConfig =
  | { kind: "yaci"; url: string; adminUrl?: string }
  | { kind: "blockfrost"; url: string };

export type GiftCardEnv = {
  network: Network;
  networkId: 0 | 1;
  provider: ProviderConfig;
  mnemonic: string[];
};

export type EnvResult =
  | { ok: true; env: GiftCardEnv }
  | { ok: false; missing: string[] };

/**
 * Load configuration from the environment. Reads the given dotenv files (the
 * shared `../.env` for CARDANO_NETWORK + the infrastructure connection details,
 * and the gitignored `.env.local` for secrets) without overriding anything
 * already set in `process.env`.
 *
 * Connecting to a local devnet (INDEXER_URL set): requires MNEMONIC.
 * Connecting to Demeter (INDEXER_URL absent): requires DEMETER_API_KEY and
 * MNEMONIC. CARDANO_NETWORK is optional (preview | preprod | mainnet;
 * default preview).
 *
 * `mnemonicVar` names the variable the wallet comes from: the seller's agent
 * keeps a key of its own in AGENT_MNEMONIC.
 *
 * `fallbackProviderUrl` is a Blockfrost-compatible address to use when there
 * is neither a devnet nor a Demeter key: the seller's agent reaches the chain
 * through the marketplace backend's /api/chain, which needs no key.
 */
export function loadEnv(
  envFiles = ["../.env", ".env.local", ".env"],
  mnemonicVar = "MNEMONIC",
  fallbackProviderUrl?: string,
): EnvResult {
  for (const path of envFiles) {
    if (existsSync(path)) loadDotenv({ path, override: false });
  }

  const network = (process.env.CARDANO_NETWORK ?? "preview") as Network;
  const mnemonicRaw = process.env[mnemonicVar] ?? "";
  const indexerUrl = (process.env.INDEXER_URL ?? "").trim();

  const missing: string[] = [];
  if (!(network in NETWORK_IDS))
    missing.push("CARDANO_NETWORK (one of preview|preprod|mainnet)");

  // The connection seam: a local devnet (INDEXER_URL) wins over Demeter.
  let provider: ProviderConfig;
  if (indexerUrl) {
    const adminUrl = (process.env.YACI_ADMIN_URL ?? "").trim();
    provider = { kind: "yaci", url: indexerUrl, adminUrl: adminUrl || undefined };
  } else {
    const apiKey = (process.env.DEMETER_API_KEY ?? "").trim();
    if (!apiKey && fallbackProviderUrl) {
      provider = { kind: "blockfrost", url: fallbackProviderUrl };
    } else {
      if (!apiKey) missing.push("DEMETER_API_KEY (or start a local devnet: INDEXER_URL)");
      provider = {
        kind: "blockfrost",
        url: demeterUrl(network in NETWORK_IDS ? network : "preview", apiKey),
      };
    }
  }

  // A signing wallet is needed in both modes.
  if (!mnemonicRaw.trim()) missing.push(mnemonicVar);
  if (missing.length > 0) return { ok: false, missing };

  return {
    ok: true,
    env: {
      network,
      networkId: NETWORK_IDS[network],
      provider,
      mnemonic: mnemonicRaw.trim().split(/\s+/),
    },
  };
}

/** Construct the chain provider described by the resolved environment. */
export function createProvider(config: ProviderConfig): ChainProvider {
  if (config.kind === "yaci") {
    // Two-arg form wires up the faucet/topup admin API when available.
    return config.adminUrl
      ? new YaciProvider(config.url, config.adminUrl)
      : new YaciProvider(config.url);
  }
  // A URL (not a project id) selects Mesh's custom-endpoint mode.
  return new BlockfrostProvider(config.url);
}

/**
 * The network to build for. A public network is known by name. A local
 * devnet is described as a `customNetwork` with its own slot clock (it
 * restarts with a new genesis): its slot length and epoch length from the
 * indexer's `/genesis` when it serves one (else 1 s slots), and its start from
 * the latest block's time and slot.
 */
export async function resolveNetwork(
  env: GiftCardEnv,
  provider: ChainProvider,
): Promise<NetworkInput> {
  if (env.provider.kind !== "yaci") return env.network;

  let slotLengthMs = 1000;
  let epochLength = 432000;
  let magic: number | undefined;
  try {
    const genesis = await provider.get("genesis");
    if (Number(genesis?.slot_length) > 0) slotLengthMs = Number(genesis.slot_length) * 1000;
    if (Number(genesis?.epoch_length) > 0) epochLength = Number(genesis.epoch_length);
    if (Number.isSafeInteger(genesis?.network_magic)) magic = genesis.network_magic;
  } catch {
    // No genesis endpoint (Yaci Store): keep the devnet default of 1 s slots.
  }
  const block = await provider.get("blocks/latest");
  const slot = Number(block?.slot);
  const time = Number(block?.time);
  if (!Number.isFinite(slot) || !Number.isFinite(time)) {
    throw new Error("The devnet returned no latest block to derive its slot timing");
  }
  return customNetwork({
    name: "devnet",
    magic,
    systemStart: time * 1000 - slot * slotLengthMs,
    slotLengthMs,
    epochLength,
  });
}

/**
 * Wire up a provider (Yaci devnet or Demeter, per the environment), a
 * mnemonic-backed MeshWallet, and a GiftCardContract. The contract uses the
 * blueprint bundled at build time. The wallet is initialized and ready to use.
 * Backend convenience; a frontend passes its CIP-30 wallet API and constructs
 * GiftCardContract directly.
 */
export async function createGiftCardContractFromEnv(options: {
  env: GiftCardEnv;
}): Promise<{
  contract: GiftCardContract;
  wallet: MeshWallet;
  provider: ChainProvider;
}> {
  const { env } = options;
  // The wallet and the contract share this one provider object on purpose:
  // MeshWallet reads its UTxOs through the provider's shared cache (kept for
  // 10 s), and each transaction's submit() clears that cache, so the next
  // build sees the UTxOs the last one spent as gone.
  const provider = createProvider(env.provider);
  const wallet = new MeshWallet({
    networkId: env.networkId,
    fetcher: provider,
    submitter: provider,
    key: { type: "mnemonic", words: env.mnemonic },
  });
  await wallet.init();

  const contract = new GiftCardContract({
    provider,
    network: await resolveNetwork(env, provider),
    wallet,
  });

  return { contract, wallet, provider };
}
/**
 * On a local Yaci devnet, fund an address from the built-in faucet so a fresh
 * wallet has something to spend. No-op on Demeter (use a pre-funded wallet
 * there). Requires YACI_ADMIN_URL to have been published to ../.env by the
 * devnet's `just dev`.
 *
 * `ada` is the amount in **ADA** (Yaci's topup unit), not lovelace.
 */
export async function topupOnDevnet(
  provider: ChainProvider,
  address: string,
  ada: string,
): Promise<boolean> {
  if (provider instanceof YaciProvider) {
    await provider.addressTopup(address, ada);
    return true;
  }
  return false;
}

// ------------------------------------------------------------------ Escrow

/**
 * The parties of a rental, each a separate account of the one mnemonic in
 * `.env.local`, so a full round trip can be run from a single funded wallet
 * while every payout still lands at its own address:
 *
 *   main      account 0: deploys Settings and, as the buyer, locks and refunds
 *   treasury  account 1: receives the protocol fee
 *   seller    account 2: receives the payout; never signs
 *   agent     account 3: the seller's hot wallet, whose key is the claim key
 */
export const ROLES = { main: 0, treasury: 1, seller: 2, agent: 3 } as const;
export type Role = keyof typeof ROLES;

/** A provider and the network to build for, per the environment. */
export async function connect(env: GiftCardEnv): Promise<{
  provider: ChainProvider;
  network: NetworkInput;
}> {
  const provider = createProvider(env.provider);
  return { provider, network: await resolveNetwork(env, provider) };
}

/**
 * A wallet of the environment's mnemonic: its first account unless another is
 * named. Give every wallet and contract of one process the same provider
 * object (see `createGiftCardContractFromEnv`).
 */
export async function createWallet(
  env: Pick<GiftCardEnv, "networkId" | "mnemonic">,
  provider: ChainProvider,
  accountIndex = 0,
): Promise<MeshWallet> {
  const wallet = new MeshWallet({
    networkId: env.networkId,
    fetcher: provider,
    submitter: provider,
    key: { type: "mnemonic", words: env.mnemonic },
    accountIndex,
  });
  await wallet.init();
  return wallet;
}

/** The wallet of a role: the role's account of the mnemonic. */
export function createRoleWallet(
  env: GiftCardEnv,
  provider: ChainProvider,
  role: Role,
): Promise<MeshWallet> {
  return createWallet(env, provider, ROLES[role]);
}

/**
 * A freshly generated wallet key: a 24-word mnemonic, with the address and
 * the payment key hash of its first account on `network`. The mnemonic is the
 * secret; the caller decides where it is kept.
 */
export async function newWalletKey(network: Network): Promise<{
  mnemonic: string[];
  address: string;
  keyHash: string;
}> {
  const mnemonic = MeshWallet.brew() as string[];
  const wallet = new MeshWallet({
    networkId: NETWORK_IDS[network],
    key: { type: "mnemonic", words: mnemonic },
  });
  await wallet.init();
  const address = await wallet.getChangeAddress();
  return { mnemonic, address, keyHash: deserializeAddress(address).pubKeyHash };
}

/** Whether `name` is a network this project can run on. */
export function isNetwork(name: string): name is Network {
  return name in NETWORK_IDS;
}

/** A SettingsContract and an EscrowContract factory sharing one provider. */
export async function createProtocolFromEnv(options: {
  env: GiftCardEnv;
  role: Role;
}): Promise<{
  provider: ChainProvider;
  network: NetworkInput;
  wallet: MeshWallet;
  settings: SettingsContract;
  escrow: (settingsPolicyId: string) => EscrowContract;
}> {
  const { env, role } = options;
  const { provider, network } = await connect(env);
  const wallet = await createRoleWallet(env, provider, role);
  return {
    provider,
    network,
    wallet,
    settings: new SettingsContract({ provider, network, wallet }),
    escrow: (settingsPolicyId) =>
      new EscrowContract({ provider, network, wallet, settingsPolicyId }),
  };
}

/**
 * What a deployment is made of: public identifiers only. The record of a
 * public network is committed, so the frontend, the agent and the README all
 * name the same scripts; a devnet's is local and thrown away with it.
 */
export type Deployment = {
  /** "preprod", "preview", "mainnet", or "devnet". */
  network: string;
  settings: {
    /** Policy id of the Settings NFT: the parameter of the escrow script. */
    policyId: string;
    /** Where the Settings UTxO lives. */
    address: string;
    /** The parameters baked into the Settings script; needed to propose or apply. */
    params: SettingsParams;
    /** The transaction that launched the instance. */
    deployTx: string;
  };
  escrow: {
    scriptHash: string;
    address: string;
  };
  /**
   * The demo seller: where its payouts go, the address of its agent's hot
   * wallet, and that wallet's payment key hash, which listings carry as the
   * claim key.
   */
  parties: {
    seller: string;
    agent: string;
    claimKey: string;
  };
  /** The treasury address written into the initial settings. */
  treasury: string;
  /** The fee rate written into the initial settings, in basis points. */
  feeBps: number;
};

/** The name a deployment is filed under: a local devnet is not the public network. */
export function deploymentName(env: GiftCardEnv): string {
  return env.provider.kind === "yaci" ? "devnet" : env.network;
}

const deploymentPath = (name: string) => `deployments/${name}.json`;

export function readDeployment(name: string): Deployment | undefined {
  const path = deploymentPath(name);
  if (!existsSync(path)) return undefined;
  return JSON.parse(readFileSync(path, "utf-8")) as Deployment;
}

export function writeDeployment(deployment: Deployment): string {
  const path = deploymentPath(deployment.network);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(deployment, null, 2)}\n`);
  return path;
}
