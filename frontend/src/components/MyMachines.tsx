"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

import { BackendError, fetchMachines, postTerms, type OwnMachine } from "@/client/api";
import { loadLibrary, useWallet } from "@/client/wallet";
import type { Network } from "@/server/config";
import type { Listing } from "@/server/listings";
import type { SellerSummary } from "@/server/reputation";
import { cpuLabel, machineName, MAX_MACHINE_NAME } from "@/shared/hardware";
import { ago } from "@/shared/money";
import { formatAda, perHourNumber } from "@/shared/format";
import { duration, explorerTx, perMinute, presence, shorten, timeOfDay } from "@/shared/units";

import { FundAgent } from "./FundAgent";
import { Machine } from "./Machine";
import { PriceInput } from "./PriceInput";
import { PresenceBadge, StateCard } from "./ui";
import { chooseWallet } from "./WalletButton";

const RENTALS = [30, 60, 120, 180, 240, 480];
const REFRESH_MS = 15_000;
const MIN_PER_MINUTE = 10_000;

const day = (at: number) => new Date(at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

type Answer = { machines: OwnMachine[]; seller: SellerSummary | null; now: number; of: string };

/**
 * The machines the connected wallet is the seller of: each as buyers see it,
 * with what the seller may change (name, price, longest rental, paused or
 * available), what only the machine's agent or a new onboarding changes, and
 * what it has earned. Every change is signed with the seller's wallet; the
 * backend takes it from nobody else.
 */
export function MyMachines({ network, canFund }: { network: Network; canFund: boolean }) {
  const { address, installed } = useWallet();
  const [answer, setAnswer] = useState<Answer>();
  const [failed, setFailed] = useState(false);

  const load = useCallback(() => {
    if (address === undefined) return;
    fetchMachines(address).then(
      (found) => {
        setFailed(false);
        setAnswer({ ...found, of: address });
      },
      () => setFailed(true),
    );
  }, [address]);

  useEffect(() => {
    load();
    const timer = setInterval(load, REFRESH_MS);
    return () => clearInterval(timer);
  }, [load]);

  const current = answer !== undefined && answer.of === address ? answer : undefined;

  return (
    <section>
      <p className="eyebrow pink">Your GPU, earning</p>
      <h1>My machines</h1>
      <p className="lede">
        Each change is signed with your wallet: a signature, not a payment.
      </p>
      {address === undefined ? (
        <div className="section">
          <StateCard label="No wallet" title="Connect the wallet your machines pay" tone="empty">
            <p>
              {installed?.length === 0
                ? "No Cardano wallet was found in this browser."
                : "Your machines are found by the wallet they pay, so connect that one."}
            </p>
            <div className="actions">
              <button type="button" className="btn primary" onClick={chooseWallet}>
                Connect wallet
              </button>
            </div>
          </StateCard>
        </div>
      ) : current === undefined ? (
        <div className="section">
          {failed ? (
            <StateCard label="Not loaded" title="Your machines could not be read" tone="slow">
              <div className="actions">
                <button type="button" className="btn orange" onClick={load}>
                  Try again
                </button>
              </div>
            </StateCard>
          ) : (
            <StateCard label="Machines" title="Looking for your machines" busy />
          )}
        </div>
      ) : current.machines.length === 0 ? (
        <div className="section">
          <StateCard label="Nothing yet" title="No machine pays this wallet" tone="empty">
            <p>
              A machine shows here once you have signed for it from the link its setup printed. Connected the
              wrong wallet? Switch to the one you are paid to.
            </p>
            <div className="actions">
              <Link className="btn pink" href="/sell">
                Become a seller
              </Link>
            </div>
          </StateCard>
        </div>
      ) : (
        current.machines.map((machine) => (
          <MachineManager
            key={machine.listing.id}
            machine={machine}
            seller={current.seller ?? undefined}
            now={current.now}
            network={network}
            canFund={canFund}
            onSaved={load}
          />
        ))
      )}
    </section>
  );
}

type Busy = "idle" | "signing" | "saving";

export function MachineManager({
  machine,
  seller,
  now,
  network,
  canFund,
  onSaved,
}: {
  machine: OwnMachine;
  seller: SellerSummary | undefined;
  now: number;
  network: Network;
  canFund: boolean;
  onSaved(): void;
}) {
  const { wallet, address } = useWallet();
  // The listing as last saved here, until the next look at the marketplace brings the same.
  const [saved, setSaved] = useState<Listing>();
  const listing = saved !== undefined && saved.id === machine.listing.id ? { ...machine.listing, ...termsOf(saved) } : machine.listing;

  const [name, setName] = useState(listing.name);
  const [price, setPrice] = useState(perHourNumber(listing.pricePerMinute));
  const [maxMinutes, setMaxMinutes] = useState(listing.maxMinutes);
  const [paused, setPaused] = useState(listing.paused);
  const [busy, setBusy] = useState<Busy>("idle");
  const [problem, setProblem] = useState<string>();
  const [done, setDone] = useState(false);

  const hourly = Number(price);
  const priceOk = Number.isFinite(hourly) && perMinute(hourly) >= MIN_PER_MINUTE;
  const draft: Listing = {
    ...listing,
    name: name.trim(),
    title: machineName(name, listing.gpu),
    pricePerMinute: priceOk ? perMinute(hourly) : listing.pricePerMinute,
    maxMinutes,
    paused,
  };
  const changed =
    draft.name !== listing.name ||
    draft.pricePerMinute !== listing.pricePerMinute ||
    draft.maxMinutes !== listing.maxMinutes ||
    draft.paused !== listing.paused;
  const state = presence(listing);

  async function save() {
    if (wallet === undefined || address === undefined) return chooseWallet();
    if (listing.seller === null) return;
    setProblem(undefined);
    setDone(false);
    try {
      setBusy("signing");
      const { signSellerTerms } = await loadLibrary();
      const terms = {
        claimKey: listing.claimKey,
        // The address the listing was bound to; this wallet's key signs for it.
        payout: listing.seller,
        listingId: listing.id,
        pricePerMinute: draft.pricePerMinute,
        maxMinutes: draft.maxMinutes,
        openFrom: listing.openFrom,
        openTo: listing.openTo,
        name: draft.name,
        // The time is also what keeps these terms from being sent again later.
        at: Date.now(),
        paused: draft.paused,
      };
      const signature = await signSellerTerms(wallet, address, terms);
      setBusy("saving");
      setSaved(await postTerms(listing.id, { ...terms, signature }));
      setDone(true);
      onSaved();
    } catch (cause) {
      setProblem(
        cause instanceof BackendError
          ? cause.message
          : cause instanceof Error && cause.message
            ? `Nothing was saved. ${cause.message}`
            : "Nothing was saved: the wallet did not sign.",
      );
    } finally {
      setBusy("idle");
    }
  }

  const heading = `machine-${listing.id}`;
  return (
    <article className="manage" aria-labelledby={heading}>
      <header className="manage-head">
        <h2 id={heading}>{listing.title}</h2>
        <PresenceBadge listing={listing} />
      </header>

      <div className="manage-top">
        <section className="tile" aria-label="Status">
          <p className="label">Status</p>
          <p className="tile-value">{state}</p>
          <p className="note">
            {state === "Offline"
              ? `Last seen ${ago(listing.lastSeenAt, now)}`
              : state === "Paused"
                ? "Nobody can rent it"
                : state === "In use"
                  ? "Someone is playing"
                  : state === "Starting up"
                    ? "Steam is installing or updating; buyers can rent it once it's ready"
                  : state === "Closed now"
                    ? `Open ${timeOfDay(listing.openFrom)}–${timeOfDay(listing.openTo)} UTC`
                    : "Buyers can rent it"}
          </p>
        </section>
        <section className="tile" aria-label="Earnings">
          <p className="label">Earned</p>
          <p className="tile-value mono">{formatAda(machine.earned)}</p>
          <p className="note">
            {machine.claims.length} {machine.claims.length === 1 ? "session" : "sessions"} paid out
          </p>
        </section>
        <section className="tile" aria-label="Agent">
          <p className="label">Agent</p>
          <FundAgent
            agentAddress={listing.agentAddress}
            reported={listing.agentLovelace}
            network={network}
            canFund={canFund}
            compact
          />
        </section>
      </div>

      <div className="manage-preview">
        <p className="label">As buyers see it{changed && " · with your changes"}</p>
        <ul className="machines preview" aria-label="Preview of the marketplace card">
          <Machine listing={draft} now={now} seller={seller} preview />
        </ul>
        <p className="note">
          <Link href={`/listings/${encodeURIComponent(listing.id)}`}>Open the listing →</Link>
        </p>
      </div>

      <div className="frame chroma manage-form">
        <section className="frame-in" aria-label="What you can change">
          <h3>Name, price &amp; availability</h3>
          <fieldset disabled={busy !== "idle"} className="form">
            <label className="field">
              <span>Machine name</span>
              <input
                type="text"
                maxLength={MAX_MACHINE_NAME}
                placeholder={listing.gpu}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </label>
            <PriceInput value={price} onChange={setPrice} note="New rentals only; running sessions keep their price." />
            <label className="field">
              <span>Longest rental</span>
              <select value={maxMinutes} onChange={(event) => setMaxMinutes(Number(event.target.value))}>
                {[...new Set([...RENTALS, maxMinutes])]
                  .sort((a, b) => a - b)
                  .map((minutes) => (
                    <option key={minutes} value={minutes}>
                      {duration(minutes)}
                    </option>
                  ))}
              </select>
            </label>
            <div className="switch" role="radiogroup" aria-label="Availability">
              <label className={paused ? undefined : "chosen"}>
                <input type="radio" name={`${heading}-paused`} checked={!paused} onChange={() => setPaused(false)} />
                Available
              </label>
              <label className={paused ? "chosen" : undefined}>
                <input type="radio" name={`${heading}-paused`} checked={paused} onChange={() => setPaused(true)} />
                Paused
              </label>
            </div>
            <p className="note">Paused: nobody can rent it; a running session plays on. Pause it before you use the PC yourself.</p>
          </fieldset>
          <div className="actions">
            <span className="glow" style={{ flex: 1 }}>
              <button
                type="button"
                className="btn primary big wide"
                onClick={save}
                disabled={busy !== "idle" || (wallet !== undefined && (!changed || !priceOk))}
              >
                {busy === "signing"
                  ? "Approve in your wallet"
                  : busy === "saving"
                    ? "Saving"
                    : wallet === undefined
                      ? "Connect wallet"
                      : "Sign & save"}
              </button>
            </span>
          </div>
          {done && !changed && (
            <p className="note good" role="status" style={{ marginTop: 14 }}>
              Saved. Buyers see it now.
            </p>
          )}
          {problem && <p className="problem">{problem}</p>}
          <p className="note" style={{ marginTop: 14 }}>
            Opening hours: <Link href={`/sell/${encodeURIComponent(listing.id)}`}>the machine&apos;s setup page</Link>.
          </p>
        </section>
      </div>

      <details className="more manage-more">
        <summary>Hardware, payout address and payouts</summary>
        <dl className="stats two" style={{ marginTop: 16 }}>
          <div>
            <dt>GPU</dt>
            <dd>
              {listing.gpu}
              {listing.vramGb > 0 && <>, {listing.vramGb} GB</>}
            </dd>
          </div>
          <div>
            <dt>CPU</dt>
            <dd>{cpuLabel(listing.cpu)}</dd>
          </div>
          <div>
            <dt>Memory</dt>
            <dd>{listing.ramGb} GB</dd>
          </div>
          <div>
            <dt>Location</dt>
            <dd>
              {listing.city}, {listing.country}
            </dd>
          </div>
        </dl>
        {listing.games.length > 0 && (
          <ul className="chips" style={{ marginTop: 14 }}>
            {listing.games.map((game) => (
              <li key={game}>{game}</li>
            ))}
          </ul>
        )}
        <p className="note" style={{ marginTop: 12 }}>
          Detected by the agent. A game installed with Steam while no buyer is on appears within ten minutes.
        </p>
        <p className="label" style={{ marginTop: 20 }}>
          Payout address · fixed when you onboarded
        </p>
        <p className="address">{listing.seller}</p>
        {machine.claims.length > 0 && (
          <div className="table-wrap" style={{ marginTop: 20 }}>
            <table className="txs">
              <thead>
                <tr>
                  <th scope="col">Claimed</th>
                  <th scope="col">Minutes</th>
                  <th scope="col">To you</th>
                  <th scope="col">Transaction</th>
                </tr>
              </thead>
              <tbody>
                {machine.claims.map((claim) => (
                  <tr key={claim.lockTxHash}>
                    <td>{day(claim.at)}</td>
                    <td className="mono">{claim.minutes}</td>
                    <td className="mono">{formatAda(claim.lovelace)}</td>
                    <td>
                      <a href={explorerTx(network, claim.claimTx)} target="_blank" rel="noreferrer" className="mono">
                        {shorten(claim.claimTx, 8, 6)} ↗
                      </a>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </details>
    </article>
  );
}

/** What a seller sets, out of a listing. */
const termsOf = ({ name, title, pricePerMinute, maxMinutes, paused }: Listing) => ({
  name,
  title,
  pricePerMinute,
  maxMinutes,
  paused,
});
