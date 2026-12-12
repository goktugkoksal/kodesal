"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import { BackendError, fetchListing, postTerms } from "@/client/api";
import { loadLibrary, useWallet } from "@/client/wallet";
import type { Network } from "@/server/config";
import type { Listing } from "@/server/listings";
import { cpuLabel, MAX_MACHINE_NAME } from "@/shared/hardware";
import {
  ADA,
  ada,
  duration,
  explorerTx,
  minuteOf,
  perMinute,
  shorten,
  timeOfDay,
  toLocalMinute,
  toUtcMinute,
} from "@/shared/units";

import { OnChain, StateCard, Tick } from "./ui";
import { chooseWallet } from "./WalletButton";

const RENTALS = [30, 60, 120, 180, 240, 480];
const REFRESH_MS = 10_000;

type Busy = "idle" | "signing" | "saving" | "building" | "funding" | "submitting";

/**
 * The seller's side of a listing. What the machine is comes from its agent;
 * here the seller connects the wallet they are paid to, sets price, hours
 * and what the machine is called, and sends the agent the few ADA its claims cost. Saving signs the
 * terms with that wallet, and the first signature, made from the agent's
 * onboarding link, makes the wallet the listing's seller.
 */
export function SellerSetup({ initial, network, canFund }: { initial: Listing; network: Network; canFund: boolean }) {
  const { wallet, address } = useWallet();
  const [listing, setListing] = useState(initial);
  // The secret of the onboarding link, read from after the # so that it is
  // never part of a request for the page itself.
  const [token, setToken] = useState<string>();
  const offset = new Date().getTimezoneOffset();

  const [price, setPrice] = useState(initial.seller === null ? "12" : String((initial.pricePerMinute * 60) / ADA));
  const [maxMinutes, setMaxMinutes] = useState(initial.seller === null ? 180 : initial.maxMinutes);
  const [always, setAlways] = useState(initial.openFrom === initial.openTo);
  const [from, setFrom] = useState("18:00");
  const [to, setTo] = useState("23:00");
  const [name, setName] = useState(initial.name);
  const [funding, setFunding] = useState("10");
  const [busy, setBusy] = useState<Busy>("idle");
  const [problem, setProblem] = useState<string>();
  const [saved, setSaved] = useState<"listed" | "changed">();
  const [fundTx, setFundTx] = useState<string>();

  useEffect(() => {
    setToken(window.location.hash.slice(1) || undefined);
    if (initial.openFrom !== initial.openTo) {
      const zone = new Date().getTimezoneOffset();
      setFrom(timeOfDay(toLocalMinute(initial.openFrom, zone)));
      setTo(timeOfDay(toLocalMinute(initial.openTo, zone)));
    }
  }, [initial.openFrom, initial.openTo]);

  useEffect(() => {
    const timer = setInterval(() => {
      fetchListing(initial.id).then(setListing, () => undefined);
    }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [initial.id]);

  const unbound = listing.seller === null;
  const mine = !unbound && address === listing.seller;
  const mayEdit = unbound ? token !== undefined : mine;
  const hourly = Number(price);
  const fromMinute = minuteOf(from);
  const toMinute = minuteOf(to);
  const termsOk =
    Number.isFinite(hourly) && perMinute(hourly) >= 10_000 && (always || (fromMinute !== undefined && toMinute !== undefined && fromMinute !== toMinute));

  async function save() {
    if (wallet === undefined || address === undefined) return chooseWallet();
    setProblem(undefined);
    setSaved(undefined);
    try {
      setBusy("signing");
      const { signSellerTerms } = await loadLibrary();
      const terms = {
        claimKey: listing.claimKey,
        payout: address,
        listingId: listing.id,
        pricePerMinute: perMinute(hourly),
        maxMinutes,
        openFrom: always ? 0 : toUtcMinute(fromMinute!, offset),
        openTo: always ? 0 : toUtcMinute(toMinute!, offset),
        // Signed as it is stored: trimmed, and empty for "the graphics card's name".
        name: name.trim(),
        at: Date.now(),
        // Pausing is done under "My machines"; saving here keeps it as it is.
        paused: listing.paused,
      };
      const signature = await signSellerTerms(wallet, address, terms);
      setBusy("saving");
      setListing(await postTerms(listing.id, { ...terms, signature, token: unbound ? token : undefined }));
      setSaved(unbound ? "listed" : "changed");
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

  async function fund() {
    if (wallet === undefined) return chooseWallet();
    if (listing.agentAddress === null) return;
    setProblem(undefined);
    setFundTx(undefined);
    try {
      setBusy("building");
      const { fundAgent } = await loadLibrary();
      const built = await fundAgent({
        wallet,
        provider: "/api/chain",
        network,
        agent: listing.agentAddress,
        lovelace: BigInt(Math.round(Number(funding) * ADA)),
      });
      setBusy("funding");
      await built.sign();
      setBusy("submitting");
      await built.submit();
      setFundTx(built.txHash);
    } catch (cause) {
      setProblem(
        cause instanceof Error && cause.message
          ? `Nothing was sent. ${cause.message}`
          : "Nothing was sent: the wallet did not sign the transaction.",
      );
    } finally {
      setBusy("idle");
    }
  }

  const balance = listing.agentLovelace;
  const funded = balance !== null && !listing.lowBalance;
  const live = !unbound && funded;
  // Where the seller is in getting listed: the agent is in, then price and signature, then the agent's funds.
  const stage = unbound ? 2 : funded ? 4 : 3;
  const STEPS = ["Agent installed", "Price & sign", "Fund the agent"];
  const payout = listing.seller ?? address;
  const locked = (unbound && token === undefined) || (!unbound && address !== undefined && !mine);

  return (
    <>
      <Link className="back" href="/sell">
        ← Become a seller
      </Link>
      <p className="eyebrow pink">Your GPU, earning</p>
      <h1>{unbound ? "Your PC is ready to list." : listing.title}</h1>
      <p className="lede">
        {unbound
          ? "The agent on your PC found everything below by itself. Set your price, sign once, and buyers can rent it by the minute."
          : "What buyers see of this machine comes from its agent and is brought up to date every ten minutes."}
      </p>

      <ol className="progress" aria-label="Steps to get listed">
        {STEPS.map((name, index) => {
          const n = index + 1;
          const done = n < stage;
          return (
            <li key={name} className={done ? "done" : n === stage ? "now" : undefined} aria-current={n === stage ? "step" : undefined}>
              <span className="n" aria-hidden="true">
                {done ? "✓" : n}
              </span>
              {name}
              {done && <span className="visually-hidden"> (done)</span>}
            </li>
          );
        })}
      </ol>

      {(saved !== undefined || live) && listing.seller !== null && (
        <div className="banner" role="status">
          <span className="tick">
            <Tick />
          </span>
          <p className="say">
            <strong>
              {saved === "changed"
                ? "Saved. Buyers see the new terms from now on."
                : funded
                  ? "Your PC is live on the marketplace."
                  : "Your PC is listed. Fund the agent so it can settle sessions."}
            </strong>
            <span>
              <span className="mono">{ada(listing.pricePerMinute * 60)}</span> ADA per hour, up to{" "}
              {duration(listing.maxMinutes)} at a time.
            </span>
          </p>
          <Link className="btn green" href={`/listings/${listing.id}`}>
            View my listing
          </Link>
        </div>
      )}

      <div className="split">
        <article>
          <section className="panel" aria-labelledby="machine-title">
            <div className="machine-head">
              <div>
                <h2 id="machine-title">{listing.title}</h2>
                <p className="note">
                  {listing.city}, {listing.country}
                </p>
              </div>
              <span className={listing.online ? "badge online" : "badge offline"}>
                <span className="dot" aria-hidden="true" />
                Agent {listing.online ? "online" : "offline"}
              </span>
            </div>
            <dl className="stats two" style={{ marginTop: 18 }}>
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
            <p className="label" style={{ margin: "20px 0 10px" }}>
              Steam games found
            </p>
            {listing.steam.length === 0 ? (
              <p className="muted">
                None found. Install games with Steam on the PC and they appear here within ten minutes.
              </p>
            ) : (
              <ul className="chips">
                {listing.steam.map((game) => (
                  <li key={game.appId} title={`Steam app ${game.appId}`}>
                    {game.name}
                  </li>
                ))}
              </ul>
            )}
            <p className="note" style={{ marginTop: 16 }}>
              Detected by your PC, not typed in. Buyers see exactly this.
            </p>
          </section>

          <section className="panel" aria-labelledby="payout-title" style={{ marginTop: 20 }}>
            <h2 id="payout-title">Where your earnings go</h2>
            <p>
              Straight to the wallet you connect here, in the same transaction that ends each
              session. The agent&apos;s own small wallet only pays network fees; it can never send your
              earnings anywhere else.
            </p>
            <p className="address">
              {payout ?? "Connect the wallet you want to be paid to."}
            </p>
            <OnChain>
              <dl className="rows">
                <div>
                  <dt>Claim key</dt>
                  <dd title={listing.claimKey}>{shorten(listing.claimKey, 16, 8)}</dd>
                </div>
                {listing.agentAddress && (
                  <div>
                    <dt>Agent address</dt>
                    <dd title={listing.agentAddress}>{shorten(listing.agentAddress, 16, 8)}</dd>
                  </div>
                )}
                <div>
                  <dt>System</dt>
                  <dd>{listing.os}</dd>
                </div>
              </dl>
            </OnChain>
          </section>
        </article>

        <aside>
          {locked ? (
            unbound ? (
              <StateCard label="No seller yet" title="Open the link from your PC" tone="empty">
                <p>
                  The setup on the PC ends with a link that makes you this machine&apos;s seller. Open that
                  link, or run <code>just agent onboard</code> on the PC to see it again.
                </p>
              </StateCard>
            ) : (
              <StateCard label="Another wallet" title="This machine pays a different wallet" tone="slow">
                <p>
                  Connect the wallet it pays, <span className="mono">{shorten(listing.seller ?? "", 10, 6)}</span>,
                  to change its price or hours.
                </p>
              </StateCard>
            )
          ) : (
            <>
              <div className="frame chroma">
                <section className="frame-in" aria-labelledby="terms-title">
                  <h2 id="terms-title">Price &amp; hours</h2>
                  <fieldset disabled={busy !== "idle"} className="form">
                    <label className="field">
                      <span>Machine name</span>
                      <input
                        type="text"
                        maxLength={MAX_MACHINE_NAME}
                        placeholder={listing.gpu}
                        value={name}
                        onChange={(event) => setName(event.target.value)}
                        aria-describedby="name-note"
                      />
                      <span className="note" id="name-note">
                        Optional. Left empty, renters see {listing.gpu}.
                      </span>
                    </label>
                    <label className="field">
                      <span>Price per hour</span>
                      <span className="with-unit">
                        <input
                          type="number"
                          min="0.6"
                          step="any"
                          inputMode="decimal"
                          value={price}
                          onChange={(event) => setPrice(event.target.value)}
                        />
                        <span>
                          {Number.isFinite(hourly) && hourly > 0 ? `ADA · ${ada(perMinute(hourly))} per minute` : "ADA"}
                        </span>
                      </span>
                    </label>
                    <label className="field">
                      <span>Longest rental</span>
                      <select value={maxMinutes} onChange={(event) => setMaxMinutes(Number(event.target.value))}>
                        {[...new Set([...RENTALS, maxMinutes])].sort((a, b) => a - b).map((minutes) => (
                          <option key={minutes} value={minutes}>
                            {duration(minutes)}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="check">
                      <input type="checkbox" checked={always} onChange={(event) => setAlways(event.target.checked)} />
                      Available around the clock
                    </label>
                    {!always && (
                      <div className="hours">
                        <label className="field">
                          <span>From</span>
                          <input type="time" value={from} onChange={(event) => setFrom(event.target.value)} />
                        </label>
                        <label className="field">
                          <span>To</span>
                          <input type="time" value={to} onChange={(event) => setTo(event.target.value)} />
                        </label>
                        <p className="note">Your local time, every day.</p>
                      </div>
                    )}
                  </fieldset>
                  <div className="actions">
                    <span className="glow" style={{ flex: 1 }}>
                      <button
                        type="button"
                        className="btn primary big wide"
                        onClick={save}
                        disabled={busy !== "idle" || (wallet !== undefined && (!mayEdit || !termsOk))}
                      >
                        {busy === "signing"
                          ? "Approve in your wallet"
                          : busy === "saving"
                            ? "Saving"
                            : wallet === undefined
                              ? "Connect wallet"
                              : unbound
                                ? "Sign & list my PC"
                                : "Sign & save"}
                      </button>
                    </span>
                  </div>
                  <p className="note" style={{ marginTop: 14 }}>
                    A signature, not a payment. Only your wallet can change these later.
                  </p>
                </section>
              </div>

              <section className="panel" aria-labelledby="fund-title">
                <h2 id="fund-title">Fund the agent</h2>
                <dl className="rows">
                  <div className={listing.lowBalance ? undefined : "good"}>
                    <dt>Agent balance</dt>
                    <dd>{balance === null ? "Not reported yet" : `${ada(balance)} ADA`}</dd>
                  </div>
                </dl>
                {listing.lowBalance && (
                  <p className="mark" style={{ marginTop: 10 }}>
                    Under 5 ADA: the agent may not be able to settle a session.
                  </p>
                )}
                <p>
                  Pays the network fee each time a session is settled. 10 ADA lasts for many
                  sessions; we warn you under 5 ADA.
                </p>
                <fieldset disabled={busy !== "idle"} className="form">
                  <label className="field">
                    <span>Amount</span>
                    <span className="with-unit">
                      <input
                        type="number"
                        min="2"
                        step="1"
                        inputMode="decimal"
                        value={funding}
                        onChange={(event) => setFunding(event.target.value)}
                      />
                      <span>ADA</span>
                    </span>
                  </label>
                </fieldset>
                <div className="actions">
                  <button
                    type="button"
                    className="btn pink wide"
                    onClick={fund}
                    disabled={busy !== "idle" || !canFund || listing.agentAddress === null || !(Number(funding) >= 2)}
                  >
                    {busy === "building"
                      ? "Getting it ready"
                      : busy === "funding"
                        ? "Approve in your wallet"
                        : busy === "submitting"
                          ? "Sending"
                          : wallet === undefined
                            ? "Connect wallet"
                            : "Send ADA to agent"}
                  </button>
                </div>
                {!canFund && (
                  <p className="note" style={{ marginTop: 12 }}>
                    Funding is switched off: this site is not connected to Cardano.
                  </p>
                )}
                {fundTx && (
                  <p className="note" role="status" style={{ marginTop: 12 }}>
                    Sent in{" "}
                    <a href={explorerTx(network, fundTx)} target="_blank" rel="noreferrer" className="mono">
                      {shorten(fundTx, 10, 8)}
                    </a>
                    . The balance here follows within a minute or two.
                  </p>
                )}
              </section>
              {problem && <p className="problem" style={{ marginTop: 0 }}>{problem}</p>}
            </>
          )}
        </aside>
      </div>
    </>
  );
}
