import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";

import { BuiltTx, deserializeAddress, output, toMeshUtxo, TxBuilder } from "@meshsdk/core";

import { hasBundledBlueprint } from "./contract.js";
import { claimKeyOf, EscrowContract, escrowRefOf, lovelaceOf } from "./escrow.js";
import {
  connect,
  createProtocolFromEnv,
  createRoleWallet,
  createWallet,
  deploymentName,
  type Deployment,
  type GiftCardEnv,
  loadEnv,
  readDeployment,
  type Role,
  ROLES,
  topupOnDevnet,
  writeDeployment,
} from "./node.js";
import { generateSessionKey, type SessionKey, signReceipt } from "./receipt.js";

// Escrow commands of the CLI (see cli.ts for the entry point). Each one is a
// thin wrapper around the library: it picks the wallet of the right party,
// builds one transaction, signs, submits and waits until it is in a block.
//
// The parties are accounts of the one mnemonic in .env.local (see ROLES in
// node.ts), so a whole rental can be walked through from a single wallet.
// The seller's agent may also have a key of its own (`just agent keygen`):
// `set-agent` records its address in the deployment, `fund-agent` sends it
// ada, and `claim` signs with it when ../agent/.env.local is on this machine.

export const ESCROW_USAGE = [
  "accounts                                  addresses and balances of every party",
  "fund-agent [ada]                          send ada from the main wallet to the agent",
  "set-agent <address>                       record the agent's own address and claim key",
  "deploy-settings [feeBps]                  launch the protocol Settings (default 500 = 5%)",
  "settings                                  the Settings currently in force",
  "escrow-address                            the escrow script hash and address",
  "lock <lovelacePerMinute> <maxMinutes> [listingId]",
  "receipt <lockTxHash> <minutes>            sign a usage receipt with the session key",
  "claim <lockTxHash> <minutes> <signature>  close the session as the seller's agent",
  "claim <lockTxHash>                        ... with the latest receipt the backend holds",
  "refund <lockTxHash>                       return an expired escrow to the buyer",
];

const DEFAULT_FEE_BPS = 500;

/** Where `lock` keeps the session keys it generates. Gitignored. */
const SESSIONS_DIR = ".sessions";

const ada = (lovelace: bigint) => `${(Number(lovelace) / 1_000_000).toFixed(6)} ADA`;

function requireEnv(): GiftCardEnv {
  if (!hasBundledBlueprint()) {
    throw new Error(
      "No blueprint bundled. Build on-chain first: just -f ../on-chain/Justfile build",
    );
  }
  const env = loadEnv();
  if (!env.ok) {
    throw new Error(
      `Missing required configuration: ${env.missing.join(", ")}. See .env.example.`,
    );
  }
  return env.env;
}

function requireDeployment(env: GiftCardEnv): Deployment {
  const name = deploymentName(env);
  const deployment = readDeployment(name);
  if (deployment === undefined) {
    throw new Error(
      `No Settings deployed on ${name} yet (deployments/${name}.json is missing). ` +
        "Run: deploy-settings",
    );
  }
  return deployment;
}

type Provider = Awaited<ReturnType<typeof connect>>["provider"];

/** Sign with the wallet that built it and submit. */
async function send(built: BuiltTx, what: string): Promise<string> {
  await built.sign();
  await built.submit();
  console.log(`${what} submitted: ${built.txHash}`);
  return built.txHash;
}

/**
 * Wait until the provider serves a transaction's outputs: it is in a block
 * and the next command can build on it. Polls the outputs rather than using
 * `awaitInclusion`, which the devnet's indexer cannot answer for a
 * transaction that runs scripts.
 */
async function included(provider: Provider, txHash: string): Promise<void> {
  console.log("Waiting for it to be included in a block ...");
  const until = Date.now() + 10 * 60_000;
  while (Date.now() < until) {
    const utxos = await provider.fetchUTxOs(txHash).catch(() => []);
    if (utxos.length > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 5_000));
  }
  throw new Error(
    `${txHash} was submitted but is not on-chain after 10 minutes; check an explorer`,
  );
}

/** The public address of a party. */
async function addressOf(
  env: GiftCardEnv,
  provider: Provider,
  role: Role,
): Promise<string> {
  return (await createRoleWallet(env, provider, role)).getChangeAddress();
}

function parseWhole(value: string | undefined, what: string): number {
  const n = Number(value);
  if (value === undefined || !Number.isInteger(n) || n < 0) {
    throw new Error(`${what} must be a whole number, got "${value ?? ""}"`);
  }
  return n;
}

function sessionPath(lockTxHash: string): string {
  if (!/^[0-9a-f]{64}$/.test(lockTxHash)) {
    throw new Error("The lock transaction hash must be 64 hex characters");
  }
  return `${SESSIONS_DIR}/${lockTxHash}.json`;
}

/**
 * Where the seller's agent is funded and which key claims: the address the
 * deployment records, or account 3 of the mnemonic until one is recorded.
 */
async function agentAddress(env: GiftCardEnv, provider: Provider): Promise<string> {
  return readDeployment(deploymentName(env))?.parties.agent ?? addressOf(env, provider, "agent");
}

async function accounts(): Promise<void> {
  const env = requireEnv();
  const { provider } = await connect(env);
  console.log(`Network: ${deploymentName(env)}`);
  const show = async (label: string, address: string) => {
    const utxos = await provider.fetchAddressUTxOs(address);
    const total = utxos.reduce((sum, utxo) => sum + lovelaceOf(utxo), 0n);
    console.log(`  ${label.padEnd(9)} ${address}`);
    console.log(`  ${"".padEnd(9)} ${ada(total)} in ${utxos.length} UTxO(s)`);
  };
  for (const role of Object.keys(ROLES) as Role[]) {
    await show(role, await addressOf(env, provider, role));
  }
  const recorded = await agentAddress(env, provider);
  if (recorded !== (await addressOf(env, provider, "agent"))) {
    console.log("The deployment records an agent with a key of its own:");
    await show("agent key", recorded);
  }
}

function setAgent(address: string | undefined): void {
  const env = requireEnv();
  const deployment = requireDeployment(env);
  if (address === undefined) throw new Error("usage: set-agent <address>");
  let claimKey: string;
  try {
    claimKey = claimKeyOf(address);
  } catch {
    throw new Error(`"${address}" is not a Cardano address`);
  }
  if (!claimKey || address.startsWith("addr_test") !== (env.networkId === 0)) {
    throw new Error(`"${address}" is not a key address of ${deployment.network}`);
  }
  const path = writeDeployment({
    ...deployment,
    parties: { ...deployment.parties, agent: address, claimKey },
  });
  console.log(`Agent recorded in ${path}:`);
  console.log(`  Address:    ${address}`);
  console.log(`  Claim key:  ${claimKey}`);
  console.log("Listings seeded from this deployment carry the new claim key after the marketplace restarts.");
}

async function fundAgent(amount: string | undefined): Promise<void> {
  const env = requireEnv();
  const { provider, network, wallet } = await createProtocolFromEnv({ env, role: "main" });
  const agent = await agentAddress(env, provider);
  const funds = BigInt(parseWhole(amount ?? "20", "The amount in ada")) * 1_000_000n;
  await topupOnDevnet(provider, await wallet.getChangeAddress(), "10000");

  // Two outputs: the agent needs a small ada-only UTxO as collateral for
  // `claim`, next to the funds that pay its fees and top-ups.
  const builder = new TxBuilder({ network, provider });
  const built = await builder.build(
    [
      output({ address: agent, value: { lovelace: 5_000_000n } }),
      output({ address: agent, value: { lovelace: funds } }),
    ],
    { payer: wallet },
  );
  await send(built, "Funding");
  await included(provider, built.txHash);
  console.log(`Agent ${agent} funded with 5 ADA (collateral) + ${ada(funds)}.`);
}

async function deploySettings(feeBpsArg: string | undefined): Promise<void> {
  const env = requireEnv();
  const name = deploymentName(env);
  const existing = readDeployment(name);
  if (existing !== undefined && name !== "devnet") {
    throw new Error(
      `Settings are already deployed on ${name} (policy ${existing.settings.policyId}). ` +
        `A new instance would move the escrow to a new address; delete ` +
        `deployments/${name}.json first if that is what you want.`,
    );
  }
  const feeBps = feeBpsArg === undefined ? DEFAULT_FEE_BPS : parseWhole(feeBpsArg, "The fee");
  const { provider, wallet, settings, escrow } = await createProtocolFromEnv({
    env,
    role: "main",
  });
  const treasury = await addressOf(env, provider, "treasury");
  const seller = await addressOf(env, provider, "seller");
  const agent = await addressOf(env, provider, "agent");
  if (treasury === seller) {
    throw new Error("The treasury must not be the seller's address");
  }
  await topupOnDevnet(provider, await wallet.getChangeAddress(), "10000");

  const { built, instance } = await settings.deploy({ feeBps, treasury });
  const deployTx = await send(built, "Settings launch");
  // Recorded as soon as it is submitted: the parameters cannot be derived
  // again once the seed UTxO is spent.
  const contract = escrow(instance.policyId);
  const path = writeDeployment({
    network: name,
    settings: {
      policyId: instance.policyId,
      address: instance.address,
      params: instance.params,
      deployTx,
    },
    escrow: { scriptHash: contract.scriptHash, address: contract.address },
    parties: { seller, agent, claimKey: deserializeAddress(agent).pubKeyHash },
    treasury,
    feeBps,
  });
  await included(provider, deployTx);

  console.log(`Settings deployed on ${name}.`);
  console.log(`  Settings policy id:  ${instance.policyId}`);
  console.log(`  Settings address:    ${instance.address}`);
  console.log(`  Fee:                 ${feeBps} bps`);
  console.log(`  Treasury:            ${treasury}`);
  console.log(`  Escrow script hash:  ${contract.scriptHash}`);
  console.log(`  Escrow address:      ${contract.address}`);
  console.log(`  Recorded in:         ${path}`);
}

async function showSettings(): Promise<void> {
  const env = requireEnv();
  const deployment = requireDeployment(env);
  const { settings } = await createProtocolFromEnv({ env, role: "main" });
  const current = await settings.read(deployment.settings.policyId);
  console.log(`Settings policy id:  ${deployment.settings.policyId}`);
  console.log(`Fee:                 ${current.feeBps} bps`);
  console.log(`Treasury:            ${current.treasury}`);
}

function escrowAddress(): void {
  const deployment = requireDeployment(requireEnv());
  console.log(`Network:             ${deployment.network}`);
  console.log(`Settings policy id:  ${deployment.settings.policyId}`);
  console.log(`Escrow script hash:  ${deployment.escrow.scriptHash}`);
  console.log(`Escrow address:      ${deployment.escrow.address}`);
}

async function lock(
  price: string | undefined,
  maxMinutes: string | undefined,
  listingId = "cli-listing",
): Promise<void> {
  const env = requireEnv();
  const deployment = requireDeployment(env);
  const { provider, escrow } = await createProtocolFromEnv({ env, role: "main" });
  const seller = await addressOf(env, provider, "seller");
  const agent = await addressOf(env, provider, "agent");

  // The session key never leaves this machine: only its public half goes
  // into the datum. It is kept, unprinted, for the `receipt` command.
  const session = generateSessionKey();
  const built = await escrow(deployment.settings.policyId).lock({
    seller,
    claimKey: deserializeAddress(agent).pubKeyHash,
    sessionVk: session.publicKey,
    pricePerMinute: BigInt(parseWhole(price, "The price per minute, in lovelace")),
    maxMinutes: parseWhole(maxMinutes, "The maximum minutes"),
    listingId,
  });
  mkdirSync(SESSIONS_DIR, { recursive: true });
  const path = sessionPath(built.txHash);
  writeFileSync(path, JSON.stringify(session));
  chmodSync(path, 0o600);

  await send(built, "Lock");
  await included(provider, built.txHash);
  console.log(`Escrow locked at ${deployment.escrow.address}.`);
  console.log(`  Seller:       ${seller}`);
  console.log(`  Session key:  ${session.publicKey} (public half)`);
  console.log("Sign a receipt for the minutes used, then claim with it:");
  console.log(`  receipt ${built.txHash} <minutes>`);
}

async function receipt(
  lockTxHash: string | undefined,
  minutesArg: string | undefined,
): Promise<void> {
  const env = requireEnv();
  const deployment = requireDeployment(env);
  const path = sessionPath(lockTxHash ?? "");
  if (!existsSync(path)) {
    throw new Error(`No session key kept for ${lockTxHash}: it was not locked from here`);
  }
  const session = JSON.parse(readFileSync(path, "utf-8")) as SessionKey;
  const minutes = parseWhole(minutesArg, "The minutes");

  const { escrow } = await createProtocolFromEnv({ env, role: "main" });
  const escrowUtxo = await escrow(deployment.settings.policyId).getEscrowUtxo(lockTxHash!);
  if (escrowUtxo === undefined) {
    throw new Error(`No escrow UTxO found in ${lockTxHash} (spent, or not confirmed yet)`);
  }
  const signature = signReceipt(session.secretKey, {
    escrowRef: escrowRefOf(escrowUtxo),
    minutes,
  });
  console.log(`Receipt for ${minutes} minute(s), signed with the session key:`);
  console.log(`  ${signature}`);
  console.log("Claim with it:");
  console.log(`  claim ${lockTxHash} ${minutes} ${signature}`);
}

/** Where the marketplace backend runs; it holds the receipts of browser sessions. */
const backendUrl = () => (process.env.BACKEND_URL ?? "http://localhost:3000").replace(/\/+$/, "");

/** The receipt for the most minutes the backend holds for a session. */
async function latestReceipt(
  lockTxHash: string,
): Promise<{ minutes: number; signature: string }> {
  sessionPath(lockTxHash); // rejects anything that is not a transaction hash
  const url = `${backendUrl()}/api/sessions/${lockTxHash}/receipts/latest`;
  const response = await fetch(url).catch(() => {
    throw new Error(`The backend at ${backendUrl()} is not reachable (set BACKEND_URL)`);
  });
  if (response.status === 404) {
    throw new Error(`The backend holds no receipt for ${lockTxHash}: nothing to claim`);
  }
  if (!response.ok) throw new Error(`The backend answered ${response.status} for ${url}`);
  const { minutes, signature } = (await response.json()) as {
    minutes: number;
    signature: string;
  };
  console.log(`Latest receipt in the backend: ${minutes} minute(s).`);
  return { minutes, signature };
}

async function claim(
  lockTxHash: string | undefined,
  minutesArg: string | undefined,
  signature: string | undefined,
): Promise<void> {
  const env = requireEnv();
  const deployment = requireDeployment(env);
  if (lockTxHash === undefined || (minutesArg === undefined) !== (signature === undefined)) {
    throw new Error("usage: claim <lockTxHash> [<minutes> <signature>]");
  }
  // Without a receipt on the command line, settle with the latest one the
  // buyer's browser sent to the backend.
  const latest = signature === undefined ? await latestReceipt(lockTxHash) : undefined;
  const minutes = latest?.minutes ?? parseWhole(minutesArg, "The minutes");
  signature = latest?.signature ?? signature!;
  const { provider, network } = await connect(env);
  // Only the key named in the datum can claim: account 3 of the mnemonic, or
  // the agent's own key when its .env.local is on this machine.
  const wallets = [await createRoleWallet(env, provider, "agent")];
  const own = loadEnv(["../agent/.env.local"], "AGENT_MNEMONIC");
  if (own.ok) wallets.push(await createWallet(own.env, provider));
  const contractOf = (wallet: (typeof wallets)[number]) =>
    new EscrowContract({ provider, network, wallet, settingsPolicyId: deployment.settings.policyId });
  const reader = contractOf(wallets[0]);
  const escrowUtxo = await reader.getEscrowUtxo(lockTxHash);
  if (escrowUtxo === undefined) {
    throw new Error(`No escrow UTxO found in ${lockTxHash} (spent, or not confirmed yet)`);
  }
  const { claimKey } = reader.readDatum(escrowUtxo);
  let claimer: (typeof wallets)[number] | undefined;
  for (const wallet of wallets) {
    if (claimKeyOf(await wallet.getChangeAddress()) === claimKey) claimer = wallet;
  }
  if (claimer === undefined) {
    throw new Error(
      `This escrow can only be claimed with the key ${claimKey}, which is not on this machine ` +
        "(neither account 3 of MNEMONIC nor AGENT_MNEMONIC in ../agent/.env.local)",
    );
  }
  const contract = contractOf(claimer);

  const built = await contract.claim({ escrowUtxo, minutes, signature });
  await send(built, "Claim");
  await included(provider, built.txHash);
  console.log(`Session closed at ${minutes} minute(s). Paid by this transaction:`);
  for (const paid of built.outputs) {
    // Labelled outputs are the payouts; the unlabelled one is the agent's change.
    if (paid.label === undefined) continue;
    const utxo = toMeshUtxo(paid);
    console.log(`  ${paid.label.padEnd(9)} ${ada(lovelaceOf(utxo))}  ${utxo.output.address}`);
  }
}

async function refund(lockTxHash: string | undefined): Promise<void> {
  const env = requireEnv();
  const deployment = requireDeployment(env);
  if (lockTxHash === undefined) throw new Error("usage: refund <lockTxHash>");
  const { provider, escrow } = await createProtocolFromEnv({ env, role: "main" });
  const contract = escrow(deployment.settings.policyId);
  const escrowUtxo = await contract.getEscrowUtxo(lockTxHash);
  if (escrowUtxo === undefined) {
    throw new Error(`No escrow UTxO found in ${lockTxHash} (spent, or not confirmed yet)`);
  }
  const { deadline, buyer } = contract.readDatum(escrowUtxo);
  if (Date.now() <= deadline) {
    throw new Error(
      `A refund is only possible after the deadline, ${new Date(deadline).toISOString()}`,
    );
  }
  const built = await contract.refund(escrowUtxo);
  await send(built, "Refund");
  await included(provider, built.txHash);
  console.log(`${ada(lovelaceOf(escrowUtxo))} returned to the buyer ${buyer}.`);
}

/** Run an escrow command. Returns false when `command` is not one of them. */
export async function runEscrowCommand(command: string, args: string[]): Promise<boolean> {
  switch (command) {
    case "accounts":
      await accounts();
      return true;
    case "fund-agent":
      await fundAgent(args[0]);
      return true;
    case "set-agent":
      setAgent(args[0]);
      return true;
    case "deploy-settings":
      await deploySettings(args[0]);
      return true;
    case "settings":
      await showSettings();
      return true;
    case "escrow-address":
      escrowAddress();
      return true;
    case "lock":
      await lock(args[0], args[1], args[2]);
      return true;
    case "receipt":
      await receipt(args[0], args[1]);
      return true;
    case "claim":
      await claim(args[0], args[1], args[2]);
      return true;
    case "refund":
      await refund(args[0]);
      return true;
    default:
      return false;
  }
}
