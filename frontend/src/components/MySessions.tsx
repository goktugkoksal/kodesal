"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

import * as api from "@/client/api";
import { refundLock, type RefundStep } from "@/client/refund";
import { storedSessions } from "@/client/session-key";
import { useWallet } from "@/client/wallet";
import type { Network } from "@/server/config";
import { mergeSessions, sessionState, type BrowserSession, type SessionRow, type SessionState } from "@/shared/sessions";
import { formatAda } from "@/shared/format";
import { explorerTx, shorten } from "@/shared/units";

import { StateCard } from "./ui";
import { chooseWallet } from "./WalletButton";

const STATUS: Record<SessionState, { label: string; kind: string }> = {
  live: { label: "Live", kind: "live" },
  settling: { label: "Settling", kind: "in-use" },
  settled: { label: "Settled", kind: "settled" },
  refundable: { label: "Refund ready", kind: "in-use" },
  locked: { label: "Locked", kind: "closed" },
};

const when = (at: number) => new Date(at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

type Found = {
  /** What this browser holds a session key for. */
  browser: BrowserSession[];
  /** The connected wallet's locks; undefined with no wallet, or when they could not be read. */
  ofWallet: api.WalletSession[] | undefined;
  /** False when the backend could not ask the chain: escrows it did not register are missing. */
  chainSeen: boolean;
  /** The address `ofWallet` was read for. */
  wallet: string | undefined;
  now: number;
};

/**
 * The sessions of whoever is looking: those rented from this browser, which
 * keeps their session keys, and those of the connected wallet, found by the
 * buyer its escrows name on-chain, whichever browser locked them. A session
 * can be followed and ended only where its key is; the wallet's other
 * sessions can be seen, and refunded once their deadline has passed.
 */
export function MySessions({ network, settingsPolicyId }: { network: Network; settingsPolicyId: string | undefined }) {
  const { address, wallet, installed } = useWallet();
  const [found, setFound] = useState<Found>();
  const [round, setRound] = useState(0);
  const reload = useCallback(() => setRound((n) => n + 1), []);

  useEffect(() => {
    let stopped = false;
    const fromBrowser = Promise.all(
      storedSessions(localStorage).map(async ({ lockTxHash, listingId }): Promise<BrowserSession> => {
        const [answer, listing] = await Promise.all([
          // Looking for the settlement too: a session settles only once someone asks.
          api.fetchSession(lockTxHash, true).catch(() => undefined),
          api.fetchListing(listingId).catch(() => undefined),
        ]);
        return {
          lockTxHash,
          listingId,
          title: listing ? `${listing.title} · ${listing.city}` : null,
          session: answer?.session ?? null,
        };
      }),
    );
    const fromWallet = address === undefined ? undefined : api.fetchWalletSessions(address).catch(() => undefined);
    void Promise.all([fromBrowser, fromWallet]).then(([browser, answer]) => {
      if (stopped) return;
      setFound({
        browser,
        ofWallet: answer?.sessions,
        chainSeen: answer?.chainSeen ?? true,
        wallet: address,
        now: answer?.now ?? Date.now(),
      });
    });
    return () => {
      stopped = true;
    };
  }, [address, round]);

  // Until the wallet's own list is in, nothing of another wallet may show.
  const current = found !== undefined && found.wallet === address ? found : undefined;
  const connected = address !== undefined;
  const unread = connected && current !== undefined && current.ofWallet === undefined;
  const rows = current && mergeSessions(current.browser, connected && !unread ? current.ofWallet : undefined);
  const compact = !connected || unread;
  const elsewhere = rows?.some((row) => !row.here) ?? false;

  return (
    <section style={{ maxWidth: 920 }}>
      <p className="eyebrow">{connected ? "Your wallet" : "This browser"}</p>
      <h1>My sessions</h1>
      <p className="lede">
        {connected
          ? "Everything this wallet rented, from any browser. A session is followed and ended in the browser it was rented in: that browser keeps its key."
          : "Sessions rented from this browser. Connect your wallet to see their details, and the sessions you rented elsewhere."}
      </p>
      {rows === undefined ? (
        <div className="section">
          <StateCard label="Sessions" title="Looking for your sessions" busy />
        </div>
      ) : (
        <>
          {unread && (
            <p className="mark" style={{ marginTop: 20 }}>
              Your wallet&apos;s sessions could not be read just now. Below is what this browser knows.{" "}
              <button type="button" className="linkish" onClick={reload}>
                Try again
              </button>
            </p>
          )}
          {connected && !unread && current?.chainSeen === false && (
            <p className="mark" style={{ marginTop: 20 }}>
              The chain could not be asked just now: a lock that never became a session may be missing.
            </p>
          )}
          {rows.length === 0 ? (
            <div className="section">
              <StateCard
                label="Nothing yet"
                title={connected ? "This wallet has not rented anything" : "No sessions in this browser"}
                tone="empty"
              >
                <p>
                  {connected || installed?.length === 0
                    ? "Rent a machine and it shows up here, live while you play and as a receipt afterwards."
                    : "Rented from another browser? Connect your wallet and your sessions show here too."}
                </p>
                <div className="actions">
                  <Link className="btn primary" href="/marketplace">
                    Find a machine
                  </Link>
                  {!connected && (
                    <button type="button" className="btn" onClick={chooseWallet}>
                      Connect wallet
                    </button>
                  )}
                </div>
              </StateCard>
            </div>
          ) : compact ? (
            <>
              <ul className="session-list compact">
                {rows.map((row) => {
                  const status = STATUS[sessionState(row, current!.now)];
                  return (
                    <li key={row.lockTxHash}>
                      <Link href={`/sessions/${row.lockTxHash}`}>
                        <span className="name">{row.title ?? "A machine no longer listed"}</span>
                        <span className={`badge ${status.kind}`}>
                          <span className="dot" aria-hidden="true" />
                          {status.label}
                        </span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
              {!connected && (
                <div className="connect-hint">
                  <p>Connect your wallet to see details.</p>
                  <button type="button" className="btn primary" onClick={chooseWallet}>
                    Connect wallet
                  </button>
                </div>
              )}
            </>
          ) : (
            <>
              <ul className="session-list">
                {rows.map((row) => (
                  <Row
                    key={row.lockTxHash}
                    row={row}
                    now={current!.now}
                    network={network}
                    refund={
                      wallet !== undefined && settingsPolicyId !== undefined
                        ? (step) => refundLock({ wallet, network, settingsPolicyId, lockTxHash: row.lockTxHash }, step)
                        : undefined
                    }
                    onRefunded={reload}
                  />
                ))}
              </ul>
              {elsewhere && (
                <p className="note" style={{ marginTop: 16, maxWidth: "70ch" }}>
                  &quot;Another browser&quot; marks a session this wallet rented somewhere else. This browser does not
                  hold its key, so it cannot sign receipts for it or end it.
                </p>
              )}
            </>
          )}
        </>
      )}
    </section>
  );
}

function Row({
  row,
  now,
  network,
  refund,
  onRefunded,
}: {
  row: SessionRow;
  now: number;
  network: Network;
  refund: ((step: (now: RefundStep) => void) => Promise<string>) | undefined;
  onRefunded(): void;
}) {
  const { lockTxHash, title, session, escrow, here } = row;
  const [step, setStep] = useState<RefundStep>();
  const [refundTx, setRefundTx] = useState<string>();
  const [problem, setProblem] = useState<string>();
  const state = sessionState(row, now);
  const status = STATUS[state];
  const deadline = escrow?.deadline ?? session?.deadline;
  const locked = escrow?.lovelace ?? session?.lockedLovelace;

  async function takeBack() {
    if (refund === undefined) return;
    setProblem(undefined);
    try {
      const sent = await refund(setStep);
      setRefundTx(sent);
      // The backend checks this transaction for the settlement; it counts once it is in a block.
      void api.noteRefund(row.lockTxHash, sent).catch(() => undefined);
      // The chain needs a moment before it shows the escrow as spent.
      setTimeout(onRefunded, 20_000);
    } catch (cause) {
      setProblem(
        cause instanceof Error && cause.message
          ? `Nothing was moved. ${cause.message}`
          : "Nothing was moved: the wallet did not sign the transaction.",
      );
    } finally {
      setStep(undefined);
    }
  }

  const summary = (
    <>
      <span>
        <span className="name">{title ?? "A machine no longer listed"}</span>
        <span className="sub" style={{ display: "block" }}>
          {session ? when(session.startedAt) : `Lock ${shorten(lockTxHash, 8, 6)}`}
          {!here && " · another browser"}
        </span>
      </span>
      <span className="figure mono">
        {session
          ? `${session.minutes} of ${session.maxMinutes} min · ${formatAda(session.minutes * session.pricePerMinute)}`
          : locked !== undefined && `${formatAda(locked)} locked`}
      </span>
      <span className={`badge ${status.kind}`}>
        <span className="dot" aria-hidden="true" />
        {status.label}
      </span>
    </>
  );

  // A session this browser holds the key of is followed, ended and refunded on its own page.
  if (here) {
    return (
      <li>
        <Link href={`/sessions/${lockTxHash}`}>{summary}</Link>
      </li>
    );
  }

  return (
    <li className="elsewhere">
      {session ? <Link href={`/sessions/${lockTxHash}`}>{summary}</Link> : <div className="row">{summary}</div>}
      <div className="session-more">
        {state === "live" && <p>Running. End it from the browser you rented it in.</p>}
        {state === "settling" && deadline !== undefined && (
          <p>
            Over, and waiting for the seller&apos;s claim. If it has not settled by {when(deadline)}, you can take
            everything back here.
          </p>
        )}
        {state === "locked" && deadline !== undefined && (
          <p>
            Locked on-chain, and no session was started for it. You can take it back after {when(deadline)}.
          </p>
        )}
        {state === "refundable" && (
          <>
            <p>
              {refundTx
                ? "Your ADA is on its way back."
                : `The deadline has passed and the contract still holds ${locked !== undefined ? `${formatAda(locked)}` : "your ADA"}. One signature brings all of it back to the wallet that locked it.`}
            </p>
            {refundTx ? (
              <a href={explorerTx(network, refundTx)} target="_blank" rel="noreferrer" className="mono">
                {shorten(refundTx, 10, 8)} ↗
              </a>
            ) : (
              <button type="button" className="btn orange" disabled={step !== undefined || refund === undefined} onClick={takeBack}>
                {step === "building"
                  ? "Getting it ready"
                  : step === "signing"
                    ? "Approve in your wallet"
                    : step === "submitting"
                      ? "Sending"
                      : "Get my ADA back"}
              </button>
            )}
          </>
        )}
        {state === "settled" && session?.settledBy && (
          <a href={explorerTx(network, session.settledBy)} target="_blank" rel="noreferrer" className="mono">
            Settled in {shorten(session.settledBy, 10, 8)} ↗
          </a>
        )}
        {problem && <p className="problem">{problem}</p>}
      </div>
    </li>
  );
}
