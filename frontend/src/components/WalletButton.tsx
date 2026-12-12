"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { useWallet } from "@/client/wallet";
import { networkName } from "@/shared/identity";
import { formatAda } from "@/shared/format";
import { explorerAddress, shorten } from "@/shared/units";

export function WalletButton({ network }: { network: string }) {
  const { installed, address, profile, refresh, connecting, error, wrongNetwork, clearWrongNetwork, connect, disconnect } =
    useWallet();
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const { handle, lovelace, machines } = profile;
  const modal = useRef<HTMLDivElement>(null);
  // No wallet in this browser: the dialog says what to install instead of listing wallets.
  const missing = !address && installed !== undefined && installed.length === 0;

  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent | KeyboardEvent) => {
      if (event instanceof KeyboardEvent ? event.key === "Escape" : !modal.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);

  // What the dialog shows is read again each time it opens.
  useEffect(() => {
    if (open) refresh();
    else setCopied(false);
  }, [open, refresh]);

  // Other parts of the page (the rent panel, the seller page, My machines) open the same dialog.
  useEffect(() => {
    const show = () => setOpen(true);
    window.addEventListener("cafe:choose-wallet", show);
    return () => window.removeEventListener("cafe:choose-wallet", show);
  }, []);

  // A wallet on the wrong network is refused wherever it was picked: the dialog opens to say how to switch.
  useEffect(() => {
    if (wrongNetwork !== undefined) setOpen(true);
  }, [wrongNetwork]);

  const title = address
    ? "Your wallet"
    : wrongNetwork === "mainnet"
      ? "Your wallet is on mainnet"
      : wrongNetwork === "testnet"
        ? "Your wallet is on another network"
        : missing
          ? "No Cardano wallet found"
          : "Connect a wallet";

  return (
    <div className="wallet">
      <button
        type="button"
        className={address ? "wallet-button cut" : "wallet-button connect cut"}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {address ? (
          <>
            <span className="dot on" aria-hidden="true" />
            <span className="visually-hidden">Wallet connected: </span>
            <span className="wide-only">{handle ? `$${handle}` : shorten(address, 9, 4)}</span>
            <span className="narrow-only">{handle ? `$${shorten(handle, 6, 0)}` : `…${address.slice(-4)}`}</span>
          </>
        ) : connecting ? (
          "Connecting"
        ) : (
          <span>
            Connect<span className="wide-only"> wallet</span>
          </span>
        )}
      </button>
      {open &&
        createPortal(
          <div className="modal-backdrop">
            <div
              className="modal wallet-modal cut"
              ref={modal}
              role="dialog"
              aria-modal="true"
              aria-labelledby="wallet-modal-title"
            >
              <div className="modal-head">
                <h2 id="wallet-modal-title">{title}</h2>
                <button type="button" className="modal-close" aria-label="Close" onClick={() => setOpen(false)}>
                  ×
                </button>
              </div>
              {address ? (
                <>
                  <p className="wallet-name" title={address}>
                    {handle ? `$${handle}` : shorten(address, 12, 6)}
                  </p>
                  {lovelace !== undefined && (
                    <p className="wallet-balance mono">
                      {formatAda(lovelace)} · {networkName(network)}
                    </p>
                  )}
                  <p className="wallet-badges">
                    <span className="tag">Buyer</span>
                    {machines !== undefined && machines > 0 && (
                      <span className="tag seller">
                        Seller · {machines} {machines === 1 ? "machine" : "machines"}
                      </span>
                    )}
                  </p>
                  <nav className="wallet-links" aria-label="Wallet">
                    <Link href="/sessions" onClick={() => setOpen(false)}>
                      My sessions
                    </Link>
                    {machines !== undefined && machines > 0 && (
                      <Link href="/machines/mine" onClick={() => setOpen(false)}>
                        My machines
                      </Link>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard?.writeText(address).then(
                          () => setCopied(true),
                          () => undefined,
                        );
                      }}
                    >
                      {copied ? "Address copied" : "Copy address"}
                    </button>
                    <a href={explorerAddress(network, address)} target="_blank" rel="noreferrer">
                      View on Cardanoscan ↗
                    </a>
                    <button
                      type="button"
                      onClick={() => {
                        disconnect();
                        setOpen(false);
                      }}
                    >
                      Disconnect
                    </button>
                  </nav>
                </>
              ) : wrongNetwork !== undefined ? (
                <>
                  <p>
                    PlayMeter runs on Cardano&apos;s {networkName(network)} test network
                    {wrongNetwork === "mainnet" ? ", with test ADA only. A mainnet wallet can't sign anything here" : ""}.
                    Nothing was signed.
                  </p>
                  <SwitchSteps network={network} />
                  <div className="actions modal-foot">
                    <button type="button" className="btn primary" onClick={clearWrongNetwork}>
                      Reconnect
                    </button>
                  </div>
                </>
              ) : missing ? (
                <>
                  <p>
                    PlayMeter needs a Cardano wallet extension in this browser. Install one of these, switch it to{" "}
                    {networkName(network)}, then reload this page.
                  </p>
                  <div className="actions">
                    <a className="btn primary" href="https://www.lace.io" target="_blank" rel="noreferrer">
                      Install Lace ↗
                    </a>
                    <a className="btn" href="https://eternl.io" target="_blank" rel="noreferrer">
                      Install Eternl ↗
                    </a>
                  </div>
                  <SwitchSteps network={network} />
                  <div className="actions modal-foot">
                    <button type="button" className="btn" onClick={() => window.location.reload()}>
                      Reload
                    </button>
                  </div>
                </>
              ) : installed === undefined ? (
                <p>Looking for wallets</p>
              ) : (
                <>
                  <p>Pick the wallet to use here. It asks you to allow the connection the first time.</p>
                  <ul className="wallet-list">
                    {installed.map((item) => (
                      <li key={item.id}>
                        <button
                          type="button"
                          disabled={connecting}
                          onClick={async () => {
                            if (await connect(item.id)) setOpen(false);
                          }}
                        >
                          <img src={item.icon} alt="" width={28} height={28} />
                          {item.name}
                        </button>
                      </li>
                    ))}
                  </ul>
                </>
              )}
              {error && <p className="problem">{error}</p>}
            </div>
          </div>,
          document.body,
        )}
      {!open && error && <p className="problem wallet-problem">{error}</p>}
    </div>
  );
}

/** The official faucet that hands out free test ADA. */
const FAUCET = "https://docs.cardano.org/cardano-testnets/tools/faucet";

/** How to put the two wallets we point to on this site's test network, and where test ADA comes from. */
function SwitchSteps({ network }: { network: string }) {
  const name = networkName(network);
  return (
    <div className="switch-steps">
      <p className="eyebrow">Switch to {name}</p>
      <ol>
        <li>
          <strong>Lace:</strong> Settings → Network → {name}, then reconnect.
        </li>
        <li>
          <strong>Eternl:</strong> pick {name} in the network switch at the top of the Eternl app, then reconnect.
        </li>
      </ol>
      <p className="note">
        Need test ADA? Ask the{" "}
        <a href={FAUCET} target="_blank" rel="noreferrer">
          official Cardano testnet faucet ↗
        </a>{" "}
        for free {name} ADA. It has no value.
      </p>
    </div>
  );
}

/** Open the wallet list from anywhere on the page. */
export const chooseWallet = () => window.dispatchEvent(new Event("cafe:choose-wallet"));
