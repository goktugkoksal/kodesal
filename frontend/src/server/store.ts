import { chainReader, type ChainReader } from "./chain";
import { loadConfig, type Config } from "./config";
import { openDb, type Db } from "./db";
import { ApiError } from "./errors";

type Store = { db: Db; config: Config; chain: ChainReader | undefined; version: number };

// One per process, kept on globalThis so the dev server's module reloads do
// not open the database again. VERSION goes up whenever the database layout
// or what a store holds changes, so that a dev server that reloads this
// module builds its store anew instead of running on the old one.
const VERSION = 8;
const holder = globalThis as { __cafeStore?: Partial<Store> & Pick<Store, "db"> };

export const NO_PROVIDER =
  "No chain provider key is configured on the server: it takes BLOCKFROST_PROJECT_ID or DEMETER_API_KEY";

/** The database, the configuration and the chain reader. */
export function store(): Store {
  if (holder.__cafeStore !== undefined && holder.__cafeStore.version !== VERSION) {
    holder.__cafeStore.db.close();
    holder.__cafeStore = undefined;
  }
  if (holder.__cafeStore === undefined) {
    const config = loadConfig();
    const db = openDb(process.env.DATABASE_PATH?.trim() || "data/cafe.sqlite");
    const { deployment, upstream, network } = config;
    holder.__cafeStore = {
      version: VERSION,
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
  return holder.__cafeStore as Store;
}

/** The chain reader, or a 503 that says what is missing. */
export function requireChain(): ChainReader {
  const { chain, config } = store();
  if (chain !== undefined) return chain;
  throw new ApiError(
    503,
    config.deployment === undefined
      ? `The protocol is not deployed on ${config.network}`
      : NO_PROVIDER,
  );
}
