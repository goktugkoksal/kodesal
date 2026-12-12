/** The CIP-30 network id a wallet must report for this site's network: 1 for mainnet, 0 for every testnet. */
export const networkIdFor = (network: string): 0 | 1 => (network === "mainnet" ? 1 : 0);

/** What a wallet's network id says about it here: fine, or on the wrong network (mainnet or a testnet). */
export function networkProblem(walletNetworkId: number, siteNetwork: string): "mainnet" | "testnet" | undefined {
  if (walletNetworkId === networkIdFor(siteNetwork)) return undefined;
  return walletNetworkId === 1 ? "mainnet" : "testnet";
}

/** The calls that sign or send something. Each is refused unless the wallet is on the site's network right then. */
const GUARDED = new Set<PropertyKey>(["signTx", "signTxs", "signData", "submitTx"]);

export class WrongNetworkError extends Error {
  constructor(readonly problem: "mainnet" | "testnet") {
    super(
      problem === "mainnet"
        ? "Your wallet is on Cardano mainnet. Nothing was signed: switch it to the test network and reconnect."
        : "Your wallet is on another network. Nothing was signed: switch it to this site's network and reconnect.",
    );
  }
}

/**
 * The wallet, with every signature and submission asking it for its network
 * first. A wallet can switch networks after it was connected (Lace does so
 * without a reconnect), so the check at connection time is not enough: a
 * mainnet wallet must never sign anything here.
 */
export function guardNetwork<W extends { getNetworkId(): Promise<number> }>(
  wallet: W,
  siteNetwork: string,
  onWrong: (problem: "mainnet" | "testnet") => void,
): W {
  return new Proxy(wallet, {
    get(target, name) {
      const value = Reflect.get(target, name, target) as unknown;
      if (typeof value !== "function") return value;
      if (!GUARDED.has(name)) return value.bind(target);
      return async (...args: unknown[]) => {
        const problem = networkProblem(await target.getNetworkId(), siteNetwork);
        if (problem !== undefined) {
          onWrong(problem);
          throw new WrongNetworkError(problem);
        }
        return (value as (...a: unknown[]) => unknown).apply(target, args);
      };
    },
  });
}
