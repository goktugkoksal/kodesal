"use client";

import { useEffect, useState, type ReactNode } from "react";

import * as api from "@/client/api";
import { loadLibrary } from "@/client/wallet";
import type { AgentEvent } from "@/server/relay";

import { StateCard } from "./ui";

type Props = {
  lockTxHash: string;
  /** The session secret key, if this browser holds it. */
  secretKey: string | undefined;
  events: AgentEvent[];
  /** The backend's clock, which a request for the invite is timed by. */
  serverNow: () => number;
  /** Where the machine is, for the waiting text. */
  city: string | undefined;
  /** Why this page lost touch with the session, when it has. */
  lost: string | undefined;
  /** The button that ends the session, offered again when touch is lost. */
  endButton: ReactNode;
};

/**
 * Playing in the browser: the seller's agent makes an invite for the session,
 * a link to the machine's stream page and a PIN to type there. The link opens
 * in a tab of its own: MoonlightWeb's pages refuse to be framed
 * (X-Frame-Options: DENY, frame-ancestors 'none'), so the stream cannot sit
 * inside this page. Both are
 * fetched with a request signed by the session key, so only the browser that
 * locked the session is shown them. They stay in this component's memory and
 * are never stored.
 */
export function PlayInBrowser({ lockTxHash, secretKey, events, serverNow, city, lost, endButton }: Props) {
  const [invite, setInvite] = useState<api.Invite>();
  const [problem, setProblem] = useState<string>();
  const [copied, setCopied] = useState(false);

  const madeAt = events.findLast((event) => event.kind === "invite")?.at;
  const playing = events.some((event) => event.kind === "paired");

  useEffect(() => {
    if (madeAt === undefined || secretKey === undefined) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const attempt = async () => {
      try {
        const { signInviteRequest } = await loadLibrary();
        const at = Math.round(serverNow());
        const answer = await api.fetchInvite(lockTxHash, at, signInviteRequest(secretKey, lockTxHash, at));
        if (stopped) return;
        setInvite(answer);
        setProblem(undefined);
      } catch (cause) {
        if (stopped) return;
        setProblem(`The link could not be fetched (${(cause as Error).message}). Trying again.`);
        timer = setTimeout(attempt, 5_000);
      }
    };
    void attempt();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [madeAt, secretKey, lockTxHash, serverNow]);

  async function copy(pin: string) {
    try {
      await navigator.clipboard.writeText(pin);
      setCopied(true);
      setTimeout(() => setCopied(false), 2_000);
    } catch {
      // No clipboard here; the PIN is on the page to be typed.
    }
  }

  if (secretKey === undefined) {
    return (
      <section className="panel" aria-labelledby="play-title">
        <h2 id="play-title">Your stream</h2>
        <p>
          Only the browser that rented this session holds its key and is shown the way into the
          stream. Open this page there.
        </p>
      </section>
    );
  }

  // A link is opened only if it is a web address, whatever the agent sent.
  const link = invite !== undefined && /^https?:\/\//i.test(invite.url) ? invite.url : undefined;

  if (link === undefined || invite === undefined) {
    return (
      <StateCard label="Rent · step 3 of 3" title="Preparing your stream" busy>
        <p>
          {madeAt === undefined
            ? `The machine${city ? ` in ${city}` : ""} checked your lock and is opening a private link for you. A few seconds.`
            : "Your private link is ready. Fetching it."}
        </p>
        <p className="note">
          Still waiting after a minute? Nothing is billed while you wait. If you end the session now,
          all of it is yours again at the safe-until time.
        </p>
        {problem && <p className="problem">{problem}</p>}
      </StateCard>
    );
  }

  if (lost !== undefined) {
    return (
      <StateCard label="Connection lost" title="Connection lost. Your ADA is safe." tone="lost">
        <p>
          It stays locked in the contract. Reopen the stream, or end the session and keep what you
          did not play.
        </p>
        <p className="note">{lost}</p>
        <div className="actions">
          <span className="glow">
            <a className="btn primary" href={link} target="_blank" rel="noopener noreferrer">
              Reopen stream
            </a>
          </span>
          {endButton}
        </div>
      </StateCard>
    );
  }

  return (
    <section className="panel" aria-labelledby="play-title">
      <h2 id="play-title">Your stream</h2>
      <p>
        Opens in a new tab, straight from the seller&apos;s machine. Keep this page open: it signs one
        receipt per minute.
      </p>
      <div className="pin">
        <div className="pin-box">
          <span className="label">PIN</span>
          <strong className="pin-digits">{invite.pin}</strong>
        </div>
        <button type="button" className="btn" onClick={() => copy(invite.pin)} aria-label="Copy the PIN">
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <div className="actions">
        <span className="glow" style={{ flex: 1 }}>
          <a className="btn primary big wide" href={link} target="_blank" rel="noopener noreferrer">
            Open stream
          </a>
        </span>
      </div>
      <p className="note" style={{ marginTop: 14 }}>
        Type the PIN on the stream page and press Join; the clock starts when the stream does. The
        link and PIN are yours alone and stop working when the session ends. This page can sit in a
        background tab, but do not close it or let the computer sleep.
      </p>
      <p className="note">
        Streaming by{" "}
        <a href="https://github.com/linckosz/moonlight-web" target="_blank" rel="noopener noreferrer">
          MoonlightWeb
        </a>{" "}
        (GPL-3.0): video and input go directly between your browser and the machine.
      </p>
      {problem && <p className="problem">{problem}</p>}
      <p role="status" className="status-line">
        {copied ? "PIN copied." : playing ? "Your stream is running. Come back to this tab to end the session." : ""}
      </p>
    </section>
  );
}
