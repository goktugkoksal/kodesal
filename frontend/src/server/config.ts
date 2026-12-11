import { existsSync, readFileSync } from "node:fs";

import type { Deployment } from "kodesal-off-chain/node";

export const NETWORKS = ["preprod", "preview", "mainnet"] as const;
export type Network = (typeof NETWORKS)[number];

/** The Blockfrost-compatible API all chain access goes to. */
export type Upstream = {
  url: string;
  /** Sent with every request; where Blockfrost wants its key. */
  headers: Record<string, string>;
  /** The same endpoint as the off-chain library takes it: a project id or a URL. */
  provider: string;
};

export type Config = {
  network: Network;
  /** Undefined until a provider key is in .env.local. */
  upstream: Upstream | undefined;
  /** Undefined when the protocol is not deployed on this network. */
  deployment: Deployment | undefined;
};

type Env = Record<string, string | undefined>;

function upstreamOf(network: Network, env: Env): Upstream | undefined {
  const projectId = env.BLOCKFROST_PROJECT_ID?.trim();
  if (projectId) {
    return {
      url: `https://cardano-${network}.blockfrost.io/api/v0`,
      headers: { project_id: projectId },
      provider: projectId,
    };
  }
  const demeterKey = env.DEMETER_API_KEY?.trim();
  if (demeterKey) {
    // Demeter authenticates by the key in the hostname.
    const url = `https://${demeterKey}.cardano-${network}.blockfrost-m1.demeter.run/api/v0`;
    return { url, headers: {}, provider: url };
  }
  return undefined;
}

/**
 * Configuration from the environment: the network from the shared ../.env
 * (see next.config.ts), the provider key from .env.local, and the public
 * record of the deployment the off-chain component keeps.
 */
export function loadConfig(env: Env = process.env): Config {
  const named = env.CARDANO_NETWORK?.trim() || "preprod";
  if (!NETWORKS.includes(named as Network)) {
    throw new Error(`CARDANO_NETWORK must be one of ${NETWORKS.join(", ")}; got "${named}"`);
  }
  const network = named as Network;
  const directory = env.DEPLOYMENTS_DIR?.trim() || "../off-chain/deployments";
  const path = `${directory}/${network}.json`;
  return {
    network,
    upstream: upstreamOf(network, env),
    deployment: existsSync(path)
      ? (JSON.parse(readFileSync(path, "utf-8")) as Deployment)
      : undefined,
  };
}
