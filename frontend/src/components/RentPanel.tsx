"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { forgetSessionKey, saveSessionKey } from "@/client/session-key";
import { loadLibrary, useWallet } from "@/client/wallet";
import type { Network } from "@/server/config";
import type { Listing } from "@/server/listings";
import { ada, duration } from "@/shared/units";

import { chooseWallet } from "./WalletButton";

const PRESETS = [15, 30, 60, 120, 180, 240];

type Step = "idle" | "building" | "signing" | "submitting";

const STEP_LABEL: Record<Exclude<Step, "idle">, string> = {
  building: "Building the transaction",
  signing: "Waiting for your wallet",
  submitting: "Submitting",
};

/**
 * Pick a duration and lock its full price in the escrow. The session key
 * pair is made here, in the browser: only its public half goes into the
 * transaction, and the secret half is kept in this browser to sign receipts.
 */
export function RentPanel(props: {
  listing: Listing & { seller: string };
  network: Network;
  settingsPolicyId: string;
}) {
  const { listing, network, settingsPolicyId } = props;
  const { wallet } = useWallet();
  const router = useRouter();
  const presets = PRESETS.filter((minutes) => minutes <= listing.maxMinutes);
  const [minutes, setMinutes] = useState(presets.includes(60) ? 60 : presets[0] ?? listing.maxMinutes);
  const [step, setStep] = useState<Step>("idle");
  const [problem, setProblem] = useState<string>();
  const total = listing.pricePerMinute * minutes;

  async function lock() {
    if (wallet === undefined) return chooseWallet();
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
      // Kept before anything is signed: once the lock is on-chain, this key
      // is the only way to sign receipts for it.
      lockTxHash = built.txHash;
      saveSessionKey(lockTxHash, { ...key, listingId: listing.id });

      setStep("signing");
      await built.sign();
      setStep("submitting");
      await built.submit();
      router.push(`/sessions/${lockTxHash}?listing=${encodeURIComponent(listing.id)}`);
    } catch (cause) {
      if (lockTxHash !== undefined) forgetSessionKey(lockTxHash);
      setStep("idle");
      setProblem(
        cause instanceof Error && cause.message
          ? `Nothing was locked. ${cause.message}`
          : "Nothing was locked: the wallet did not sign the transaction.",
      );
    }
  }

  return (
    <div className="rent-body">
      <fieldset className="durations" disabled={step !== "idle"}>
        <legend>How long, at most?</legend>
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
      </fieldset>

      <dl className="sum">
        <dt>Locked in escrow</dt>
        <dd>
          <span className="mono">{ada(total)}</span> ADA
        </dd>
      </dl>
      <p className="fine">
        You pay for the minutes you use. Whatever is left of the {ada(total)} ADA returns to your
        wallet when the session is closed.
      </p>

      <button
        type="button"
        className="button big"
        onClick={lock}
        disabled={step !== "idle" || !listing.online || !listing.open || listing.inUse}
      >
        {step !== "idle"
          ? STEP_LABEL[step]
          : !listing.online
            ? "Offline right now"
            : listing.inUse
              ? "In use right now"
            : !listing.open
              ? "Closed right now"
            : wallet === undefined
              ? "Connect wallet to rent"
              : `Lock ${ada(total)} ADA and start`}
      </button>
      {problem && <p className="problem">{problem}</p>}
    </div>
  );
}
