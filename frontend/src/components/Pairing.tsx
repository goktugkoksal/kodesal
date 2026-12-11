"use client";

import { useState, type FormEvent } from "react";

import * as api from "@/client/api";
import { loadLibrary } from "@/client/wallet";
import type { AgentEvent } from "@/server/relay";

type Props = {
  lockTxHash: string;
  /** The session secret key, if this browser holds it. */
  secretKey: string | undefined;
  events: AgentEvent[];
  pinSubmittedAt: number | null;
  onAnswer: (answer: api.SessionAnswer) => void;
};

/**
 * Getting the buyer's Moonlight client paired with the machine: the seller's
 * agent accepts the lock and names the host, Moonlight shows a PIN, and the
 * PIN typed here travels, signed with the session key, to the agent, which
 * hands it to Sunshine.
 */
export function Pairing({ lockTxHash, secretKey, events, pinSubmittedAt, onAnswer }: Props) {
  const [pin, setPin] = useState("");
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState<string>();

  const accepted = events.find((event) => event.kind === "accepted");
  const outcome = events.findLast(
    (event) =>
      (event.kind === "paired" || event.kind === "pairing-failed") &&
      pinSubmittedAt !== null &&
      event.at >= pinSubmittedAt,
  );
  const waiting = pinSubmittedAt !== null && outcome === undefined;

  async function send(event: FormEvent) {
    event.preventDefault();
    if (secretKey === undefined) return;
    setSending(true);
    setProblem(undefined);
    try {
      const { signPin } = await loadLibrary();
      onAnswer(await api.postPin(lockTxHash, pin, signPin(secretKey, lockTxHash, pin)));
      setPin("");
    } catch (cause) {
      setProblem(`The PIN was not sent: ${(cause as Error).message}`);
    } finally {
      setSending(false);
    }
  }

  if (accepted === undefined) {
    return (
      <section className="pairing" aria-labelledby="pairing-title">
        <h2 id="pairing-title">Connect with Moonlight</h2>
        <p role="status">
          Waiting for the seller&apos;s agent to check your lock. It answers a few seconds after
          the lock is on-chain.
        </p>
      </section>
    );
  }

  return (
    <section className="pairing" aria-labelledby="pairing-title">
      <h2 id="pairing-title">Connect with Moonlight</h2>
      <ol>
        <li>
          Open Moonlight and add the host <strong className="mono">{accepted.detail}</strong>.
        </li>
        <li>Select it. Moonlight shows a four-digit PIN.</li>
        <li>Type that PIN here. The seller&apos;s agent pairs your device.</li>
      </ol>
      {secretKey === undefined ? (
        <p className="fine">
          Only the browser that locked the session holds its key and can send a PIN.
        </p>
      ) : (
        <form className="pin-form" onSubmit={send}>
          <label className="field">
            PIN from Moonlight
            <input
              className="mono"
              inputMode="numeric"
              autoComplete="off"
              pattern="[0-9]{4}"
              maxLength={4}
              required
              value={pin}
              onChange={(event) => setPin(event.target.value.replace(/\D/g, ""))}
            />
          </label>
          <button type="submit" className="button" disabled={sending || pin.length !== 4}>
            {sending ? "Sending PIN" : "Send PIN"}
          </button>
        </form>
      )}
      {problem && <p className="problem">{problem}</p>}
      <p role="status" className="pairing-status">
        {waiting && "PIN sent. The agent is pairing your device; this can take a few seconds."}
        {outcome?.kind === "paired" && "Paired. Start the stream from Moonlight."}
        {outcome?.kind === "pairing-failed" &&
          `Pairing failed: ${outcome.detail}. Select the host in Moonlight again and send the new PIN it shows.`}
      </p>
    </section>
  );
}
