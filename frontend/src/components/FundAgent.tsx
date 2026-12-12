"use client";

import { useCallback, useEffect, useState } from "react";

import { loadLibrary, useWallet } from "@/client/wallet";
import type { Network } from "@/server/config";
import { AGENT_MIN_LOVELACE, AGENT_SUGGESTED_ADA } from "@/shared/money";
import { formatAda } from "@/shared/format";
import { ADA, explorerTx, shorten } from "@/shared/units";

import { chooseWallet } from "./WalletButton";

type Busy = "idle" | "building" | "signing" | "sending";

/** How often the balance is read again while a funding is on its way, and for how long. */
const WATCH_MS = 8_000;
const WATCH_FOR_MS = 180_000;

/**
 * The agent's own balance, read from the chain through the marketplace: what
 * the address holds now, 0 for one never paid, undefined when it cannot be read.
 */
async function chainBalance(address: string): Promise<number | undefined> {
  const response = await fetch(`/api/chain/addresses/${encodeURIComponent(address)}`, { cache: "no-store" });
  if (response.status === 404) return 0;
  if (!response.ok) return undefined;
  const answer = (await response.json()) as { amount?: { unit: string; quantity: string }[] };
  const lovelace = answer.amount?.find((one) => one.unit === "lovelace")?.quantity;
  return lovelace !== undefined && /^\d+$/.test(lovelace) ? Number(lovelace) : undefined;
}

/**
 * The agent's wallet and one click to top it up: its address and balance,
 * and a payment of the suggested amount from the connected wallet, signed
 * once. The balance is read from the chain, and again until the payment shows.
 */
export function FundAgent({
  agentAddress,
  reported,
  network,
  canFund,
  compact,
}: {
  agentAddress: string | null;
  /** What the agent last said it holds; null when it has not said. */
  reported: number | null;
  network: Network;
  canFund: boolean;
  /** A short form for the top row of "My machines". */
  compact?: boolean;
}) {
  const { wallet } = useWallet();
  const [read, setRead] = useState<number>();
  const [amount, setAmount] = useState(String(AGENT_SUGGESTED_ADA));
  const [busy, setBusy] = useState<Busy>("idle");
  const [problem, setProblem] = useState<string>();
  const [sent, setSent] = useState<{ tx: string; before: number | undefined; at: number }>();
  const [copied, setCopied] = useState(false);

  const look = useCallback(async () => {
    if (agentAddress === null || !canFund) return;
    const now = await chainBalance(agentAddress).catch(() => undefined);
    if (now !== undefined) setRead(now);
  }, [agentAddress, canFund]);

  useEffect(() => {
    void look();
  }, [look]);

  // After a payment: read again until the balance moves, or for three minutes.
  useEffect(() => {
    if (sent === undefined) return;
    const timer = setInterval(() => {
      if (Date.now() - sent.at > WATCH_FOR_MS) return clearInterval(timer);
      void look();
    }, WATCH_MS);
    return () => clearInterval(timer);
  }, [sent, look]);

  const balance = read ?? reported ?? undefined;
  const arrived = sent !== undefined && read !== undefined && read !== sent.before;
  const low = balance !== undefined && balance < AGENT_MIN_LOVELACE;
  const lovelace = Math.round(Number(amount) * ADA);

  async function fund() {
    if (wallet === undefined) return chooseWallet();
    if (agentAddress === null) return;
    setProblem(undefined);
    try {
      setBusy("building");
      const { fundAgent } = await loadLibrary();
      const built = await fundAgent({ wallet, provider: "/api/chain", network, agent: agentAddress, lovelace: BigInt(lovelace) });
      setBusy("signing");
      await built.sign();
      setBusy("sending");
      await built.submit();
      setSent({ tx: built.txHash, before: read, at: Date.now() });
    } catch (cause) {
      setProblem(
        cause instanceof Error && cause.message
          ? `Nothing was sent. ${cause.message}`
          : "Nothing was sent: the wallet did not sign the transaction.",
      );
    } finally {
      setBusy("idle");
    }
  }

  return (
    <div className={compact ? "fund compact" : "fund"}>
      <dl className="rows">
        <div className={low ? undefined : balance === undefined ? undefined : "good"}>
          <dt>Agent balance</dt>
          <dd className="mono">{balance === undefined ? "Not known yet" : formatAda(balance)}</dd>
        </div>
        {!compact && agentAddress !== null && (
          <div>
            <dt>Agent address</dt>
            <dd className="mono" title={agentAddress}>
              {shorten(agentAddress, 14, 8)}{" "}
              <button
                type="button"
                className="link"
                onClick={() =>
                  void navigator.clipboard?.writeText(agentAddress).then(
                    () => setCopied(true),
                    () => undefined,
                  )
                }
              >
                {copied ? "Copied" : "Copy"}
              </button>
            </dd>
          </div>
        )}
      </dl>
      {low && (
        <p className="mark">
          Under {formatAda(AGENT_MIN_LOVELACE)}: a claim needs 5 ADA of collateral plus its fee, so the agent may not be
          able to settle a session.
        </p>
      )}
      {agentAddress === null ? (
        <p className="note">The agent has not told the marketplace its address yet.</p>
      ) : !canFund ? (
        <p className="note">Funding is switched off: this site is not connected to Cardano.</p>
      ) : (
        <div className="fund-row">
          <label className="with-unit" aria-label="Amount to send">
            <input
              type="number"
              min="2"
              step="1"
              inputMode="decimal"
              value={amount}
              disabled={busy !== "idle"}
              onChange={(event) => setAmount(event.target.value)}
            />
            <span>ADA</span>
          </label>
          <button
            type="button"
            className="btn pink"
            onClick={fund}
            disabled={busy !== "idle" || (wallet !== undefined && !(Number(amount) >= 2))}
          >
            {busy === "building"
              ? "Getting it ready"
              : busy === "signing"
                ? "Approve in your wallet"
                : busy === "sending"
                  ? "Sending"
                  : wallet === undefined
                    ? "Connect wallet"
                    : "Fund agent"}
          </button>
        </div>
      )}
      {sent && (
        <p className="note" role="status">
          {arrived ? "Arrived in " : "Sent in "}
          <a href={explorerTx(network, sent.tx)} target="_blank" rel="noreferrer" className="mono">
            {shorten(sent.tx, 8, 6)} ↗
          </a>
          {arrived ? "." : ". The balance follows in a minute or two."}
        </p>
      )}
      {problem && <p className="problem">{problem}</p>}
    </div>
  );
}
