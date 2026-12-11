import { existsSync, readFileSync } from "node:fs";

import { claimKeyOf, hasBundledBlueprint, lovelaceOf, signAgentReport } from "kodesal-off-chain";
import {
  createProtocolFromEnv,
  deploymentName,
  loadEnv,
  type Deployment,
} from "kodesal-off-chain/node";

import { Agent } from "./agent.js";
import { HttpBackend } from "./backend.js";
import type { Escrow } from "./checks.js";
import { agentSettings } from "./config.js";
import { SunshineApi } from "./sunshine.js";

// The Cafe Agent: runs on the seller's machine, next to Sunshine.
//
//   npm start          serve: watch for escrows, pair buyers, claim
//   npm start check    show what the agent would run with, and whether the
//                      backend and Sunshine answer; changes nothing
//
// Settings come from .env.local (see .env.example) and the shared ../.env.

const ADA = 1_000_000n;
const ada = (lovelace: bigint) => `${(Number(lovelace) / 1e6).toFixed(6)} ADA`;

async function setUp() {
  if (!hasBundledBlueprint()) {
    throw new Error("The off-chain library was built without a blueprint. Run `just build` at the top level.");
  }
  const env = loadEnv(["../.env", ".env.local"]);
  const own = agentSettings();
  const problems = [
    ...(env.ok ? [] : env.missing.map((name) => `${name} is not set`)),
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
  const secrets = [process.env.DEMETER_API_KEY, settings.sunshine.password]
    .map((secret) => secret?.trim() ?? "")
    .filter((secret) => secret.length >= 4);
  const scrub = (text: string) => secrets.reduce((clean, secret) => clean.split(secret).join("[hidden]"), text);
  const log = (line: string) => console.log(`${new Date().toISOString()}  ${scrub(line)}`);

  const { wallet, escrow } = await createProtocolFromEnv({ env: env.env, role: "agent" });
  const contract = escrow(deployment.settings.policyId);
  const address = await wallet.getChangeAddress();
  const claimKey = claimKeyOf(address);
  const seller = settings.seller ?? deployment.parties.seller;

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
  say("Stream host", settings.streamHost);
  say("Receipts", `every ${settings.timing.intervalMs / 1000} s, ${settings.timing.toleranceMs / 1000} s tolerance`);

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
    await attempt("Sunshine", async () => {
      const sunshine = new SunshineApi(settings.sunshine);
      const version = await sunshine.version();
      const clients = await sunshine.clients();
      return `${settings.sunshine.url}, version ${version}, ${clients.length} paired client(s)`;
    }),
  ];
  if (results.includes(false)) process.exitCode = 1;
}

async function serve({ settings, name, log, wallet, contract, address, claimKey, seller }: Setup) {
  const sunshine = new SunshineApi(settings.sunshine);
  log(`Cafe Agent on ${name}: claim key ${claimKey}, escrow address ${contract.address}`);
  log(`Backend ${settings.backendUrl}; Sunshine ${settings.sunshine.url}; buyers connect to ${settings.streamHost}`);
  try {
    log(`Sunshine version ${await sunshine.version()}`);
  } catch (error) {
    log(`${(error as Error).message}. Sessions will be accepted, but nobody can be paired until it answers.`);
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
    sunshine,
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

const command = process.argv[2] ?? "serve";
try {
  if (command !== "serve" && command !== "check") {
    throw new Error("usage: npm start [check]");
  }
  const setup = await setUp();
  await (command === "check" ? check(setup) : serve(setup));
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
