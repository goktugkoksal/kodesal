"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import { forgetSessionKey, saveSessionKey } from "@/client/session-key";
import { loadLibrary, useWallet } from "@/client/wallet";
import type { Network } from "@/server/config";
import type { Listing } from "@/server/listings";
import { ownsListing } from "@/shared/identity";
import { exampleMinutes } from "@/shared/money";
import { adaNumber, formatAda } from "@/shared/format";
import { duration, durationChoices } from "@/shared/units";

import { Spinner } from "./ui";
import { chooseWallet } from "./WalletButton";

type Step = "idle" | "building" | "signing" | "submitting";

/** After this long without an answer from the chain, say so and offer to start over. */
const SLOW_AFTER_MS = 15_000;
/** What a lock transaction costs in network fees, roughly. */
const LOCK_FEE_LOVELACE = 200_000;

/** Steam's own picture of a game, as its store shows it. */
const headerImage = (appId: number) => `https://cdn.cloudflare.steamstatic.com/steam/apps/${appId}/header.jpg`;

/**
 * Pick a duration, on a Steam machine a game too, and lock the full price in the escrow. The session key
 * pair is made here, in the browser: only its public half goes into the
 * transaction, and the secret half is kept in this browser to sign receipts.
 */
export function RentPanel(props: {
  listing: Listing & { seller: string };
  network: Network;
  settingsPolicyId: string;
}) {
  const { listing, network, settingsPolicyId } = props;
  const { wallet, keyHash } = useWallet();
  const router = useRouter();
  const presets = durationChoices(listing.maxMinutes);
  const [minutes, setMinutes] = useState(presets.includes(60) ? 60 : presets[0] ?? listing.maxMinutes);
  // The game to have started after the Steam sign-in; undefined: just Steam.
  const [appId, setAppId] = useState<number>();
  const game = listing.steamOnly ? listing.steam.find((one) => one.appId === appId) : undefined;
  const [step, setStep] = useState<Step>("idle");
  const [problem, setProblem] = useState<string>();
  const [waited, setWaited] = useState(0);
  const [tries, setTries] = useState(0);
  // Each press of the button is its own attempt; one that was given up on
  // must not go on to ask the wallet for anything.
  const attempt = useRef(0);
  const total = listing.pricePerMinute * minutes;
  const example = exampleMinutes(minutes);

  // Count the seconds spent waiting for the chain, before the wallet is asked.
  useEffect(() => {
    setWaited(0);
    if (step !== "building") return;
    const started = Date.now();
    const timer = setInterval(() => setWaited(Date.now() - started), 1_000);
    return () => clearInterval(timer);
  }, [step, tries]);

  async function lock() {
    if (wallet === undefined) return chooseWallet();
    const mine = ++attempt.current;
    const current = () => attempt.current === mine;
    setTries(mine);
    setProblem(undefined);
    let lockTxHash: string | undefined;
    try {
      setStep("building");
      const { browserEscrow, generateSessionKey } = await loadLibrary();
      const key = generateSessionKey();
      const contract = browserEscrow({ wallet, provider: "/api/chain", network, settingsPolicyId });
      const built = await contract.lock({
        seller: listing.seller,
        claimKey: listing.claimKey,
        sessionVk: key.publicKey,
        pricePerMinute: BigInt(listing.pricePerMinute),
        maxMinutes: minutes,
        listingId: listing.id,
      });
      if (!current()) return;
      // Kept before anything is signed: once the lock is on-chain, this key
      // is the only way to sign receipts for it.
      lockTxHash = built.txHash;
      saveSessionKey(lockTxHash, { ...key, listingId: listing.id, ...(game && { game }) });

      setStep("signing");
      await built.sign();
      setStep("submitting");
      await built.submit();
      router.push(`/sessions/${lockTxHash}?listing=${encodeURIComponent(listing.id)}`);
    } catch (cause) {
      if (lockTxHash !== undefined) forgetSessionKey(lockTxHash);
      if (!current()) return;
      setStep("idle");
      setProblem(
        cause instanceof Error && cause.message
          ? `Nothing was locked. ${cause.message}`
          : "Nothing was locked: the wallet did not sign the transaction.",
      );
    }
  }

  /** Give up on an attempt the wallet has not been asked about yet. */
  function cancel() {
    attempt.current++;
    setStep("idle");
  }

  if (step === "building" && waited >= SLOW_AFTER_MS) {
    return (
      <div className="state slow" role="status">
        <p className="label">Slow network</p>
        <h2>Cardano is answering slowly</h2>
        <p>
          We are still waiting for the network ({Math.floor(waited / 1000)} s so far). Your wallet is
          untouched until you approve.
        </p>
        <div className="actions">
          <button type="button" className="btn orange" onClick={lock}>
            Try again
          </button>
          <button type="button" className="btn" onClick={cancel}>
            Cancel
          </button>
        </div>
      </div>
    );
  }

  if (step !== "idle") {
    const locking = step === "submitting";
    return (
      <div className="state" role="status">
        <p className="label">
          <Spinner />
          Rent · step {locking ? 2 : 1} of 3
        </p>
        <h2>{locking ? "Locking on Cardano" : step === "signing" ? "Approve in your wallet" : "Getting your lock ready"}</h2>
        {locking && (
          <div className="bar waiting" aria-hidden="true">
            <span className="chroma" />
          </div>
        )}
        {step === "building" && <p>Checking the network before your wallet is asked. A few seconds.</p>}
        {step === "signing" && (
          <>
            <p>
              Your wallet opened a window to lock <span className="mono">{adaNumber(total)}</span> ADA. Nothing is
              spent until you play.
            </p>
            <p className="note">Don&apos;t see it? Click the wallet icon in your browser bar.</p>
          </>
        )}
        {locking && <p>Usually about 20 seconds. The clock has not started.</p>}
      </div>
    );
  }

  // Nobody rents their own machine: the seller's wallet is shown the way to
  // manage it. Its agent would refuse the lock anyway.
  if (ownsListing(keyHash, listing)) {
    return (
      <div className="state" role="status">
        <p className="label">Your machine</p>
        <h2>This wallet is its seller</h2>
        <p>
          You can&apos;t rent your own machine: its agent refuses a lock from the wallet it pays. Change its
          price, pause it and see what it earned under My machines.
        </p>
        <div className="actions">
          <Link className="btn pink" href="/machines/mine">
            Manage
          </Link>
          <Link className="btn" href={`/sell/${encodeURIComponent(listing.id)}`}>
            Hours &amp; agent funds
          </Link>
        </div>
      </div>
    );
  }

  const blocked = !listing.online || !listing.open || listing.inUse || listing.paused || listing.starting;

  return (
    <>
      <fieldset>
        <legend>Play up to</legend>
        <div className="choices">
          {presets.map((preset) => (
            <label key={preset} className={preset === minutes ? "chosen" : undefined}>
              <input
                type="radio"
                name="minutes"
                value={preset}
                checked={preset === minutes}
                onChange={() => setMinutes(preset)}
              />
              {duration(preset)}
            </label>
          ))}
        </div>
      </fieldset>

      {listing.steamOnly && listing.steam.length > 0 && (
        <fieldset>
          <legend>Start with</legend>
          <div className="games">
            <label className={game === undefined ? "chosen" : undefined}>
              <input type="radio" name="game" checked={game === undefined} onChange={() => setAppId(undefined)} />
              <span className="game-art steam" aria-hidden="true" />
              <span>Just open Steam</span>
            </label>
            {listing.steam.map((one) => (
              <label key={one.appId} className={one.appId === game?.appId ? "chosen" : undefined}>
                <input
                  type="radio"
                  name="game"
                  checked={one.appId === game?.appId}
                  onChange={() => setAppId(one.appId)}
                />
                <span className="game-art" aria-hidden="true">
                  {/* A game Steam has no picture for keeps the empty frame. */}
                  <img
                    src={headerImage(one.appId)}
                    alt=""
                    width={92}
                    height={43}
                    loading="lazy"
                    onError={(event) => {
                      event.currentTarget.style.visibility = "hidden";
                    }}
                  />
                </span>
                <span>{one.name}</span>
              </label>
            ))}
          </div>
          <p className="note" style={{ marginTop: 10 }}>
            Installed on this PC. You need to own it on Steam.
            {game && <> It starts by itself once you have signed in to Steam.</>}
          </p>
        </fieldset>
      )}

      <dl className="rows box">
        <div>
          <dt>Locked now</dt>
          <dd>{formatAda(total)}</dd>
        </div>
        <div>
          <dt>Network fee</dt>
          <dd>≈ {formatAda(LOCK_FEE_LOVELACE)}</dd>
        </div>
        {example !== undefined && (
          <div className="good">
            <dt>Play {duration(example)}, get back</dt>
            <dd>{formatAda(total - example * listing.pricePerMinute)}</dd>
          </div>
        )}
      </dl>

      <span className="glow">
        <button type="button" className="btn primary big wide" onClick={lock} disabled={blocked}>
          {!listing.online
            ? "Offline right now"
            : listing.inUse
              ? "In use right now"
              : listing.starting
                ? "Starting up, back in a moment"
                : listing.paused
                ? "Paused by the seller"
                : !listing.open
                ? "Closed right now"
                : wallet === undefined
                  ? "Connect wallet"
                  : "Rent & play"}
        </button>
      </span>
      {problem && <p className="problem" style={{ marginTop: 0 }}>{problem}</p>}
      <p className="note">One approval in your wallet. End anytime; unused ADA comes straight back.</p>
      {listing.steamOnly && (
        <p className="note">
          Only games installed on this PC can be played. New downloads are removed when your session ends.
        </p>
      )}
    </>
  );
}
