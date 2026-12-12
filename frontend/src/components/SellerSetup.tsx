"use client";

import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";

import { BackendError, fetchListing, postTerms } from "@/client/api";
import { loadLibrary, useWallet } from "@/client/wallet";
import type { Network } from "@/server/config";
import type { Listing } from "@/server/listings";
import { cpuLabel, MAX_MACHINE_NAME } from "@/shared/hardware";
import { ONBOARDING_STEPS, onboardingSteps, openStep, stepStates, type StepState } from "@/shared/onboarding";
import { formatAda, perHourNumber, perMinuteNumber } from "@/shared/format";
import { duration, minuteOf, perMinute, shorten, timeOfDay, toLocalMinute, toUtcMinute } from "@/shared/units";

import { FundAgent } from "./FundAgent";
import { PriceInput } from "./PriceInput";
import { OnChain, StateCard, Tick } from "./ui";
import { chooseWallet } from "./WalletButton";

const RENTALS = [30, 60, 120, 180, 240, 480];
const REFRESH_MS = 10_000;

type Busy = "idle" | "signing" | "saving";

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

  const [price, setPrice] = useState(initial.seller === null ? "12" : perHourNumber(initial.pricePerMinute));
  const [maxMinutes, setMaxMinutes] = useState(initial.seller === null ? 180 : initial.maxMinutes);
  const [always, setAlways] = useState(initial.openFrom === initial.openTo);
  const [from, setFrom] = useState("18:00");
  const [to, setTo] = useState("23:00");
  const [name, setName] = useState(initial.name);
  const [busy, setBusy] = useState<Busy>("idle");
  const [problem, setProblem] = useState<string>();
  const [saved, setSaved] = useState<"listed" | "changed">();
  // A finished step the seller opened again; the current step is open otherwise.
  const [reopened, setReopened] = useState<number>();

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
      setReopened(undefined);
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

  const balance = listing.agentLovelace;
  const funded = balance !== null && !listing.lowBalance;
  const payout = listing.seller ?? address;
  // Where the seller is, from what is stored and the wallet connected now: a reload lands on the same step.
  const where = onboardingSteps({ seller: listing.seller, address, funded });
  const states = stepStates(where.done, where.current);
  const open = openStep(where.current, reopened, states);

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

      <div className="split onboarding">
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
          {unbound && token === undefined ? (
            <StateCard label="No seller yet" title="Open the link from your PC" tone="empty">
              <p>
                The setup on the PC ends with a link that makes you this machine&apos;s seller. Open that link, or
                run <code>just agent onboard</code> on the PC to see it again.
              </p>
            </StateCard>
          ) : (
            <>
              <ol className="wizard" aria-label="Steps to get listed">
                <WizardStep
                  n={1}
                  state={states[0]}
                  open={open === 1}
                  onOpen={() => setReopened(1)}
                  summary={
                    listing.seller !== null
                      ? `Paid to ${shorten(listing.seller, 12, 6)}`
                      : address !== undefined
                        ? `Connected ${shorten(address, 12, 6)}`
                        : ""
                  }
                >
                  {where.otherWallet ? (
                    <>
                      <p>
                        This machine pays a different wallet,{" "}
                        <span className="mono">{shorten(listing.seller ?? "", 10, 6)}</span>. Connect that one to
                        change its price or hours.
                      </p>
                      <div className="actions">
                        <button type="button" className="btn primary" onClick={chooseWallet}>
                          Switch wallet
                        </button>
                      </div>
                    </>
                  ) : address !== undefined ? (
                    <>
                      <p>
                        Connected: <span className="mono">{shorten(address, 12, 6)}</span>. Your earnings go to this
                        wallet in the same transaction that ends each session.
                      </p>
                      <div className="actions">
                        <button type="button" className="btn primary" onClick={() => setReopened(undefined)}>
                          Continue
                        </button>
                        <button type="button" className="btn" onClick={chooseWallet}>
                          Use another wallet
                        </button>
                      </div>
                    </>
                  ) : (
                    <>
                      <p>
                        {listing.seller !== null
                          ? "Connect the wallet this machine pays to change its terms or fund its agent."
                          : "Connect the wallet you want to be paid to. Earnings go to it in the same transaction that ends each session."}
                      </p>
                      <div className="actions">
                        <span className="glow" style={{ flex: 1 }}>
                          <button type="button" className="btn primary big wide" onClick={chooseWallet}>
                            Connect wallet
                          </button>
                        </span>
                      </div>
                    </>
                  )}
                </WizardStep>

                <WizardStep
                  n={2}
                  state={states[1]}
                  open={open === 2}
                  onOpen={() => setReopened(2)}
                  summary={`${perHourNumber(listing.pricePerMinute)} ADA/h · up to ${duration(listing.maxMinutes)} · ${
                    listing.openFrom === listing.openTo ? "around the clock" : "set hours"
                  }${saved === "changed" ? " · saved" : ""}`}
                >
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
                    <PriceInput value={price} onChange={setPrice} />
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
                  {problem && <p className="problem">{problem}</p>}
                </WizardStep>

                <WizardStep
                  n={3}
                  state={states[2]}
                  open={open === 3}
                  onOpen={() => setReopened(3)}
                  summary={balance === null ? "" : `The agent holds ${formatAda(balance)}`}
                >
                  <p>
                    Its own small wallet pays the network fee each time a session is settled. 10 ADA lasts for many
                    sessions.
                  </p>
                  <FundAgent agentAddress={listing.agentAddress} reported={balance} network={network} canFund={canFund} />
                </WizardStep>
              </ol>

              {where.current === 4 && (
                <section className="wizard-done" role="status" aria-labelledby="done-title">
                  <span className="tick">
                    <Tick />
                  </span>
                  <div>
                    <h2 id="done-title">{saved === "changed" ? "Saved. Your PC is live." : "Your PC is live on the marketplace."}</h2>
                    <p>
                      Buyers can rent it at <span className="mono">{perHourNumber(listing.pricePerMinute)}</span> ADA/h
                      (<span className="mono">{perMinuteNumber(listing.pricePerMinute)}</span> ADA/min), up to{" "}
                      {duration(listing.maxMinutes)} at a time. Pause it, change it or see what it earned under My
                      machines.
                    </p>
                    <div className="actions">
                      <Link className="btn green" href="/machines/mine">
                        Go to My machines
                      </Link>
                      <Link className="btn" href={`/listings/${listing.id}`}>
                        View my listing
                      </Link>
                    </div>
                  </div>
                </section>
              )}
            </>
          )}
        </aside>
      </div>
    </>
  );
}

/**
 * One step of getting listed: only the open one shows its body; a finished
 * one is a single line with a tick that can be opened again, and a later one
 * says which step it waits for.
 */
function WizardStep({
  n,
  state,
  open,
  summary,
  onOpen,
  children,
}: {
  n: 1 | 2 | 3;
  state: StepState;
  open: boolean;
  summary: string;
  onOpen(): void;
  children: ReactNode;
}) {
  const title = ONBOARDING_STEPS[n - 1];
  return (
    <li className={`wizard-step ${state}${open ? " open" : ""}`} aria-current={state === "current" ? "step" : undefined}>
      <div className="wizard-head">
        <span className="n" aria-hidden="true">
          {state === "done" ? "✓" : n}
        </span>
        <div className="wizard-title">
          <h2 id={`step-${n}`}>
            {title}
            {state === "done" && <span className="visually-hidden"> (done)</span>}
          </h2>
          {!open && (
            <p className="wizard-line">{state === "locked" ? `After step ${n - 1}` : summary}</p>
          )}
        </div>
        {state === "done" && !open && (
          <button type="button" className="btn small" onClick={onOpen} aria-describedby={`step-${n}`}>
            Change
          </button>
        )}
      </div>
      {open && (
        <section className="wizard-body" aria-labelledby={`step-${n}`}>
          {children}
        </section>
      )}
    </li>
  );
}
