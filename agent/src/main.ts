import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";

import { config as loadDotenv } from "dotenv";

import {
  claimKeyOf,
  EscrowContract,
  hasBundledBlueprint,
  lovelaceOf,
  signAgentReport,
  signListingNote,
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
import { agentSettings, type AgentSettings } from "./config.js";
import { detectMachine, realSystem } from "./detect.js";
import { chooseDisplay, windowsDisplaySystem, withDisplayMatch } from "./display.js";
import { fileSection, GameLauncher, SellerGames, type SteamState } from "./games.js";
import { firstSettings, withAgentKey, withBackendUrl } from "./keyfile.js";
import { addressLovelace, fileState, ListingPublisher } from "./listing.js";
import { chooseApp, MoonlightWeb } from "./moonlightweb.js";
import { qrBitmap } from "./qr.js";
import { usualSteamDirs } from "./steam.js";
import { SteamSignOut, windowsSteamSystem, withSteamSignOut } from "./steamlogin.js";
import { SteamReadiness, windowsReadySystem } from "./steamready.js";
import { SunshineApi } from "./sunshine.js";

// The Cafe Agent: runs on the seller's machine, next to Sunshine (and, when
// buyers play in the browser, MoonlightWeb).
//
//   npm start          serve: watch for escrows, let buyers in, claim
//   npm start check    show what the agent would run with, and whether the
//                      backend and the streaming software answer; changes
//                      nothing
//   npm start keygen   generate the agent's own key into .env.local
//   npm start init     first set-up: a new key and a settings file, filled
//                      from the environment (what setup-seller.ps1 runs)
//   npm start onboard  publish the listing and print the link that makes
//                      whoever opens it the seller, while there is none
//   npm start apps     take the Steam games installed now as the seller's
//                      list, and show the apps MoonlightWeb offers on this
//                      machine
//
// Settings come from .env.local (see .env.example) and the shared ../.env.
// The key is the agent's alone (AGENT_MNEMONIC): it signs claims, reports and
// the listing, and holds only the few ADA that claims cost. Which seller the
// agent serves it learns through the onboarding link and keeps in its state
// file (see listing.ts).

const ADA = 1_000_000n;
const HEARTBEAT_MS = 30_000;
const DESCRIBE_MS = 10 * 60_000;
const ada = (lovelace: bigint) => `${(Number(lovelace) / 1e6).toFixed(6)} ADA`;

async function setUp() {
  if (!hasBundledBlueprint()) {
    throw new Error("The off-chain library was built without a blueprint. Run `just build` at the top level.");
  }
  // Without a provider key of its own (DEMETER_API_KEY) the agent reads the
  // chain, and submits, through the marketplace backend's /api/chain.
  const files = ["../.env", ".env.local"];
  for (const file of files) if (existsSync(file)) loadDotenv({ path: file, override: false });
  const backendChain = `${(process.env.BACKEND_URL ?? "").trim().replace(/\/+$/, "")}/api/chain`;
  const env = loadEnv(files, "AGENT_MNEMONIC", /^https?:\/\//.test(backendChain) ? backendChain : undefined);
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

  const get = (provider as { get?(path: string): Promise<unknown> }).get?.bind(provider);
  const backend = new HttpBackend(settings.backendUrl, (note) => signListingNote(wallet, address, note));
  // Steam only: buyers are offered the seller's games and nothing a buyer added.
  const sellerGames = settings.steamOnly === undefined ? undefined : sellerGamesOf(settings.listing.steamDir, settings.stateFile, log);
  const detect = async () => {
    const machine = await detectMachine(realSystem, settings.listing);
    return sellerGames === undefined ? machine : { ...machine, games: sellerGames.offered(machine.games), steamOnly: true };
  };
  // A Steam-only machine is offered only while Steam is ready in the account that plays.
  const readiness =
    settings.steamOnly === undefined ? undefined : new SteamReadiness(windowsReadySystem, steamDir(settings), log);
  const publisher = new ListingPublisher({
    backend,
    sign: (note) => signListingNote(wallet, address, note),
    detect,
    balance: async () => (get === undefined ? undefined : addressLovelace(get, address)),
    notReady: readiness && (() => readiness.notReady()),
    state: fileState(settings.stateFile),
    address,
    marketUrl: settings.marketUrl,
    now: Date.now,
    log,
  });

  return { settings, name, log, scrub, wallet, contract, address, claimKey, backend, detect, publisher, sellerGames, readiness };
}

type Setup = Awaited<ReturnType<typeof setUp>>;

/** Say what the agent runs with and whether its neighbours answer. */
async function check({ settings, name, wallet, contract, address, claimKey, detect, publisher, scrub }: Setup) {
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
  say(
    "Chain",
    process.env.INDEXER_URL?.trim()
      ? "read from the local devnet"
      : process.env.DEMETER_API_KEY?.trim()
        ? "read through Demeter, with this agent's own key"
        : `read through the marketplace backend, ${settings.backendUrl}/api/chain`,
  );
  say("Seller", publisher.seller() ?? "none yet: `npm start onboard` prints the link that binds one");
  say("Buyers use", await buyersUse(settings));
  say(
    "Receipts",
    `every ${settings.timing.intervalMs / 1000} s from the buyer's arrival, ${settings.timing.toleranceMs / 1000} s tolerance; ` +
      `${settings.timing.pairingMs / 1000} s to arrive`,
  );

  const results = [
    await attempt("This machine", async () => {
      const machine = await detect();
      return (
        `${machine.gpu}, ${machine.vramGb} GB; ${machine.cpu}; ${machine.ramGb} GB memory; ${machine.os}; ` +
        `${machine.city}, ${machine.country}; ${machine.games.length} Steam game(s)` +
        (machine.games.length > 0 ? `: ${machine.games.map((game) => game.name).join(", ")}` : "")
      );
    }),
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
      const { listings } = (await response.json()) as { listings?: { id: string; claimKey: string }[] };
      const mine = (listings ?? []).filter((one) => one.claimKey === claimKey);
      return `${settings.backendUrl}, on offer from this agent: ${mine.map((one) => one.id).join(", ") || "nothing yet"}`;
    }),
    settings.buyerAccess === "moonlight"
      ? await attempt("Sunshine", async () => {
          const sunshine = new SunshineApi(settings.sunshine);
          const version = await sunshine.version();
          const clients = await sunshine.clients();
          return `${settings.sunshine.url}, version ${version}, ${clients.length} paired client(s)`;
        })
      : await attempt("MoonlightWeb", async () => {
          const moonlightWeb = new MoonlightWeb({ ...settings.moonlightWeb, never: settings.steamOnly && STEAM_APP });
          const version = await moonlightWeb.version();
          const { host, app, why } = await moonlightWeb.target();
          const busy = (await moonlightWeb.joined()) ? "; a guest is streaming right now" : "";
          const steam = settings.steamOnly ? "; Steam only: Steam is all that display shows" : "";
          return `${settings.moonlightWeb.url}, version ${version}, host "${host.name}": buyers get "${app.name}"${why}${steam}${busy}`;
        }),
    settings.display === undefined
      ? await attempt("Display", async () => "keeps its mode for every buyer (DISPLAY_TASK is not set)")
      : await attempt("Display", async () => {
          const found = chooseDisplay(await windowsDisplaySystem(settings.display!).displays());
          if ("problem" in found) throw new Error(found.problem);
          const { display } = found;
          const sizes = [...new Set(display.modes.map((mode) => `${mode.width}x${mode.height}`))];
          return (
            `${display.device} on ${display.card}${display.primary ? ", Windows' main display" : ", NOT Windows' main display"}, ` +
            `now ${display.current.width}x${display.current.height} @ ${display.current.hz} Hz; ` +
            `follows each buyer's screen, ${settings.display!.maxLines} lines at most, among the ${sizes.length} sizes it lists: ${sizes.join(", ")}`
          );
        }),
  ];
  if (results.includes(false)) process.exitCode = 1;
}

/** Where buyers reach this machine, as `check` says it. */
async function buyersUse(settings: AgentSettings): Promise<string> {
  if (settings.buyerAccess === "moonlight") return `the Moonlight app, adding the host ${settings.streamHost}`;
  const fallback = settings.moonlightWeb.publicUrl;
  const otherwise = fallback
    ? `${fallback} (PUBLIC_PLAY_URL: MoonlightWeb's own page on this PC)`
    : "the address MoonlightWeb puts in its links, this PC's own network only";
  try {
    const address = await new MoonlightWeb(settings.moonlightWeb).publicAddress();
    if (address === undefined) return `${otherwise}; MoonlightWeb's "Internet access" is off, so it has no public address`;
    return `${address.url} (public, no Tailscale)${address.online ? "" : "; its line to that address is down right now"}`;
  } catch {
    return `${otherwise}; MoonlightWeb did not say whether it has a public address`;
  }
}

/**
 * MoonlightWeb's own Steam app, which a Steam-only machine never streams: it
 * does not show the Steam the account runs as its shell. Buyers get the
 * display on the graphics card there as everywhere.
 */
const STEAM_APP = "Steam Big Picture";

/** Where Steam is installed: STEAM_DIR, else the first usual place that exists. */
function steamDir(settings: AgentSettings): string {
  const usual = usualSteamDirs();
  return settings.listing.steamDir ?? usual.find((dir) => existsSync(dir)) ?? usual[0]!;
}

/** The seller's Steam games on this machine, kept under "steam" in the agent's state file. */
function sellerGamesOf(steamDir: string | undefined, stateFile: string, log: (line: string) => void): SellerGames {
  return new SellerGames({
    steamDirs: [...new Set([steamDir, ...usualSteamDirs()].filter((dir): dir is string => dir !== undefined))],
    store: fileSection<SteamState>(stateFile, "steam"),
    log,
  });
}

async function serve({ settings, name, log, wallet, contract, address, claimKey, backend, publisher, sellerGames, readiness }: Setup) {
  const reached: BuyerAccess =
    settings.buyerAccess === "moonlight"
      ? new MoonlightApp(new SunshineApi(settings.sunshine))
      : new MoonlightWeb({ ...settings.moonlightWeb, never: settings.steamOnly && STEAM_APP, log });
  // The display is set for the buyer before their invitation is made, and
  // put back once their stream is stopped; Steam is signed out after that.
  const helper = settings.display === undefined ? undefined : windowsDisplaySystem(settings.display);
  const matched =
    helper === undefined
      ? reached
      : withDisplayMatch(reached, helper, {
          log,
          steamOnly: settings.steamOnly !== undefined,
          maxLines: settings.display!.maxLines,
        });
  const steam =
    settings.steamOnly === undefined
      ? undefined
      : new SteamSignOut(windowsSteamSystem, { ...settings.steamOnly, steamDir: steamDir(settings) });
  const access = steam === undefined ? matched : withSteamSignOut(matched, steam, sellerGames, log);
  // The game a buyer picked is started in the session of the account that
  // plays, by the helper that also sets the display there.
  const launcher =
    steam === undefined || sellerGames === undefined || helper === undefined
      ? undefined
      : new GameLauncher({
          games: () => sellerGames.games(),
          signedIn: () => steam.activeUser(),
          launch: (appId) => helper.launch(appId),
          launched: () => sellerGames.launched(),
          started: (session) => sellerGames.started(session),
          log,
        });
  if (settings.steamOnly) {
    log(
      "Steam only: buyers get the display on the graphics card, which shows nothing but Steam, are signed out of Steam " +
        "when their session ends, and leave no game behind that was not installed before.",
    );
    // Not while a buyer's downloads may still be there: see SellerGames.refresh.
    sellerGames?.refresh();
    if (sellerGames?.list() === undefined) {
      log(
        "Steam: no seller's list of games is recorded" +
          (sellerGames?.owed() ? " and a buyer was on this PC" : " (no Steam was found, or a library cannot be read)") +
          ". No rental is accepted until there is one.",
      );
    }
    if (launcher === undefined) log("A game a buyer picks is not started for them: DISPLAY_TASK is not set.");
  }
  log(
    settings.display === undefined
      ? "The display keeps its mode for every buyer (DISPLAY_TASK is not set)."
      : `The display on the graphics card is put in the mode nearest to each buyer's screen, ${settings.display.maxLines} lines at most (task "${settings.display.task}").`,
  );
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
  let retriedAt = 0;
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
    backend,
    access,
    sign: (report) => signAgentReport(wallet, address, report),
    own: {
      claimKey,
      // Read anew for every escrow: the seller is bound while the agent runs.
      get seller() {
        return publisher.seller() ?? "";
      },
      streamHost: settings.streamHost,
    },
    timing: settings.timing,
    now: Date.now,
    log,
    games: launcher,
    ready: readiness && (() => readiness.notReady()),
    // Without a seller's list nobody could tell what a buyer brought.
    unfit:
      sellerGames === undefined
        ? undefined
        : () => (sellerGames.list() === undefined ? "no list of the seller's Steam games is recorded on this machine" : undefined),
    // With nobody on the machine: try again to remove what an earlier buyer
    // left in Steam's libraries, with Steam closed for it and once a minute
    // at most, then add what is installed to the seller's list. Nothing is
    // added while a removal is still owed.
    idle:
      sellerGames === undefined
        ? undefined
        : async () => {
            if (sellerGames.owed() && sellerGames.list() !== undefined && Date.now() - retriedAt >= 60_000) {
              retriedAt = Date.now();
              if (steam === undefined) await sellerGames.clean();
              else await steam.run(() => sellerGames.clean(), true);
            }
            sellerGames.refresh();
          },
    cleanStart: true,
  });

  let stopping = false;
  let wake = () => {};
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      stopping = true;
      wake();
    });
  }

  // The listing: described now and every ten minutes (games come and go),
  // with a heartbeat every 30 seconds in between. On its own timer, so that
  // a slow look at the chain does not make the machine look offline.
  let described = 0;
  let linkShown: string | undefined;
  let publishing = false;
  const publish = async () => {
    if (publishing) return;
    publishing = true;
    try {
      if (Date.now() - described >= DESCRIBE_MS) {
        await publisher.describe();
        described = Date.now();
      }
      // After a description too: only the heartbeat says whether the machine is still starting up.
      await publisher.beat();
      const link = publisher.onboardingLink();
      if (link !== undefined && link !== linkShown) {
        linkShown = link;
        log("This machine has no seller yet. To become its seller, open this link (it works once, within 24 hours):");
        log(`  ${link}`);
      }
    } catch (error) {
      log(`Listing: ${(error as Error).message}`);
    } finally {
      publishing = false;
    }
  };
  await publish();
  const heartbeat = setInterval(() => void publish(), HEARTBEAT_MS);

  let waiting = false;
  while (!stopping) {
    if (publisher.seller() === undefined) {
      // Nothing can be locked for a listing without a seller, so the chain is left alone.
      if (!waiting) log("Waiting for a seller before any escrow is served.");
      waiting = true;
    } else {
      waiting = false;
      try {
        await agent.tick();
      } catch (error) {
        log((error as Error).message || "The chain could not be read");
      }
    }
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, settings.pollMs);
      wake = () => {
        clearTimeout(timer);
        resolve();
      };
    });
  }
  clearInterval(heartbeat);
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
  console.log("Next: `npm start onboard` prints the link of the seller page, where the agent is funded and priced.");
}

/** Publish the listing and say how its seller is, or gets, bound. */
async function onboard({ publisher }: Setup) {
  // Asked for by hand: the link printed is a new one, with its whole day ahead.
  await publisher.describe(true);
  const link = publisher.onboardingLink();
  if (link !== undefined) {
    console.log("This machine has no seller yet. To become its seller, open this link (it works once, within 24 hours):");
    console.log(`  ${link}`);
    // The setup wizard shows the link as a QR code too, for a wallet on
    // another device. It is as secret as the link: the setup puts it where
    // only administrators can read it, and the wizard deletes it once shown.
    const qrFile = process.env.ONBOARD_QR;
    if (qrFile) writeFileSync(qrFile, qrBitmap(link), { mode: 0o600 });
  } else if (publisher.seller() !== undefined) {
    console.log(`This machine's seller is ${publisher.seller()}.`);
    console.log("To hand it to another wallet, stop the agent, move its state file away and run this again.");
  } else {
    console.log("The marketplace names a seller this agent did not bind. Nothing is served for them.");
  }
}

/**
 * Take the Steam games installed right now as the seller's list: what buyers
 * can pick from, and what is kept when a session ends. Then the apps
 * MoonlightWeb offers on this machine, one name per line: what
 * MOONLIGHTWEB_APP can be set to. Needs only MOONLIGHTWEB_URL (and _HOST).
 */
async function apps() {
  loadDotenv({ path: ".env.local", override: false });
  const games = sellerGamesOf(
    process.env.STEAM_DIR?.trim() || undefined,
    process.env.AGENT_STATE_FILE?.trim() || ".agent-state.json",
    () => undefined,
  );
  const list = games.record();
  if (list === undefined) {
    console.log("Steam: no library was found on this machine, so the seller's list of games is left as it is.");
  } else {
    const named = games.games();
    console.log(
      `Steam: the seller's list is now ${list.apps.length} installed app(s) in ${list.libraries.length} library folder(s). ` +
        "Whatever else a buyer installs is removed when their session ends.",
    );
    console.log(`Buyers can pick among ${named.length} game(s)${named.length > 0 ? `: ${named.map((game) => game.name).join(", ")}` : ""}.`);
    console.log("Run this only while no buyer is on the machine: what a buyer has installed by now would be kept.");
  }
  const moonlightWeb = new MoonlightWeb({
    url: process.env.MOONLIGHTWEB_URL?.trim() || "https://localhost",
    host: process.env.MOONLIGHTWEB_HOST?.trim() || undefined,
  });
  const { apps: offered } = await moonlightWeb.apps();
  for (const app of offered) console.log(app.device?.gpu ? `${app.name}  (${app.device.gpu})` : app.name);
  const choice = chooseApp(offered, process.env.MOONLIGHTWEB_APP?.trim() || undefined);
  console.log("problem" in choice ? `No app to invite buyers to: ${choice.problem}` : `Buyers get "${choice.app.name}"${choice.why}.`);
}

/**
 * First set-up on a machine: generate the agent's key and write .env.local
 * from the example, with the settings found in the environment
 * (DEMETER_API_KEY, BACKEND_URL, PUBLIC_PLAY_URL, MOONLIGHTWEB_...). When
 * the file exists it holds the agent's only key and stays as it is, but for
 * one line: BACKEND_URL follows the environment, so that a machine can be
 * pointed at a marketplace that has moved.
 */
async function init() {
  const FILE = ".env.local";
  if (existsSync(FILE)) {
    const moved = withBackendUrl(readFileSync(FILE, "utf-8"), process.env.BACKEND_URL);
    if (moved === undefined) {
      console.log(`agent/${FILE} exists and is left exactly as it is.`);
    } else {
      writeFileSync(FILE, moved, { mode: 0o600 });
      console.log(`agent/${FILE}: BACKEND_URL is now ${process.env.BACKEND_URL?.trim()}. Everything else in it is as it was.`);
    }
    return;
  }
  loadDotenv({ path: "../.env", override: false });
  const network = process.env.CARDANO_NETWORK?.trim() || "preprod";
  if (!isNetwork(network)) throw new Error(`CARDANO_NETWORK in ../.env is "${network}"`);

  const env: Record<string, string | undefined> = { ...process.env };
  const key = await newWalletKey(network);
  const content = firstSettings(undefined, readFileSync(".env.example", "utf-8"), key.mnemonic.join(" "), env);
  if (content === undefined) throw new Error(`agent/${FILE} could not be made`);
  // "wx": never over a file that appeared in the meantime.
  writeFileSync(FILE, content, { mode: 0o600, flag: "wx" });

  console.log(`A new agent key and its settings are in agent/${FILE}. Keep that file private and backed up.`);
  console.log(`  Network:    ${network}`);
  console.log(`  Address:    ${key.address}`);
  console.log(`  Claim key:  ${key.keyHash}`);
}

const command = process.argv[2] ?? "serve";
try {
  if (command === "keygen") {
    await keygen();
  } else if (command === "init") {
    await init();
  } else if (command === "apps") {
    await apps();
  } else if (command === "onboard") {
    await onboard(await setUp());
  } else if (command === "serve" || command === "check") {
    const setup = await setUp();
    await (command === "check" ? check(setup) : serve(setup));
  } else {
    throw new Error("usage: npm start [check | keygen | init | onboard | apps]");
  }
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
