import seeds from "../../seed/listings.json";

import { chainReader, type ChainReader } from "./chain";
import { loadConfig, type Config } from "./config";
import { openDb, type Db } from "./db";
import { ApiError } from "./errors";
import { seedListings } from "./listings";

type Store = { db: Db; config: Config; chain: ChainReader | undefined };

// One per process, kept on globalThis so the dev server's module reloads do
// not open the database again.
const holder = globalThis as { __cafeStore?: Store };

/** The database (seeded on first use), the configuration and the chain reader. */
export function store(): Store {
  if (holder.__cafeStore === undefined) {
    const config = loadConfig();
    const db = openDb(process.env.DATABASE_PATH?.trim() || "data/cafe.sqlite");
    const { deployment, upstream, network } = config;
    // The demo listings belong to the demo seller of the deployment; without
    // a deployment there is nobody to pay, so nothing is listed.
    if (deployment !== undefined) seedListings(db, seeds, deployment.parties);
    holder.__cafeStore = {
      db,
      config,
      chain:
        deployment !== undefined && upstream !== undefined
          ? chainReader({
              provider: upstream.provider,
              upstream,
              network,
              settingsPolicyId: deployment.settings.policyId,
            })
          : undefined,
    };
  }
  return holder.__cafeStore;
}

/** The chain reader, or a 503 that says what is missing. */
export function requireChain(): ChainReader {
  const { chain, config } = store();
  if (chain !== undefined) return chain;
  throw new ApiError(
    503,
    config.deployment === undefined
      ? `The protocol is not deployed on ${config.network}`
      : "No chain provider key is configured: set BLOCKFROST_PROJECT_ID or DEMETER_API_KEY in frontend/.env.local",
  );
}
