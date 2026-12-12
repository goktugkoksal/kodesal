"use client";

import type { Rating, RatingTag } from "kodesal-off-chain";
import { useState } from "react";

import { BackendError, postRating } from "@/client/api";
import { loadLibrary, useWallet } from "@/client/wallet";
import { TAG_LABELS } from "@/shared/reputation";

/** The tags in the order they are offered and signed in. */
const TAGS = Object.keys(TAG_LABELS) as RatingTag[];

/**
 * The buyer's rating of a settled session: one to five stars and tags, no
 * text. It is signed with the session key this browser kept, or, where that
 * is gone, with the buyer's wallet; the backend takes it once, and only for a
 * session that settled on-chain with the seller paid.
 */
export function RateSession({
  lockTxHash,
  secretKey,
  given,
  onRated,
}: {
  lockTxHash: string;
  /** The session key's secret half, when this browser holds it. */
  secretKey: string | undefined;
  /** The rating already given, if there is one. */
  given: Rating | null;
  onRated(rating: Rating): void;
}) {
  const { wallet, address } = useWallet();
  const [stars, setStars] = useState(0);
  const [tags, setTags] = useState<RatingTag[]>([]);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();

  if (given !== null) {
    return (
      <section className="rate done" aria-label="Your rating">
        <p className="label">Your rating</p>
        <p className="stars-given" aria-label={`${given.stars} of 5 stars`}>
          {"★".repeat(given.stars)}
          <span>{"★".repeat(5 - given.stars)}</span>
        </p>
        {given.tags.length > 0 && (
          <ul className="chips">
            {given.tags.map((tag) => (
              <li key={tag}>{TAG_LABELS[tag]}</li>
            ))}
          </ul>
        )}
      </section>
    );
  }

  const canSign = secretKey !== undefined || (wallet !== undefined && address !== undefined);

  async function send() {
    const rating: Rating = { stars, tags };
    setProblem(undefined);
    setBusy(true);
    try {
      const { signRating, signRatingWithWallet } = await loadLibrary();
      const signature =
        secretKey !== undefined
          ? signRating(secretKey, lockTxHash, rating)
          : await signRatingWithWallet(wallet!, address!, lockTxHash, rating);
      onRated(await postRating(lockTxHash, { ...rating, signature }));
    } catch (cause) {
      setProblem(
        cause instanceof BackendError
          ? cause.message
          : cause instanceof Error && cause.message
            ? `Not sent. ${cause.message}`
            : "Not sent: the wallet did not sign.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="rate" aria-label="Rate this session">
      <p className="label">How was it?</p>
      <fieldset disabled={busy}>
        <div className="stars" role="radiogroup" aria-label="Stars">
          {[1, 2, 3, 4, 5].map((n) => (
            <label key={n} className={n <= stars ? "on" : undefined}>
              <input type="radio" name="stars" value={n} checked={stars === n} onChange={() => setStars(n)} />
              <span aria-hidden="true">★</span>
              <span className="visually-hidden">
                {n} {n === 1 ? "star" : "stars"}
              </span>
            </label>
          ))}
        </div>
        <div className="tag-picks">
          {TAGS.map((tag) => {
            const on = tags.includes(tag);
            return (
              <label key={tag} className={on ? "chosen" : undefined}>
                <input
                  type="checkbox"
                  checked={on}
                  onChange={() => setTags(on ? tags.filter((one) => one !== tag) : [...tags, tag])}
                />
                {TAG_LABELS[tag]}
              </label>
            );
          })}
        </div>
      </fieldset>
      <div className="actions">
        <button type="button" className="btn primary" disabled={busy || stars === 0 || !canSign} onClick={send}>
          {busy ? "Sending" : "Send rating"}
        </button>
      </div>
      <p className="note">
        {canSign
          ? "One rating per session, and it cannot be changed. It counts toward the seller's public record."
          : "Connect the wallet that paid for this session to rate it."}
      </p>
      {problem && <p className="problem">{problem}</p>}
    </section>
  );
}
