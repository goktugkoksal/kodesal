"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";

import * as api from "@/client/api";
import { startReceipts, type ReceiptFeed } from "@/client/receipt-feed";
import { readSessionKey, type StoredSessionKey } from "@/client/session-key";
import { loadLibrary, useWallet } from "@/client/wallet";
import { Pairing } from "@/components/Pairing";
import { PlayInBrowser } from "@/components/PlayInBrowser";
import type { AgentEvent } from "@/server/relay";
import type { Network } from "@/server/config";
import type { Session } from "@/server/sessions";
import { settlement } from "@/shared/money";
import { measureHz, screenOf } from "@/shared/screen";
import { adaNumber, exactAda, exactLovelace, formatAda, formatAdaPerMin, perHourNumber, perMinuteNumber } from "@/shared/format";
import { clock, duration, explorerTx, shorten, shownTime } from "@/shared/units";

import { RateSession } from "./RateSession";
import { OnChain, StateCard, Tick } from "./ui";
import { chooseWallet } from "./WalletButton";

type Props = {
  lockTxHash: string;
  /** The listing the lock was made for, as far as the server or the URL knows. */
  listing: { id: string; title: string; city: string; steamOnly?: boolean } | undefined;
  network: Network;
  /** The platform's share of what is played, in basis points; undefined when not known. */
  feeBps: number | undefined;
  /** Names the deployed contract; without it this page cannot build a refund. */
  settingsPolicyId: string | undefined;
  /** How long a billed minute lasts. */
  minuteMs: number;
  initial: api.SessionAnswer | undefined;
};

const when = (ms: number) =>
  new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
const hour = (ms: number) => new Date(ms).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
const minutesPlayed = (n: number) => `${n} ${n === 1 ? "minute" : "minutes"}`;

/**
 * The running session: a clock, the amount spent, and one signed receipt per
 * billed minute. The clock starts when the buyer is on the machine (their
 * stream runs in the browser, or their Moonlight device is paired), not when
 * the lock lands: time spent connecting is free. Receipts are signed with the
 * session key this browser kept at lock time, then handed to the backend for
 * the seller to claim with.
 *
 * Nothing that must happen on time is done by this component: the buyer
 * plays in another tab, and a browser holds back the timers of a page in the
 * background. The receipts and the look at the session run in a Web Worker
 * (client/receipts.ts); the timers here only repaint.
 */
export function SessionMeter({ lockTxHash, listing, network, feeBps, settingsPolicyId, minuteMs, initial }: Props) {
  const { wallet } = useWallet();
  const [refunding, setRefunding] = useState<"idle" | "building" | "signing" | "submitting">("idle");
  const [refundTx, setRefundTx] = useState<string>();
  const [refundProblem, setRefundProblem] = useState<string>();
  const [session, setSession] = useState<Session | undefined>(initial?.session);
  const [events, setEvents] = useState<AgentEvent[]>(initial?.events ?? []);
  const [pinSubmittedAt, setPinSubmittedAt] = useState(initial?.pinSubmittedAt ?? null);
  const [rating, setRating] = useState(initial?.rating ?? null);
  const [rateable, setRateable] = useState(initial?.rateable ?? false);
  const [refused, setRefused] = useState<string>();
  const [receiptProblem, setReceiptProblem] = useState<string>();
  const [ending, setEnding] = useState(false);
  const [key, setKey] = useState<StoredSessionKey | "missing">();
  const [, repaint] = useState(0);
  // The server's clock minus this one's, so the meter and the backend agree.
  const skew = useRef(0);
  const latest = useRef(initial);
  const feed = useRef<ReceiptFeed>(undefined);
  const serverNow = useCallback(() => Date.now() + skew.current, []);

  /** Show news of the session, unless something newer is already shown. */
  const show = useCallback((answer: api.SessionAnswer) => {
    if (latest.current !== undefined && answer.now < latest.current.now) return;
    latest.current = answer;
    skew.current = answer.now - Date.now();
    setSession(answer.session);
    setEvents(answer.events);
    setPinSubmittedAt(answer.pinSubmittedAt);
    // A rating, once given, stands: an answer fetched before it does not take it back.
    setRating((given) => answer.rating ?? given);
    setRateable(answer.rateable ?? false);
  }, []);

  /** News this page fetched itself: shown, and passed on to the receipt worker. */
  const take = useCallback(
    (answer: api.SessionAnswer) => {
      show(answer);
      feed.current?.take(answer);
    },
    [show],
  );

  useEffect(() => {
    if (initial) skew.current = initial.now - Date.now();
    setKey(readSessionKey(lockTxHash) ?? "missing");
  }, [initial, lockTxHash]);

  // Tell the machine how big this screen is, once: the seller's agent puts
  // its display in the nearest mode it has before it opens the stream.
  const secretKey = typeof key === "object" ? key.secretKey : undefined;
  const registered = session?.status === "active";
  useEffect(() => {
    if (secretKey === undefined || !registered) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    let attempts = 0;
    const send = async () => {
      const size = screenOf({
        width: window.screen.width,
        height: window.screen.height,
        devicePixelRatio: window.devicePixelRatio,
      });
      if (size === undefined) return;
      try {
        const measured = { ...size, hz: await measureHz() };
        const { signScreen } = await loadLibrary();
        if (stopped) return;
        await api.postScreen(lockTxHash, measured, signScreen(secretKey, lockTxHash, measured));
      } catch {
        // The stream works without it, at the size the machine's display has.
        if (!stopped && ++attempts < 4) timer = setTimeout(send, 3_000);
      }
    };
    void send();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [secretKey, registered, lockTxHash]);

  // Tell the machine which game was picked before renting, once: the
  // seller's agent starts it after the Steam sign-in, if it is installed there.
  const pickedApp = typeof key === "object" ? key.game?.appId : undefined;
  useEffect(() => {
    if (secretKey === undefined || pickedApp === undefined || !registered) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    let attempts = 0;
    const send = async () => {
      try {
        const { signGame } = await loadLibrary();
        if (stopped) return;
        await api.postGame(lockTxHash, pickedApp, signGame(secretKey, lockTxHash, pickedApp));
      } catch {
        // Without it the session opens on Steam, where the game can be started by hand.
        if (!stopped && ++attempts < 4) timer = setTimeout(send, 3_000);
      }
    };
    void send();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [secretKey, pickedApp, registered, lockTxHash]);

  // The receipt worker: signs and sends a receipt for every minute, follows
  // what the seller's agent reports, and ends the session at the last minute.
  useEffect(() => {
    if (key === undefined) return;
    let stopped = false;
    const secretKey = typeof key === "object" ? key.secretKey : undefined;
    void (async () => {
      const endSignature =
        secretKey === undefined ? undefined : (await loadLibrary()).signEnd(secretKey, lockTxHash);
      if (stopped) return;
      feed.current = startReceipts(
        { lockTxHash, minuteMs, secretKey, endSignature, initial: latest.current },
        { answer: show, problem: setReceiptProblem },
      );
    })();
    return () => {
      stopped = true;
      feed.current?.stop();
      feed.current = undefined;
    };
  }, [key, lockTxHash, minuteMs, show]);

  // Until the lock is in a block the backend cannot see the escrow: ask again.
  useEffect(() => {
    if (session !== undefined || refused !== undefined || listing === undefined) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const attempt = async () => {
      try {
        // The seller's agent registers the lock too; whoever comes first wins.
        await api.registerSession(lockTxHash, listing.id);
        if (!stopped) take(await api.fetchSession(lockTxHash));
        return;
      } catch (cause) {
        const waiting = !(cause instanceof api.BackendError) || cause.status === 404 || cause.status >= 500;
        if (!waiting && !stopped) return setRefused((cause as Error).message);
      }
      if (!stopped) timer = setTimeout(attempt, 5_000);
    };
    void attempt();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [session, refused, listing, lockTxHash, take]);

  const active = session?.status === "active";
  const pairedAt = session?.pairedAt ?? null;
  const elapsed = pairedAt === null ? 0 : Math.max(0, Date.now() + skew.current - pairedAt);
  const due = session ? Math.min(Math.floor(elapsed / minuteMs), session.maxMinutes) : 0;

  /** Sign and deliver the receipt for `minutes`. */
  const deliver = useCallback(
    async (minutes: number, secretKey: string, of: Session) => {
      const { signReceipt } = await loadLibrary();
      const signature = signReceipt(secretKey, {
        escrowRef: { txHash: of.lockTxHash, outputIndex: of.outputIndex },
        minutes,
      });
      take(await api.postReceipt(of.lockTxHash, minutes, signature));
    },
    [take],
  );

  const end = useCallback(
    async (of: Session, minutes: number) => {
      setEnding(true);
      try {
        // The last completed minute may not have been delivered yet.
        if (typeof key !== "object") return;
        if (minutes > of.minutes) {
          await deliver(minutes, key.secretKey, of).catch(() => undefined);
        }
        const { signEnd } = await loadLibrary();
        take(await api.endSession(of.lockTxHash, signEnd(key.secretKey, of.lockTxHash)));
      } catch (cause) {
        setReceiptProblem(`The session could not be ended: ${(cause as Error).message}. Try again.`);
      } finally {
        setEnding(false);
      }
    },
    [deliver, key, take],
  );

  // Only the picture: repaint four times a second while the session runs,
  // and at once when the tab comes back to the front.
  const waitingToSettle = session?.status === "ended";
  useEffect(() => {
    if (!active && !waitingToSettle) return;
    const paint = () => repaint((n) => n + 1);
    const timer = setInterval(paint, active ? 250 : 1_000);
    document.addEventListener("visibilitychange", paint);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", paint);
    };
  }, [active, waitingToSettle]);

  /** Take the whole lock back, once the contract allows it. Any wallet may submit this; the ADA goes to the buyer. */
  async function refund() {
    if (wallet === undefined) return chooseWallet();
    if (settingsPolicyId === undefined) return;
    setRefundProblem(undefined);
    try {
      setRefunding("building");
      const { browserEscrow } = await loadLibrary();
      const contract = browserEscrow({ wallet, provider: "/api/chain", network, settingsPolicyId });
      const escrow = await contract.getEscrowUtxo(lockTxHash);
      if (escrow === undefined) {
        take(await api.fetchSession(lockTxHash, true));
        throw new Error("The contract no longer holds this lock: it has already been paid out or returned.");
      }
      const built = await contract.refund(escrow);
      setRefunding("signing");
      await built.sign();
      setRefunding("submitting");
      await built.submit();
      setRefundTx(built.txHash);
      // The backend checks this transaction for the settlement; it counts once it is in a block.
      void api.noteRefund(lockTxHash, built.txHash).catch(() => undefined);
    } catch (cause) {
      setRefundProblem(
        cause instanceof Error && cause.message
          ? `Nothing was moved. ${cause.message}`
          : "Nothing was moved: the wallet did not sign the transaction.",
      );
    } finally {
      setRefunding("idle");
    }
  }

  const lockLink = (
    <a href={explorerTx(network, lockTxHash)} target="_blank" rel="noreferrer">
      {shorten(lockTxHash, 10, 8)}
    </a>
  );

  // Clock, local times and the key are only known in the browser.
  if (key === undefined) {
    return <StateCard label="Session" title="Loading your session" busy center />;
  }

  if (refused !== undefined) {
    return (
      <StateCard label="Not a session" title="This lock can't be used to play" tone="lost" center>
        <p>{refused}</p>
        <p>The ADA in it is still yours: once its safe-until time has passed it can be taken back in full.</p>
        <OnChain>
          <dl className="rows">
            <div>
              <dt>Lock tx</dt>
              <dd>{lockLink}</dd>
            </div>
          </dl>
        </OnChain>
      </StateCard>
    );
  }

  if (session === undefined) {
    return listing === undefined ? (
      <StateCard label="Not found" title="No session here" tone="empty" center>
        <p>No session is known for this transaction. Start one from a machine&apos;s page.</p>
        <div className="actions">
          <Link className="btn primary" href="/marketplace">
            See all machines
          </Link>
        </div>
      </StateCard>
    ) : (
      <StateCard label="Rent · step 2 of 3" title="Locking on Cardano" busy bar center>
        <p>Usually about 20 seconds. The clock has not started.</p>
        <p className="note">Keep this page open: it picks up as soon as the network confirms your lock.</p>
        <OnChain>
          <dl className="rows">
            <div>
              <dt>Lock tx</dt>
              <dd>{lockLink}</dd>
            </div>
          </dl>
        </OnChain>
      </StateCard>
    );
  }

  const now = Date.now() + skew.current;
  // Without the key nothing is being signed here, so only delivered receipts count.
  const billed = active && typeof key === "object" ? Math.max(due, session.minutes) : session.minutes;
  const spent = billed * session.pricePerMinute;
  const back = session.lockedLovelace - spent;
  const shownElapsed = shownTime(session, now, minuteMs);
  const intoMinute = active && due < session.maxMinutes ? minuteMs - (elapsed % minuteMs) : 0;

  const refusal = events.find((event) => event.kind === "refused");
  const closing = events.find((event) => event.kind === "ended");
  // The machine gave the session up before the buyer could be let in.
  const trouble = events.some((event) => event.kind === "machine-problem");
  const claim = events.findLast((event) => event.kind === "claimed");
  // An agent that has buyers play in the browser names no Moonlight host.
  const inBrowser = events.find((event) => event.kind === "accepted")?.detail === "";

  const where = listing && (
    <>
      <Link href={`/listings/${listing.id}`}>{listing.title}</Link> · {listing.city}
    </>
  );
  const whereText = listing ? `${listing.title} · ${listing.city}. ` : "";

  const exact = settlement(session, feeBps ?? 0);
  const chain = (
    <OnChain>
      <dl className="rows">
        <div>
          <dt>Lock tx</dt>
          <dd>{lockLink}</dd>
        </div>
        {session.settledBy && (
          <div>
            <dt>Settlement tx</dt>
            <dd>
              <a href={explorerTx(network, session.settledBy)} target="_blank" rel="noreferrer">
                {shorten(session.settledBy, 10, 8)}
              </a>
            </dd>
          </div>
        )}
        {claim && claim.detail !== session.settledBy && (
          <div>
            <dt>Seller&apos;s claim tx</dt>
            <dd>
              <a href={explorerTx(network, claim.detail)} target="_blank" rel="noreferrer">
                {shorten(claim.detail, 10, 8)}
              </a>
            </dd>
          </div>
        )}
        {refundTx && refundTx !== session.settledBy && (
          <div>
            <dt>Your refund tx</dt>
            <dd>
              <a href={explorerTx(network, refundTx)} target="_blank" rel="noreferrer">
                {shorten(refundTx, 10, 8)}
              </a>
            </dd>
          </div>
        )}
        <ExactAmount label="Locked" lovelace={session.lockedLovelace} />
        <ExactAmount label="Price per minute" lovelace={session.pricePerMinute} />
        {session.minutes > 0 && (
          <>
            <ExactAmount label={`Played · ${session.minutes} min`} lovelace={exact.played} />
            {feeBps !== undefined && (
              <>
                <ExactAmount label="To the seller" lovelace={exact.seller} />
                <ExactAmount label="Platform fee" lovelace={exact.fee} />
              </>
            )}
            <ExactAmount label="Back to you" lovelace={exact.back} />
          </>
        )}
        <div>
          <dt>Session key</dt>
          <dd title={session.sessionVk}>{shorten(session.sessionVk, 10, 8)}</dd>
        </div>
        <div>
          <dt>Refundable after</dt>
          <dd>{when(session.deadline)}</dd>
        </div>
        {closing && (
          <div>
            <dt>Closed by the machine</dt>
            <dd>{closing.detail}</dd>
          </div>
        )}
      </dl>
    </OnChain>
  );

  if (session.status === "settled") {
    const paid = settlement(session, feeBps ?? 0);
    const claimed = session.minutes > 0 && claim !== undefined && claim.detail === session.settledBy;
    const returned = session.minutes === 0 || (refundTx !== undefined && refundTx === session.settledBy);
    return (
      <section className="receipt">
        <span className="hex">
          <Tick />
        </span>
        <p className="eyebrow green">{returned ? "Returned on Cardano" : "Settled on Cardano"}</p>
        <h1>
          {returned
            ? `All ${formatAda(session.lockedLovelace)} is back with you.`
            : `GG. You played ${minutesPlayed(session.minutes)}.`}
        </h1>
        <p className="lede">
          {whereText}
          {returned
            ? "Nothing was paid to the seller; the whole lock went back to your wallet."
            : claimed
              ? "The seller was paid for the minutes you played, and the rest is already back in your wallet."
              : "The contract has paid out. Check your wallet for what came back."}
        </p>

        <SettleSteps
          what={returned && refundTx === session.settledBy ? "Refund" : claimed ? "Claim" : "Settlement"}
          tx={session.settledBy ?? undefined}
          confirmed
          network={network}
        />

        <div className="receipt-card">
          <div className="stripe chroma" />
          <dl className="rows">
            <div>
              <dt>Locked</dt>
              <dd>{formatAda(session.lockedLovelace)}</dd>
            </div>
            {!returned && (
              <div>
                <dt>
                  Played · {session.minutes} min × {formatAdaPerMin(session.pricePerMinute)}
                </dt>
                <dd>−{formatAda(paid.played)}</dd>
              </div>
            )}
            {claimed && feeBps !== undefined && (
              <>
                <div className="sub">
                  <dt>to the seller</dt>
                  <dd>{adaNumber(paid.seller)}</dd>
                </div>
                <div className="sub">
                  <dt>platform fee {feeBps / 100}%</dt>
                  <dd>{adaNumber(paid.fee)}</dd>
                </div>
              </>
            )}
            {(returned || claimed) && (
              <div className="total">
                <dt>Back in your wallet</dt>
                <dd>{formatAda(returned ? session.lockedLovelace : paid.back)}</dd>
              </div>
            )}
          </dl>
        </div>

        {(rating !== null || rateable) && (
          <RateSession
            lockTxHash={lockTxHash}
            secretKey={secretKey}
            given={rating}
            onRated={(given) => {
              setRating(given);
              setRateable(false);
            }}
          />
        )}

        <div className="actions">
          {listing && (
            <span className="glow">
              <Link className="btn primary" href={`/listings/${listing.id}`}>
                Play again
              </Link>
            </span>
          )}
          <Link className="btn" href="/marketplace">
            Find another machine
          </Link>
        </div>
        {chain}
      </section>
    );
  }

  if (session.status === "ended") {
    const left = session.deadline - now;
    const open = left < 0;
    const nothing = session.minutes === 0;
    const takeBack = (
      <>
        {!open && (
          <p className="countdown" role="timer" aria-label="Time until you can take your ADA back">
            {clock(left)}
          </p>
        )}
        <div className="actions">
          <button
            type="button"
            className={open ? "btn primary" : "btn"}
            disabled={!open || refunding !== "idle" || refundTx !== undefined || settingsPolicyId === undefined}
            onClick={refund}
          >
            {refundTx !== undefined
              ? "On its way back"
              : refunding === "building"
                ? "Getting it ready"
                : refunding === "signing"
                  ? "Approve in your wallet"
                  : refunding === "submitting"
                    ? "Sending"
                    : open && wallet === undefined
                      ? "Connect wallet"
                      : "Get my ADA back"}
          </button>
          <Link className="btn" href="/marketplace">
            Find another machine
          </Link>
        </div>
        {refundTx !== undefined && (
          <>
            <SettleSteps what="Refund" tx={refundTx} confirmed={false} network={network} />
            <p className="note" role="status">
              Your wallet shows it once the transaction is in a block, usually within a minute.
            </p>
          </>
        )}
        {refundProblem && <p className="problem">{refundProblem}</p>}
      </>
    );
    return (
      <section>
        <div className="session-head">
          <div>
            <p className="eyebrow">Session ended</p>
            <h1>{where ?? "Your session"}</h1>
          </div>
          <p className="terms">
            Played {minutesPlayed(session.minutes)} of {session.maxMinutes}
          </p>
        </div>
        {refusal && (
          <p className="problem" style={{ marginBottom: 20 }}>
            The seller&apos;s machine refused this lock: {refusal.detail}. It will not be served or paid.
          </p>
        )}
        {nothing ? (
          <StateCard label="Refund" title="Nothing was played">
            <p>
              All <span className="mono">{adaNumber(session.lockedLovelace)}</span> ADA is yours.{" "}
              {open
                ? "The contract has released it; one click brings it home."
                : `The contract releases it at ${hour(session.deadline)}; after that one click brings it home.`}
            </p>
            {takeBack}
            {chain}
          </StateCard>
        ) : open ? (
          <StateCard label="Not settled in time" title="The seller did not collect" tone="slow">
            <p>
              The safe-until time has passed, so all <span className="mono">{adaNumber(session.lockedLovelace)}</span>{" "}
              ADA is yours to take back.
            </p>
            {takeBack}
            {chain}
          </StateCard>
        ) : (
          <StateCard label="Settling" title="Paying out on Cardano" busy bar>
            <p>
              You played {minutesPlayed(session.minutes)}. The seller&apos;s machine is closing the session:{" "}
              <span className="mono">{adaNumber(spent)}</span> ADA is paid for them and{" "}
              <span className="mono good">{adaNumber(back)}</span> ADA returns to your wallet in the same
              transaction. Usually under a minute.
            </p>
            <SettleSteps what="Claim" tx={claim?.detail} confirmed={false} network={network} />
            <p className="note">
              If it has not settled by {hour(session.deadline)}, you can take everything back from this page.
            </p>
            {chain}
          </StateCard>
        )}
      </section>
    );
  }

  const started = pairedAt !== null;
  const holdsKey = typeof key === "object";
  const endButton = holdsKey && (
    <button type="button" className="btn pink wide" disabled={ending} onClick={() => end(session, due)}>
      {ending ? "Ending" : "End session"}
    </button>
  );

  return (
    <section>
      <div className="session-head">
        <div>
          <p className={started ? "eyebrow pink live-mark" : "eyebrow live-mark"}>
            <span className="dot" aria-hidden="true" />
            {started ? "Live session" : "Session open · clock not started"}
          </p>
          <h1>{where ?? "Your session"}</h1>
        </div>
        <p className="terms">
          Up to {duration(session.maxMinutes)} · <span className="mono">{perHourNumber(session.pricePerMinute)}</span> ADA/h ·{" "}
          <span className="mono">{perMinuteNumber(session.pricePerMinute)}</span> ADA/min
        </p>
      </div>

      <div className={started ? "frame chroma meter" : "frame chroma meter idle"}>
        <div className="frame-in">
          <p className="timer" role="timer" aria-label="Time played">
            {clock(shownElapsed)}
          </p>
          <p className="next" role="status">
            {!started ? (
              <span className="muted">
                {inBrowser
                  ? "The clock starts when your stream does. Nothing is billed until then."
                  : "The clock starts when your device is paired. Nothing is billed until then."}
              </span>
            ) : !holdsKey ? (
              <span className="muted">
                This browser does not hold the session&apos;s key, so it cannot sign for minutes. Open the
                session in the browser that rented it.
              </span>
            ) : due >= session.maxMinutes ? (
              <span className="muted">That was the last minute you locked. Closing the session.</span>
            ) : (
              <>
                <span className="label">Next minute in</span>
                <span className="mono">{clock(intoMinute)}</span>
              </>
            )}
          </p>
          <div
            className="bar"
            role="progressbar"
            aria-label="Minutes billed out of the minutes locked"
            aria-valuemin={0}
            aria-valuemax={session.maxMinutes}
            aria-valuenow={billed}
          >
            <span className="chroma" style={{ width: `${(billed / session.maxMinutes) * 100}%` }} />
          </div>
          <dl className="money">
            <div>
              <dt>Spent</dt>
              <dd>
                {adaNumber(spent)} <small>ADA</small>
              </dd>
            </div>
            <div>
              <dt>Minutes billed</dt>
              <dd>
                {billed} <small>of {session.maxMinutes}</small>
              </dd>
            </div>
            <div className="good">
              <dt>Comes back to you</dt>
              <dd>
                {adaNumber(back)} <small>ADA</small>
              </dd>
            </div>
          </dl>
          {minuteMs !== 60_000 && (
            <p className="keep-open">Demo clock: a billed minute lasts {minuteMs / 1000} seconds here.</p>
          )}
        </div>
      </div>

      {refusal && (
        <p className="problem">
          The seller&apos;s machine refused this lock: {refusal.detail}. It will not be served or paid.
        </p>
      )}

      {listing?.steamOnly && !trouble && (
        <p className="note" style={{ marginTop: 20 }}>
          {typeof key === "object" && key.game && (
            <>
              <strong>{key.game.name}</strong> starts by itself once you have signed in to Steam.{" "}
            </>
          )}
          Only games installed on this PC can be played. New downloads are removed when your session ends.
        </p>
      )}

      <div className="pair">
        {trouble ? (
          <StateCard label="Machine problem" title="This machine couldn't start your stream." tone="lost">
            <p>End the session to get all your ADA back.</p>
            <p className="note">
              Nothing was billed. Once the session is ended, the contract releases your whole lock at the
              refundable-after time below.
            </p>
            {holdsKey ? (
              <div className="actions">
                <span className="glow">
                  <button type="button" className="btn primary big" disabled={ending} onClick={() => end(session, due)}>
                    {ending ? "Ending" : "End session"}
                  </button>
                </span>
              </div>
            ) : (
              <p className="note">Open this page in the browser that rented the session to end it.</p>
            )}
          </StateCard>
        ) : inBrowser ? (
          <PlayInBrowser
            lockTxHash={lockTxHash}
            secretKey={holdsKey ? key.secretKey : undefined}
            events={events}
            serverNow={serverNow}
            city={listing?.city}
            lost={receiptProblem}
            endButton={endButton}
          />
        ) : (
          <Pairing
            lockTxHash={lockTxHash}
            secretKey={holdsKey ? key.secretKey : undefined}
            events={events}
            pinSubmittedAt={pinSubmittedAt}
            onAnswer={take}
            problem={receiptProblem}
          />
        )}

        <section className="panel" aria-labelledby="done-title">
          <h2 id="done-title">Done playing?</h2>
          <p>
            Ending closes the stream within seconds. You pay for the minutes billed; everything else
            returns to your wallet in the same transaction.
          </p>
          <dl className="rows">
            <div>
              <dt>Locked</dt>
              <dd>{formatAda(session.lockedLovelace)}</dd>
            </div>
            <div>
              <dt>Safe until</dt>
              <dd title="If the session is never settled, you can take everything back after this time">
                {hour(session.deadline)}
              </dd>
            </div>
          </dl>
          {holdsKey ? (
            <div className="actions">{endButton}</div>
          ) : (
            <p className="note" style={{ marginTop: 16 }}>
              Ending takes the session&apos;s key too. Without it, the seller&apos;s machine closes the session
              when no receipt arrives for the next minute.
            </p>
          )}
          <p className="note" style={{ marginTop: 14 }}>
            If a session is never settled, everything you locked is yours to take back after the
            safe-until time.
          </p>
          {chain}
        </section>
      </div>
    </section>
  );
}

/** An amount as the contract counts it, to the lovelace. */
function ExactAmount({ label, lovelace }: { label: string; lovelace: number }) {
  return (
    <div>
      <dt>
        {label} <small>exact</small>
      </dt>
      <dd className="mono" title={exactLovelace(lovelace)}>
        {exactAda(lovelace)} ADA
      </dd>
    </div>
  );
}

/**
 * Where a settlement is: the claim or refund sent (with its transaction),
 * waiting for the block, confirmed. Confirmed only once the backend has seen
 * that transaction in a block spending the escrow.
 */
function SettleSteps({
  what,
  tx,
  confirmed,
  network,
}: {
  what: "Claim" | "Refund" | "Settlement";
  tx: string | undefined;
  confirmed: boolean;
  network: Network;
}) {
  const sent = tx !== undefined;
  return (
    <ol className="settle-steps" aria-label="Settlement on Cardano">
      <li className={sent ? "done" : "now"}>
        {sent ? (
          <>
            {what} sent <span className="check" aria-hidden="true">✓</span>{" "}
            <a href={explorerTx(network, tx)} target="_blank" rel="noreferrer" className="mono">
              {shorten(tx, 8, 6)} ↗
            </a>
          </>
        ) : (
          "Waiting for the seller's claim"
        )}
      </li>
      <li className={confirmed ? "done" : sent ? "now" : "todo"}>
        {confirmed ? (
          <>
            In a block <span className="check" aria-hidden="true">✓</span>
          </>
        ) : (
          "Waiting for the block"
        )}
      </li>
      <li className={confirmed ? "done" : "todo"}>
        Confirmed {confirmed && <span className="check" aria-hidden="true">✓</span>}
      </li>
    </ol>
  );
}
