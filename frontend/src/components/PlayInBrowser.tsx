"use client";

import { useEffect, useState } from "react";

import * as api from "@/client/api";
import { loadLibrary } from "@/client/wallet";
import type { AgentEvent } from "@/server/relay";

type Props = {
  lockTxHash: string;
  /** The session secret key, if this browser holds it. */
  secretKey: string | undefined;
  events: AgentEvent[];
  /** The backend's clock, which a request for the invite is timed by. */
  serverNow: () => number;
};

/**
 * Playing in the browser: the seller's agent makes an invite for the session,
 * a link to the machine's stream page and a PIN to type there. Both are
 * fetched with a request signed by the session key, so only the browser that
 * locked the session is shown them. They stay in this component's memory and
 * are never stored.
 */
export function PlayInBrowser({ lockTxHash, secretKey, events, serverNow }: Props) {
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
      <section className="pairing" aria-labelledby="play-title">
        <h2 id="play-title">Play in your browser</h2>
        <p className="fine">
          Only the browser that locked the session holds its key and is shown the link to the
          stream. Open this page there.
        </p>
      </section>
    );
  }

  // A link is opened only if it is a web address, whatever the agent sent.
  const link = invite !== undefined && /^https?:\/\//i.test(invite.url) ? invite.url : undefined;

  return (
    <section className="pairing" aria-labelledby="play-title">
      <h2 id="play-title">Play in your browser</h2>
      {link === undefined || invite === undefined ? (
        <p role="status">
          {madeAt === undefined
            ? "The seller's agent is preparing the stream for you. This takes a few seconds."
            : "Fetching your link to the stream."}
        </p>
      ) : (
        <>
          <ol>
            <li>Open the stream. It comes up in a new tab, straight from the seller&apos;s machine.</li>
            <li>
              Type this PIN there: <strong className="mono invite-pin">{invite.pin}</strong>{" "}
              <button type="button" className="link-button" onClick={() => copy(invite.pin)}>
                {copied ? "Copied" : "Copy PIN"}
              </button>
            </li>
            <li>Press Join. The clock starts when the stream does.</li>
          </ol>
          <a className="button" href={link} target="_blank" rel="noopener noreferrer">
            Play in browser
          </a>
          <p className="fine">
            The link and PIN are yours alone and work on one device. They stop working when the
            session ends.
          </p>
        </>
      )}
      {problem && <p className="problem">{problem}</p>}
      <p role="status" className="pairing-status">
        {playing && "Your stream is running. Come back to this tab to end the session."}
      </p>
    </section>
  );
}
