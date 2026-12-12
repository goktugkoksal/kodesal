import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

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
  // `next build` also writes .next/standalone: a server.js with exactly the
  // files it runs on, which is what the Docker image ships. It never loads
  // this file again, so the image needs no TypeScript and no dev dependency.
  // `next dev` and `next start` are as they were.
  output: "standalone",
  // Traced from the repository, not this folder, because the server reads
  // the deployment record in ../off-chain at runtime. The server then sits at
  // .next/standalone/frontend/server.js, with ../off-chain/deployments beside
  // it as in the repository. (The off-chain library itself is linked from
  // outside node_modules, so webpack bundles it into the server's chunks.)
  outputFileTracingRoot: resolve(".."),
  outputFileTracingIncludes: {
    // Read from a path that is worked out (server/config.ts), so the tracer
    // cannot see it.
    "/**": ["../off-chain/deployments/*.json"],
  },
  // Next's own code mentions TypeScript, for loading next.config.ts and for
  // type checks, neither of which the standalone server does. "**" so that
  // the server's own trace (next-server) is matched, not only the routes'.
  outputFileTracingExcludes: {
    "**": ["**/node_modules/typescript/**"],
  },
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
