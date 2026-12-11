import { existsSync, readFileSync } from "node:fs";

import type { NextConfig } from "next";

// The network comes from the project's shared ../.env, like every other
// component's; an already-set CARDANO_NETWORK wins. Secrets are not read
// here: Next loads .env.local on its own, for the server only.
function sharedNetwork(): string {
  if (process.env.CARDANO_NETWORK) return process.env.CARDANO_NETWORK;
  if (existsSync("../.env")) {
    const line = readFileSync("../.env", "utf-8").match(/^CARDANO_NETWORK=(.*)$/m);
    if (line?.[1]?.trim()) return line[1].trim();
  }
  return "preprod";
}

const network = sharedNetwork();

const config: NextConfig = {
  env: { CARDANO_NETWORK: network, NEXT_PUBLIC_CARDANO_NETWORK: network },
  // Loaded by Node as they are: the off-chain library (and the Mesh SDK under
  // it) is ESM with WebAssembly parts, and better-sqlite3 is a native addon.
  serverExternalPackages: ["kodesal-off-chain", "better-sqlite3"],
  webpack(webpackConfig) {
    // The Mesh SDK's cryptography ships as WebAssembly.
    webpackConfig.experiments = {
      ...webpackConfig.experiments,
      asyncWebAssembly: true,
      layers: true,
    };
    return webpackConfig;
  },
};

export default config;
