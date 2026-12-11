"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";

import * as api from "@/client/api";
import { startReceipts, type ReceiptFeed } from "@/client/receipt-feed";
import { readSessionKey, type StoredSessionKey } from "@/client/session-key";
import { loadLibrary } from "@/client/wallet";
import { Pairing } from "@/components/Pairing";
import { PlayInBrowser } from "@/components/PlayInBrowser";
import type { AgentEvent } from "@/server/relay";
import type { Session } from "@/server/sessions";
import { ada, clock, duration, explorerTx, shorten, shownTime } from "@/shared/units";

type Props = {
  lockTxHash: string;
  /** The listing the lock was made for, as far as the server or the URL knows. */
  listing: { id: string; title: string } | undefined;
  network: string;
  /** How long a billed minute lasts. */
  minuteMs: number;
  initial: api.SessionAnswer | undefined;
};

const when = (ms: number) =>
  new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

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
export function SessionMeter({ lockTxHash, listing, network, minuteMs, initial }: Props) {
  const [session, setSession] = useState<Session | undefined>(initial?.session);
  const [events, setEvents] = useState<AgentEvent[]>(initial?.events ?? []);
  const [pinSubmittedAt, setPinSubmittedAt] = useState(initial?.pinSubmittedAt ?? null);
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
  useEffect(() => {
    if (!active) return;
    const paint = () => repaint((n) => n + 1);
    const timer = setInterval(paint, 250);
    document.addEventListener("visibilitychange", paint);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", paint);
    };
  }, [active]);

  const lockLink = (
    <a href={explorerTx(network, lockTxHash)} target="_blank" rel="noreferrer" className="mono">
      {shorten(lockTxHash, 10, 8)}
    </a>
  );

  // Clock, local times and the key are only known in the browser.
  if (key === undefined) {
    return (
      <section className="meter-page">
        <h1>Loading the session</h1>
      </section>
    );
  }

  if (refused !== undefined) {
    return (
      <section className="meter-page">
        <h1>This lock cannot be used for a session</h1>
        <p className="problem">{refused}</p>
        <p>
          The ADA in lock transaction {lockLink} is still yours: after the deadline in its datum it
          can be refunded in full.
        </p>
      </section>
    );
  }

  if (session === undefined) {
    return (
      <section className="meter-page">
        <h1>Waiting for your lock to reach a block</h1>
        <div className="meter idle" role="status">
          <p className="meter-clock mono">--:--</p>
          <p className="meter-note">
            {listing === undefined
              ? "No session is known for this transaction. Start one from a station's page."
              : "This usually takes under a minute. Nothing is billed until you are connected."}
          </p>
        </div>
        <p>Lock transaction {lockLink}</p>
      </section>
    );
  }

  // Without the key nothing is being signed here, so only delivered receipts count.
  const billed = active && typeof key === "object" ? Math.max(due, session.minutes) : session.minutes;
  const spent = billed * session.pricePerMinute;
  const back = session.lockedLovelace - spent;
  const shownElapsed = shownTime(session, Date.now() + skew.current, minuteMs);
  const intoMinute = active && due < session.maxMinutes ? minuteMs - (elapsed % minuteMs) : 0;

  const refusal = events.find((event) => event.kind === "refused");
  const closing = events.find((event) => event.kind === "ended");
  const claim = events.findLast((event) => event.kind === "claimed");
  // An agent that has buyers play in the browser names no Moonlight host.
  const inBrowser = events.find((event) => event.kind === "accepted")?.detail === "";

  return (
    <section className="meter-page">
      <h1>
        {active
          ? pairedAt === null
            ? "Session open"
            : "Session running"
          : session.status === "ended"
            ? "Session ended"
            : "Session settled"}
        {listing && (
          <>
            {" "}
            on <Link href={`/listings/${listing.id}`}>{listing.title}</Link>
          </>
        )}
      </h1>

      <div className={!active ? "meter stopped" : pairedAt === null ? "meter idle" : "meter"}>
        <p className="meter-clock mono" role="timer" aria-label="Time used">
          {clock(shownElapsed)}
        </p>
        <dl className="meter-figures">
          <div>
            <dt>Spent</dt>
            <dd>
              <span className="mono">{ada(spent)}</span> ADA
            </dd>
          </div>
          <div>
            <dt>Minutes billed</dt>
            <dd>
              <span className="mono">{billed}</span> of {session.maxMinutes}
            </dd>
          </div>
          <div>
            <dt>Comes back to you</dt>
            <dd>
              <span className="mono">{ada(back)}</span> ADA
            </dd>
          </div>
        </dl>
        <progress
          className="meter-bar"
          max={session.maxMinutes}
          value={billed}
          aria-label="Minutes billed out of the minutes locked"
        />
        {active && (
          <p className="meter-note" role="status">
            {pairedAt === null
              ? inBrowser
                ? "The clock starts when your stream does. Until then nothing is billed."
                : "The clock starts when your device is paired. Until then nothing is billed."
              : key === "missing"
                ? "This browser does not hold the session key, so it cannot sign receipts. Open the session in the browser that locked it."
                : session.minutes === 0
                  ? `First receipt in ${clock(intoMinute)}.`
                  : `Receipt for minute ${session.minutes} signed and delivered. Next in ${clock(intoMinute)}.`}
          </p>
        )}
        {active && typeof key === "object" && (
          <p className="meter-note keep-open">
            Keep this page open while you play: it signs a receipt every minute, and the seller&apos;s
            agent closes a session whose receipts stop. It can sit in a background tab; do not close
            it or put the computer to sleep.
          </p>
        )}
        {minuteMs !== 60_000 && (
          <p className="meter-note">Demo clock: a billed minute lasts {minuteMs / 1000} seconds here.</p>
        )}
      </div>

      {receiptProblem && <p className="problem">{receiptProblem}</p>}

      {active &&
        (inBrowser ? (
          <PlayInBrowser
            lockTxHash={lockTxHash}
            secretKey={typeof key === "object" ? key.secretKey : undefined}
            events={events}
            serverNow={serverNow}
          />
        ) : (
          <Pairing
            lockTxHash={lockTxHash}
            secretKey={typeof key === "object" ? key.secretKey : undefined}
            events={events}
            pinSubmittedAt={pinSubmittedAt}
            onAnswer={take}
          />
        ))}

      {active && typeof key === "object" && (
        <button type="button" className="button big" disabled={ending} onClick={() => end(session, due)}>
          {ending ? "Ending" : "End session"}
        </button>
      )}
      {active && key === "missing" && (
        <p className="fine">
          Ending a session takes its key too. Without it, the seller&apos;s agent closes the
          session when no receipt arrives for the next minute.
        </p>
      )}

      {refusal && (
        <p className="problem">
          The seller&apos;s agent refused this lock: {refusal.detail}. It will not be served or
          claimed.
        </p>
      )}
      {closing && <p className="outcome">The seller&apos;s agent closed the session: {closing.detail}.</p>}
      {claim && (
        <p className="outcome">
          The seller&apos;s agent submitted the claim:{" "}
          <a href={explorerTx(network, claim.detail)} target="_blank" rel="noreferrer" className="mono">
            {shorten(claim.detail, 10, 8)}
          </a>
        </p>
      )}

      {session.status === "ended" && (
        <p className="outcome">
          {session.minutes === 0
            ? `No full minute was used, so there is no receipt and the seller has nothing to claim. All ${ada(session.lockedLovelace)} ADA can be refunded to you after ${when(session.deadline)}.`
            : `Your last receipt is for ${duration(session.minutes)}. When the seller's agent closes the escrow, ${ada(spent)} ADA is paid out and ${ada(back)} ADA returns to your wallet in the same transaction. If nobody closes it by ${when(session.deadline)}, you can refund all of it.`}
        </p>
      )}
      {session.status === "settled" && (
        <p className="outcome">
          {session.settledBy === claim?.detail ? "The claim is" : "The escrow was claimed or refunded"}{" "}
          on-chain
          {session.settledBy && (
            <>
              {" "}in transaction{" "}
              <a href={explorerTx(network, session.settledBy)} target="_blank" rel="noreferrer" className="mono">
                {shorten(session.settledBy)}
              </a>
            </>
          )}
          . Check your wallet for the {ada(back)} ADA that was not used.
        </p>
      )}

      <dl className="specs wide">
        <dt>Lock transaction</dt>
        <dd>{lockLink}</dd>
        <dt>Locked</dt>
        <dd>
          {ada(session.lockedLovelace)} ADA for up to {duration(session.maxMinutes)}
        </dd>
        <dt>Rate</dt>
        <dd>{ada(session.pricePerMinute)} ADA per minute</dd>
        <dt>Refundable after</dt>
        <dd>{when(session.deadline)}</dd>
        <dt>Session public key</dt>
        <dd className="mono" title={session.sessionVk}>
          {shorten(session.sessionVk, 10, 8)}
        </dd>
      </dl>
    </section>
  );
}
