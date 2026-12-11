import type { AccessMode } from "./access.js";
import type { Timing } from "./session.js";

// The agent's own settings, from agent/.env.local. The key (AGENT_MNEMONIC), the
// chain provider (DEMETER_API_KEY) and the network (../.env) are read by the
// off-chain library, the same way its CLI reads them.

export type AgentSettings = {
  /** Where the marketplace backend runs. */
  backendUrl: string;
  /** How buyers get onto the machine. */
  buyerAccess: AccessMode;
  /** For "browser": MoonlightWeb on this machine and what buyers get of it. */
  moonlightWeb: { url: string; app: string; host: string | undefined; publicUrl: string | undefined };
  /** For "moonlight": Sunshine's own API. */
  sunshine: { url: string; user: string; password: string };
  /** For "moonlight": the address buyers add in Moonlight to reach this machine. */
  streamHost: string;
  /** The marketplace as a browser reaches it, for the onboarding link. */
  marketUrl: string;
  /** What the seller says about the machine instead of having it looked up. */
  listing: { city: string | undefined; country: string | undefined; steamDir: string | undefined };
  /** Where the agent keeps which seller it serves. */
  stateFile: string;
  timing: Timing;
  /** How often the agent looks at the chain and the backend. */
  pollMs: number;
};

export type SettingsResult =
  | { ok: true; settings: AgentSettings }
  | { ok: false; problems: string[] };

type Env = Record<string, string | undefined>;

export function agentSettings(env: Env = process.env): SettingsResult {
  const problems: string[] = [];
  const text = (name: string, fallback?: string): string => {
    const value = env[name]?.trim() || fallback;
    if (value === undefined) problems.push(`${name} is not set`);
    return value ?? "";
  };
  const url = (name: string, fallback?: string): string => {
    const value = text(name, fallback);
    if (value !== "" && !/^https?:\/\/[^/\s]+/.test(value)) {
      problems.push(`${name} must be an http(s) URL`);
    }
    return value.replace(/\/+$/, "");
  };
  const mode = env.BUYER_ACCESS?.trim() || "browser";
  if (mode !== "browser" && mode !== "moonlight") problems.push('BUYER_ACCESS must be "browser" or "moonlight"');
  const moonlight = mode === "moonlight";
  /** A setting only the Moonlight way in needs. */
  const forMoonlight = (name: string) => (moonlight ? text(name) : (env[name]?.trim() ?? ""));
  const optionalUrl = (name: string) => (env[name]?.trim() ? url(name) : undefined);
  // MoonlightWeb gives its owner's rights to callers on its own machine that
  // name it as such, and to nobody else without a browser login.
  const ownMachine = (name: string, fallback: string): string => {
    const value = url(name, fallback);
    let host = "";
    try {
      host = new URL(value).hostname;
    } catch {
      return value;
    }
    if (!["localhost", "127.0.0.1", "[::1]"].includes(host)) {
      problems.push(`${name} must be this machine's own address, https://localhost with its port`);
    }
    return value;
  };
  const seconds = (name: string, fallback: number): number => {
    const raw = env[name]?.trim();
    if (!raw) return fallback * 1000;
    const value = Number(raw);
    if (!Number.isFinite(value) || value < 1 || value > 3600) {
      problems.push(`${name} must be a number of seconds from 1 to 3600`);
    }
    return value * 1000;
  };

  const backendUrl = url("BACKEND_URL");
  if (Boolean(env.LISTING_CITY?.trim()) !== Boolean(env.LISTING_COUNTRY?.trim())) {
    problems.push("LISTING_CITY and LISTING_COUNTRY go together: set both or neither");
  }
  const settings: AgentSettings = {
    backendUrl,
    buyerAccess: moonlight ? "moonlight" : "browser",
    moonlightWeb: {
      url: ownMachine("MOONLIGHTWEB_URL", "https://localhost"),
      app: env.MOONLIGHTWEB_APP?.trim() || "Desktop",
      host: env.MOONLIGHTWEB_HOST?.trim() || undefined,
      publicUrl: optionalUrl("PUBLIC_PLAY_URL"),
    },
    sunshine: {
      url: url("SUNSHINE_URL", "https://localhost:47990"),
      user: forMoonlight("SUNSHINE_USER"),
      password: forMoonlight("SUNSHINE_PASSWORD"),
    },
    streamHost: forMoonlight("STREAM_HOST"),
    marketUrl: optionalUrl("MARKET_URL") ?? backendUrl,
    listing: {
      city: env.LISTING_CITY?.trim() || undefined,
      country: env.LISTING_COUNTRY?.trim() || undefined,
      steamDir: env.STEAM_DIR?.trim() || undefined,
    },
    stateFile: env.AGENT_STATE_FILE?.trim() || ".agent-state.json",
    timing: {
      intervalMs: seconds("RECEIPT_INTERVAL_SECONDS", 60),
      toleranceMs: seconds("RECEIPT_TOLERANCE_SECONDS", 30),
      pairingMs: seconds("PAIRING_TIMEOUT_SECONDS", 300),
    },
    pollMs: seconds("POLL_SECONDS", 15),
  };
  return problems.length > 0 ? { ok: false, problems } : { ok: true, settings };
}
