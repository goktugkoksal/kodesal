"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

import type { InstalledWallet } from "kodesal-off-chain";

// The buyer's CIP-30 wallet, shared by every page. The off-chain library (and
// the Mesh SDK under it) is loaded on first use, not with the page.

type Library = typeof import("kodesal-off-chain");
export type ConnectedWallet = Awaited<ReturnType<Library["connectBrowserWallet"]>>;

export const loadLibrary = (): Promise<Library> => import("kodesal-off-chain");

type WalletContext = {
  /** The wallets installed in this browser; undefined until looked up. */
  installed: InstalledWallet[] | undefined;
  wallet: ConnectedWallet | undefined;
  /** The connected wallet's change address, bech32. */
  address: string | undefined;
  connecting: boolean;
  error: string | undefined;
  connect(id: string): Promise<void>;
  disconnect(): void;
};

const Context = createContext<WalletContext | undefined>(undefined);
const REMEMBERED = "cafe.wallet";

export function WalletProvider({ network, children }: { network: string; children: ReactNode }) {
  const [installed, setInstalled] = useState<InstalledWallet[]>();
  const [wallet, setWallet] = useState<ConnectedWallet>();
  const [address, setAddress] = useState<string>();
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState<string>();

  const connect = useCallback(
    async (id: string) => {
      setConnecting(true);
      setError(undefined);
      try {
        const { connectBrowserWallet } = await loadLibrary();
        const connected = await connectBrowserWallet(id);
        const wanted = network === "mainnet" ? 1 : 0;
        if ((await connected.getNetworkId()) !== wanted) {
          throw new Error(`This wallet is on another network. Switch it to ${network} and connect again.`);
        }
        setAddress(await connected.getChangeAddress());
        setWallet(connected);
        localStorage.setItem(REMEMBERED, id);
      } catch (cause) {
        localStorage.removeItem(REMEMBERED);
        setError(cause instanceof Error ? cause.message : "The wallet refused the connection.");
      } finally {
        setConnecting(false);
      }
    },
    [network],
  );

  const disconnect = useCallback(() => {
    localStorage.removeItem(REMEMBERED);
    setWallet(undefined);
    setAddress(undefined);
  }, []);

  useEffect(() => {
    let cancelled = false;
    // Wallet extensions inject themselves shortly after the page loads.
    const timer = setTimeout(async () => {
      const { installedWallets } = await loadLibrary();
      if (cancelled) return;
      const found = installedWallets();
      setInstalled(found);
      const remembered = localStorage.getItem(REMEMBERED);
      if (remembered !== null && found.some((w) => w.id === remembered)) void connect(remembered);
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [connect]);

  const value = useMemo(
    () => ({ installed, wallet, address, connecting, error, connect, disconnect }),
    [installed, wallet, address, connecting, error, connect, disconnect],
  );
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useWallet(): WalletContext {
  const context = useContext(Context);
  if (context === undefined) throw new Error("useWallet needs a WalletProvider above it");
  return context;
}
