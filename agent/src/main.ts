import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";

import { config as loadDotenv } from "dotenv";

import {
  claimKeyOf,
  EscrowContract,
  hasBundledBlueprint,
  lovelaceOf,
  signAgentReport,
} from "kodesal-off-chain";
import {
  connect,
  createWallet,
  deploymentName,
  isNetwork,
  loadEnv,
  newWalletKey,
  type Deployment,
} from "kodesal-off-chain/node";

import { MoonlightApp, type BuyerAccess } from "./access.js";
import { Agent } from "./agent.js";
import { HttpBackend } from "./backend.js";
import type { Escrow } from "./checks.js";
import { agentSettings } from "./config.js";
import { withAgentKey } from "./keyfile.js";
import { MoonlightWeb } from "./moonlightweb.js";
import { SunshineApi } from "./sunshine.js";

// The Cafe Agent: runs on the seller's machine, next to Sunshine (and, when
// buyers play in the browser, MoonlightWeb).
//
//   npm start          serve: watch for escrows, let buyers in, claim
//   npm start check    show what the agent would run with, and whether the
//                      backend and the streaming software answer; changes
//                      nothing
//   npm start keygen   generate the agent's own key into .env.local
//
// Settings come from .env.local (see .env.example) and the shared ../.env.
// The key is the agent's alone (AGENT_MNEMONIC): it signs claims and reports,
// and holds only the few ADA that claims cost.

const ADA = 1_000_000n;
const ada = (lovelace: bigint) => `${(Number(lovelace) / 1e6).toFixed(6)} ADA`;

async function setUp() {
  if (!hasBundledBlueprint()) {
    throw new Error("The off-chain library was built without a blueprint. Run `just build` at the top level.");
  }
  const env = loadEnv(["../.env", ".env.local"], "AGENT_MNEMONIC");
  const own = agentSettings();
  const problems = [
    ...(env.ok
      ? []
      : env.missing.map((name) =>
          name === "AGENT_MNEMONIC" ? `${name} is not set: run \`just agent keygen\`` : `${name} is not set`,
        )),
    ...(own.ok ? [] : own.problems),
  ];
  if (!env.ok || !own.ok) {
    throw new Error(`agent/.env.local is incomplete (see .env.example):\n  ${problems.join("\n  ")}`);
  }
  const { settings } = own;

  const name = deploymentName(env.env);
  const path = `${process.env.DEPLOYMENTS_DIR?.trim() || "../off-chain/deployments"}/${name}.json`;
  if (!existsSync(path)) throw new Error(`The protocol is not deployed on ${name}: ${path} is missing`);
  const deployment = JSON.parse(readFileSync(path, "utf-8")) as Deployment;

  // Provider errors can quote the request URL, which holds the provider key.
  const secrets = [process.env.DEMETER_API_KEY, settings.sunshine.password, process.env.AGENT_MNEMONIC]
    .map((secret) => secret?.trim() ?? "")
    .filter((secret) => secret.length >= 4);
  const scrub = (text: string) => secrets.reduce((clean, secret) => clean.split(secret).join("[hidden]"), text);
  const log = (line: string) => console.log(`${new Date().toISOString()}  ${scrub(line)}`);

  const { provider, network } = await connect(env.env);
  const wallet = await createWallet(env.env, provider);
  const contract = new EscrowContract({
    provider,
    network,
    wallet,
    settingsPolicyId: deployment.settings.policyId,
  });
  const address = await wallet.getChangeAddress();
  const claimKey = claimKeyOf(address);
  const seller = settings.seller ?? deployment.parties.seller;
  if (deployment.parties.claimKey !== claimKey) {
    log(
      `Note: ${path} records another agent (claim key ${deployment.parties.claimKey}). ` +
        `Listings seeded from it are not this agent's until \`escrow set-agent ${address}\` is run in off-chain/.`,
    );
  }

  return { settings, name, log, scrub, wallet, contract, address, claimKey, seller };
}

type Setup = Awaited<ReturnType<typeof setUp>>;

/** Say what the agent runs with and whether its neighbours answer. */
async function check({ settings, name, wallet, contract, address, claimKey, seller, scrub }: Setup) {
  const say = (label: string, value: string) => console.log(`${label.padEnd(16)}${scrub(value)}`);
  const attempt = async (label: string, run: () => Promise<string>) => {
    try {
      say(label, await run());
      return true;
    } catch (error) {
      say(label, `FAILED: ${(error as Error).message}`);
      return false;
    }
  };

  say("Network", name);
  say("Escrow address", contract.address);
  say("Agent address", address);
  say("Claim key", claimKey);
  say("Seller address", seller);
  if (settings.buyerAccess === "moonlight") {
    say("Buyers use", `the Moonlight app, adding the host ${settings.streamHost}`);
  } else {
    say("Buyers use", `a browser, at ${settings.moonlightWeb.publicUrl ?? "the address MoonlightWeb puts in its links"}`);
  }
  say(
    "Receipts",
    `every ${settings.timing.intervalMs / 1000} s from the buyer's arrival, ${settings.timing.toleranceMs / 1000} s tolerance; ` +
      `${settings.timing.pairingMs / 1000} s to arrive`,
  );

  const results = [
    await attempt("Agent wallet", async () => {
      const balance = (await wallet.getUtxos()).reduce((sum, utxo) => sum + lovelaceOf(utxo), 0n);
      return balance < 5n * ADA
        ? `${ada(balance)}: too little to claim with; send it at least 5 ADA`
        : ada(balance);
    }),
    await attempt("Escrows", async () => {
      const mine = (await contract.getEscrowUtxos()).filter((utxo) => {
        try {
          return contract.readDatum(utxo).claimKey === claimKey;
        } catch {
          return false;
        }
      });
      return `${mine.length} locked for this agent right now`;
    }),
    await attempt(`Backend`, async () => {
      const response = await fetch(`${settings.backendUrl}/api/listings`, { signal: AbortSignal.timeout(10_000) });
      if (!response.ok) throw new Error(`${settings.backendUrl} answered ${response.status}`);
      const { listings } = (await response.json()) as { listings?: { id: string; claimKey: string; seller: string }[] };
      const mine = (listings ?? []).filter((one) => one.claimKey === claimKey && one.seller === seller);
      return `${settings.backendUrl}, listings of this agent: ${mine.map((one) => one.id).join(", ") || "none"}`;
    }),
    settings.buyerAccess === "moonlight"
      ? await attempt("Sunshine", async () => {
          const sunshine = new SunshineApi(settings.sunshine);
          const version = await sunshine.version();
          const clients = await sunshine.clients();
          return `${settings.sunshine.url}, version ${version}, ${clients.length} paired client(s)`;
        })
      : await attempt("MoonlightWeb", async () => {
          const moonlightWeb = new MoonlightWeb(settings.moonlightWeb);
          const version = await moonlightWeb.version();
          const { host, app } = await moonlightWeb.target();
          const busy = (await moonlightWeb.joined()) ? "; a guest is streaming right now" : "";
          return `${settings.moonlightWeb.url}, version ${version}, buyers get "${app.name}" on host "${host.name}"${busy}`;
        }),
  ];
  if (results.includes(false)) process.exitCode = 1;
}

async function serve({ settings, name, log, wallet, contract, address, claimKey, seller }: Setup) {
  const access: BuyerAccess =
    settings.buyerAccess === "moonlight"
      ? new MoonlightApp(new SunshineApi(settings.sunshine))
      : new MoonlightWeb(settings.moonlightWeb);
  log(`Cafe Agent on ${name}: claim key ${claimKey}, escrow address ${contract.address}`);
  log(
    settings.buyerAccess === "moonlight"
      ? `Backend ${settings.backendUrl}; Sunshine ${settings.sunshine.url}; buyers add ${settings.streamHost} in Moonlight`
      : `Backend ${settings.backendUrl}; MoonlightWeb ${settings.moonlightWeb.url}; buyers play in the browser`,
  );
  const software = settings.buyerAccess === "moonlight" ? "Sunshine" : "MoonlightWeb";
  try {
    log(`${software} version ${await access.version()}`);
  } catch (error) {
    log(`${(error as Error).message}. Sessions will be accepted, but nobody gets in until it answers.`);
  }

  // The UTxOs behind the escrows of the latest look at the chain.
  type EscrowUtxo = Awaited<ReturnType<typeof contract.getEscrowUtxos>>[number];
  let utxos = new Map<string, EscrowUtxo>();
  const agent = new Agent({
    chain: {
      async escrows() {
        const found = new Map<string, Escrow>();
        const seen = new Map<string, EscrowUtxo>();
        for (const utxo of await contract.getEscrowUtxos()) {
          const lockTxHash = utxo.input.txHash;
          if (found.has(lockTxHash)) continue;
          try {
            found.set(lockTxHash, {
              lockTxHash,
              outputIndex: utxo.input.outputIndex,
              lovelace: lovelaceOf(utxo),
              onlyAda: utxo.output.amount.every((asset) => asset.unit === "lovelace"),
              datum: contract.readDatum(utxo),
            });
            seen.set(lockTxHash, utxo);
          } catch {
            // Anyone can send anything to the escrow address; not an escrow.
          }
        }
        utxos = seen;
        return [...found.values()];
      },
      async claim(escrow, receipt) {
        const escrowUtxo = utxos.get(escrow.lockTxHash);
        if (escrowUtxo === undefined) throw new Error("the escrow is no longer on-chain");
        const built = await contract.claim({ escrowUtxo, ...receipt });
        await built.sign();
        await built.submit();
        return built.txHash;
      },
    },
    backend: new HttpBackend(settings.backendUrl),
    access,
    sign: (report) => signAgentReport(wallet, address, report),
    own: { claimKey, seller, streamHost: settings.streamHost },
    timing: settings.timing,
    now: Date.now,
    log,
  });

  let stopping = false;
  let wake = () => {};
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      stopping = true;
      wake();
    });
  }
  while (!stopping) {
    try {
      await agent.tick();
    } catch (error) {
      log((error as Error).message || "The chain could not be read");
    }
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, settings.pollMs);
      wake = () => {
        clearTimeout(timer);
        resolve();
      };
    });
  }
  log("Stopped. A running session is picked up again on the next start.");
}

/**
 * Generate the agent's key and keep it in .env.local. Prints what is public
 * about it, the address and the key hash, and never the mnemonic.
 */
async function keygen() {
  const FILE = ".env.local";
  loadDotenv({ path: "../.env", override: false });
  const network = process.env.CARDANO_NETWORK?.trim() || "preprod";
  if (!isNetwork(network)) throw new Error(`CARDANO_NETWORK in ../.env is "${network}"`);

  const key = await newWalletKey(network);
  const content = withAgentKey(
    existsSync(FILE) ? readFileSync(FILE, "utf-8") : undefined,
    readFileSync(".env.example", "utf-8"),
    key.mnemonic.join(" "),
  );
  if (content === undefined) {
    throw new Error(
      `agent/${FILE} already holds an agent key, and it is not replaced: escrows locked for it could ` +
        "no longer be claimed. `just agent check` shows its address. To start over, move the file away first.",
    );
  }
  writeFileSync(FILE, content, { mode: 0o600 });
  chmodSync(FILE, 0o600);

  console.log(`A new agent key is in agent/${FILE} (AGENT_MNEMONIC). Keep that file private and backed up.`);
  console.log(`  Network:    ${network}`);
  console.log(`  Address:    ${key.address}`);
  console.log(`  Claim key:  ${key.keyHash}`);
  console.log("Next, in the project's top directory:");
  console.log(`  just -f off-chain/Justfile escrow set-agent ${key.address}   # listings name this key`);
  console.log("  just -f off-chain/Justfile escrow fund-agent                 # ADA for fees and collateral");
}

const command = process.argv[2] ?? "serve";
try {
  if (command === "keygen") {
    await keygen();
  } else if (command === "serve" || command === "check") {
    const setup = await setUp();
    await (command === "check" ? check(setup) : serve(setup));
  } else {
    throw new Error("usage: npm start [check | keygen]");
  }
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
