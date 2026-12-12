// Who the connected wallet is, as far as the pages need to know: its ADA
// Handle and balance for the wallet menu, and whether a machine is its own.

/**
 * The policy ADA Handles are minted under. The same id on mainnet, preprod
 * and preview (a handle's record at preprod.api.handle.me names it too).
 */
export const HANDLE_POLICY = "f0ff48bbb7bbe9d59a40f1ce90e9e9d0ff5002ec48f232b49ca0fb9a";
/** What the asset name of a CIP-68 handle starts with: the label of a token its holder owns (222). */
const OWNED = "000de140";
/** Any CIP-67 label: reference tokens and virtual handles carry others, and are not a holder's handle. */
const LABELLED = /^0[0-9a-f]{6}0/;
const HANDLE = /^[a-z0-9_.-]{1,28}$/;

export type Asset = { unit: string; quantity: string };

/** The lovelace among a wallet's assets. */
export function lovelaceIn(assets: readonly Asset[]): number {
  return Number(assets.find((asset) => asset.unit === "lovelace")?.quantity ?? 0);
}

/**
 * The ADA Handle a wallet holds, without its "$"; undefined when it holds
 * none. Of several, the shortest, then the first by the alphabet: a wallet
 * does not say which one its owner goes by.
 */
export function handleIn(assets: readonly Asset[]): string | undefined {
  const names: string[] = [];
  for (const { unit, quantity } of assets) {
    if (!unit.startsWith(HANDLE_POLICY) || quantity === "0") continue;
    let hex = unit.slice(HANDLE_POLICY.length).toLowerCase();
    if (hex.startsWith(OWNED)) hex = hex.slice(OWNED.length);
    else if (LABELLED.test(hex)) continue;
    if (hex.length === 0 || hex.length % 2 !== 0 || !/^[0-9a-f]+$/.test(hex)) continue;
    const name = String.fromCharCode(...(hex.match(/../g) ?? []).map((byte) => Number.parseInt(byte, 16)));
    if (HANDLE.test(name)) names.push(name);
  }
  names.sort((a, b) => a.length - b.length || a.localeCompare(b));
  return names[0];
}

/**
 * Whether a machine is the connected wallet's own: the wallet's payment key
 * is the one its seller is paid to. Such a machine is managed, not rented:
 * the page offers no rental of it, and its agent refuses the lock anyway.
 */
export function ownsListing(walletKey: string | undefined, listing: { sellerKey: string | null }): boolean {
  return walletKey !== undefined && listing.sellerKey !== null && listing.sellerKey === walletKey;
}

/** "Preprod" for "preprod". */
export const networkName = (network: string) => network.charAt(0).toUpperCase() + network.slice(1);
