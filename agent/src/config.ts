import type { Timing } from "./session.js";

// The agent's own settings, from agent/.env.local. The key (AGENT_MNEMONIC), the
// chain provider (DEMETER_API_KEY) and the network (../.env) are read by the
// off-chain library, the same way its CLI reads them.

export type AgentSettings = {
  /** Where the marketplace backend runs. */
  backendUrl: string;
  sunshine: { url: string; user: string; password: string };
  /** The address buyers add in Moonlight to reach this machine. */
  streamHost: string;
  /** Where the seller is paid; the deployment's demo seller when unset. */
  seller: string | undefined;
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
  const seconds = (name: string, fallback: number): number => {
    const raw = env[name]?.trim();
    if (!raw) return fallback * 1000;
    const value = Number(raw);
    if (!Number.isFinite(value) || value < 1 || value > 3600) {
      problems.push(`${name} must be a number of seconds from 1 to 3600`);
    }
    return value * 1000;
  };

  const settings: AgentSettings = {
    backendUrl: url("BACKEND_URL"),
    sunshine: {
      url: url("SUNSHINE_URL", "https://localhost:47990"),
      user: text("SUNSHINE_USER"),
      password: text("SUNSHINE_PASSWORD"),
    },
    streamHost: text("STREAM_HOST"),
    seller: env.SELLER_ADDRESS?.trim() || undefined,
    timing: {
      intervalMs: seconds("RECEIPT_INTERVAL_SECONDS", 60),
      toleranceMs: seconds("RECEIPT_TOLERANCE_SECONDS", 30),
      pairingMs: seconds("PAIRING_TIMEOUT_SECONDS", 300),
    },
    pollMs: seconds("POLL_SECONDS", 5),
  };
  return problems.length > 0 ? { ok: false, problems } : { ok: true, settings };
}
