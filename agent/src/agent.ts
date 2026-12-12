import {
  verifyGame,
  verifyPin,
  verifyScreen,
  type AgentReport,
  type AgentReportKind,
  type AgentSignature,
} from "kodesal-off-chain";

import type { BuyerAccess } from "./access.js";
import type { AgentView, Backend } from "./backend.js";
import { checkEscrow, type Escrow } from "./checks.js";
import { sessionEnd, trustedReceipt, type SignedReceipt, type Timing } from "./session.js";

// The agent's loop. Each tick it looks at the escrows locked for its claim
// key and moves every one a step along:
//
//   new escrow     check it; accept it (or refuse it, saying why)
//   accepted       let the buyer in: make their invitation to play in the
//                  browser and watch for them to join, or hand the PIN their
//                  Moonlight shows to Sunshine; report the outcome. On a
//                  Steam-only machine, start the game they picked once they
//                  are signed in to Steam. A machine
//                  that cannot get ready for ninety seconds gives the session
//                  up and says so, so that the buyer is not left waiting
//   session over   shut the buyer out, then claim with the latest receipt
//
// It keeps next to nothing in memory. What it has done is read back from its
// own reports at the backend and from the chain, so it can be stopped and
// started at any point of a session.

export type AgentDeps = {
  chain: {
    /** Every unspent output at the escrow address with a readable datum. */
    escrows(): Promise<Escrow[]>;
    /** Submit the claim; resolves to its transaction hash. */
    claim(escrow: Escrow, receipt: SignedReceipt): Promise<string>;
  };
  backend: Backend;
  /** How buyers get onto the machine: a browser tab, or the Moonlight app. */
  access: BuyerAccess;
  /** Sign a report with the claim key. */
  sign(report: AgentReport): Promise<AgentSignature>;
  own: {
    claimKey: string;
    /** Where the seller is paid. */
    seller: string;
    /** The address buyers add in Moonlight; unused when they play in the browser. */
    streamHost: string;
  };
  timing: Timing;
  /** This machine's clock, used until the backend's is known for a session. */
  now(): number;
  log(line: string): void;
  /**
   * Steam-only machines: starts the game the buyer picked once they have
   * signed in to Steam. Told on every look at a session that is let in.
   */
  games?: { step(session: string, appId: number): Promise<void> };
  /**
   * Why the machine can take no buyer just now, if it cannot. A lock that
   * comes then is refused, like one the machine is in use for.
   */
  unfit?(): string | undefined;
  /**
   * Why the machine cannot let a buyer in yet (on a Steam-only machine:
   * Steam is not ready), or undefined when it can. A lock that comes then is
   * accepted and waits, and is given up like any machine that cannot get
   * ready in time.
   */
  ready?(): Promise<string | undefined>;
  /** Called at the end of a look that found no session on the machine and nothing left to close. */
  idle?(): Promise<void>;
  /**
   * Shut everybody out once when the agent starts with no session running:
   * whatever an earlier run, or the seller, left on the machine (a live
   * invitation, a stream, a Steam login) is not there for the first buyer.
   */
  cleanStart?: boolean;
};

/** A PIN older than this is not tried: Sunshine drops a waiting client after five minutes. */
const PIN_MAX_AGE_MS = 4 * 60_000;
/** A submitted claim is given this long to reach a block before it is built again. */
const CLAIM_RETRY_MS = 4 * 60_000;
/** How long an invitation waits for the buyer's page to tell its screen, from the acceptance. */
const SCREEN_WAIT_MS = 20_000;
/** How long the machine may fail to get ready for a buyer before their session is given up. */
const READY_WAIT_MS = 90_000;
/** What the closing at the agent's start is filed under, in place of a session. */
const START = "at-start";
/** No claim is built this close to the deadline: it could not land in time. */
const DEADLINE_MARGIN_MS = 2 * 60_000;

type Subject = { escrow: Escrow; view: AgentView | undefined };

/** The last buyer is not shut out yet, so the next one cannot be let in. */
class NotReady extends Error {}

const has = (view: AgentView | undefined, kind: AgentReportKind) =>
  view?.events.some((event) => event.kind === kind) ?? false;

const short = (lockTxHash: string) => lockTxHash.slice(0, 8);

/** Why something failed, as one short line for the log. */
const reason = (error: unknown) => ((error as Error).message ?? "").split(/\r?\n/)[0]!.slice(0, 160);

export class Agent {
  /** Escrows there is nothing more to do for, so they are not looked at again. */
  private readonly settledWith = new Set<string>();
  /** When the claim of an escrow was last submitted, by the backend's clock. */
  private readonly claimedAt = new Map<string, number>();
  /** The session on the machine as of the last tick. */
  private serving: string | undefined;
  /** Sessions that ended without their buyer being shut out; tried again. */
  private readonly cleanupOwed = new Set<string>();
  /** Whether the closing at the start is still to be done. */
  private startOwed: boolean;

  constructor(private readonly deps: AgentDeps) {
    this.startOwed = deps.cleanStart === true;
  }

  async tick(): Promise<void> {
    const { chain, backend, own, log } = this.deps;
    if (this.serving === undefined) await this.settleOwed();

    const escrows = (await chain.escrows()).filter(
      (escrow) => escrow.datum.claimKey === own.claimKey && !this.settledWith.has(escrow.lockTxHash),
    );
    const subjects: Subject[] = [];
    let held: string | undefined;
    for (const escrow of escrows) {
      try {
        subjects.push({ escrow, view: await backend.view(escrow.lockTxHash) });
      } catch (error) {
        log(`${short(escrow.lockTxHash)}: ${(error as Error).message}`);
        // A session that cannot be looked at just now still holds the machine.
        if (escrow.lockTxHash === this.serving) held = this.serving;
      }
    }
    if (this.startOwed && held === undefined && subjects.length === escrows.length) {
      this.startOwed = false;
      // A session that was running when the agent stopped keeps the machine;
      // its own end closes it.
      if (!subjects.some(({ view }) => has(view, "accepted") && !has(view, "ended"))) await this.close(START);
    }
    // The session already accepted comes first, so that it keeps the machine.
    subjects.sort((a, b) => Number(has(b.view, "accepted")) - Number(has(a.view, "accepted")));

    let serving = held;
    for (const subject of subjects) {
      try {
        if (await this.advance(subject, serving)) serving = subject.escrow.lockTxHash;
      } catch (error) {
        log(`${short(subject.escrow.lockTxHash)}: ${reason(error)}`);
        // Whatever failed, a session that was running still holds the machine.
        if (has(subject.view, "accepted") && !has(subject.view, "ended")) {
          serving ??= subject.escrow.lockTxHash;
        }
      }
    }
    this.serving = serving;
    if (serving === undefined && !this.startOwed && this.cleanupOwed.size === 0) {
      try {
        await this.deps.idle?.();
      } catch (error) {
        log(reason(error));
      }
    }
  }

  /** Move one escrow a step along. Resolves to whether its session holds the machine. */
  private async advance(subject: Subject, serving: string | undefined): Promise<boolean> {
    const { backend, own, timing, log } = this.deps;
    const { escrow } = subject;
    const { lockTxHash, datum } = escrow;
    const id = short(lockTxHash);
    let { view } = subject;
    if (has(view, "refused")) return this.drop(lockTxHash);

    if (!has(view, "accepted")) {
      const listing = await backend.listing(datum.listingId);
      const at = view?.session.startedAt ?? this.deps.now();
      const problem = checkEscrow(escrow, listing, { ...own, at }) ?? this.deps.unfit?.();
      if (problem !== undefined) {
        log(`${id}: refused, ${problem}`);
        if (view !== undefined) await this.report(lockTxHash, "refused", problem, view.now);
        return this.drop(lockTxHash);
      }
      if (view === undefined) {
        const registration = await backend.register(lockTxHash, datum.listingId);
        if (registration === "not-yet") return false;
        if (registration !== "registered") {
          log(`${id}: the backend will not register it: ${registration.refused}`);
          return this.drop(lockTxHash);
        }
        view = await backend.view(lockTxHash);
        if (view === undefined) return false;
      }
      if (serving !== undefined) {
        log(`${id}: refused, the machine is in use`);
        await this.report(lockTxHash, "refused", "the machine is in use by another session", view.now);
        return this.drop(lockTxHash);
      }
      const host = this.deps.access.mode === "moonlight" ? own.streamHost : "";
      await this.report(lockTxHash, "accepted", host, view.now);
      // From here on the session holds the machine, whatever fails next.
      view.events.push({ kind: "accepted", detail: host, at: view.now });
      subject.view = view;
      log(`${id}: accepted, ${datum.maxMinutes} minutes at most for listing "${datum.listingId}"`);
    }
    if (view === undefined) return false;
    const now = view.now;

    const terms = {
      lockTxHash,
      outputIndex: escrow.outputIndex,
      sessionVk: datum.sessionVk,
      maxMinutes: datum.maxMinutes,
    };
    const receipt = trustedReceipt(terms, view.receipt);
    const closed = view.events.find((event) => event.kind === "ended");

    if (closed === undefined) {
      // The clock runs from the first pairing; until then only the time to pair does.
      const at = (kind: AgentReportKind) => view.events.find((event) => event.kind === kind)?.at;
      const why = sessionEnd(
        {
          ...terms,
          acceptedAt: at("accepted") ?? now,
          pairedAt: at("paired") ?? null,
          minutes: receipt?.minutes ?? 0,
          endSignal: view.endSignal,
        },
        timing,
        now,
      );
      if (why === undefined) {
        // Given up: the session keeps the machine until the buyer ends it.
        if (has(view, "machine-problem")) return true;
        const browser = this.deps.access.mode !== "moonlight";
        try {
          // Nobody new is let in while the last buyer is not shut out: closing
          // late would otherwise hit the one who came after.
          if (!(await this.settleOwed())) throw new NotReady();
          if (!has(view, browser ? "invite" : "paired") && (await this.deps.ready?.()) !== undefined) throw new NotReady();
          if (browser) {
            await this.admit(lockTxHash, datum, view);
          } else {
            await this.pairIfAsked(lockTxHash, datum.sessionVk, view);
          }
        } catch (error) {
          // The buyer was shown their way in: what fails now is not the wait they see.
          const waited = now - (at("accepted") ?? now);
          if (has(view, browser ? "invite" : "paired") || waited < READY_WAIT_MS) {
            if (error instanceof NotReady) return true;
            throw error;
          }
          await this.close(lockTxHash);
          await this.report(lockTxHash, "machine-problem", "the machine could not get ready for the stream", now);
          log(`${id}: gave the session up after ${Math.round(waited / 1000)} s: the machine could not get ready for the stream`);
        }
        return true;
      }
      log(`${id}: session over, ${why}`);
      await this.close(lockTxHash);
      await this.report(lockTxHash, "ended", why, now);
    }

    if (receipt === undefined) {
      log(`${id}: no receipt was signed, so there is nothing to claim`);
      return this.drop(lockTxHash);
    }
    if (now > datum.deadline - DEADLINE_MARGIN_MS) {
      log(`${id}: too close to the deadline to claim; the buyer can refund it`);
      return this.drop(lockTxHash);
    }
    const submitted = this.claimedAt.get(lockTxHash);
    if (submitted !== undefined && now - submitted <= CLAIM_RETRY_MS) return false;
    const txHash = await this.deps.chain.claim(escrow, receipt);
    this.claimedAt.set(lockTxHash, now);
    log(`${id}: claimed ${receipt.minutes} minutes in transaction ${txHash}`);
    await this.report(lockTxHash, "claimed", txHash, now);
    return false;
  }

  /**
   * Playing in the browser: make the session's invitation, then wait for the
   * buyer's stream to run, which is when the clock starts. The invitation is
   * a secret between the agent and the buyer, so it goes into the report and
   * nowhere else: not into the log, not into an error.
   */
  private async admit(
    lockTxHash: string,
    datum: { maxMinutes: number; sessionVk: string },
    view: AgentView,
  ): Promise<void> {
    const id = short(lockTxHash);
    if (!has(view, "invite")) {
      // The machine's display is set for the buyer's screen before they are
      // let in, so their page is given a moment to tell it. Only a size the
      // session key signed counts.
      const told = view.screen ?? undefined;
      const screen =
        told !== undefined && verifyScreen(datum.sessionVk, lockTxHash, told, told.signature)
          ? { width: told.width, height: told.height, hz: told.hz, scale: told.scale }
          : undefined;
      const acceptedAt = view.events.find((event) => event.kind === "accepted")?.at ?? view.now;
      if (this.deps.access.wantsScreen && screen === undefined && view.now - acceptedAt < SCREEN_WAIT_MS) return;
      const invite = await this.deps.access.invite({ session: lockTxHash, minutes: datum.maxMinutes, screen });
      await this.report(lockTxHash, "invite", JSON.stringify(invite), view.now);
      this.deps.log(`${id}: invitation to play in the browser made and sent to the buyer`);
      return;
    }
    if (has(view, "paired")) {
      // Only a game the session key signed for is started, and which games
      // can be is the machine's own business.
      const { game } = view;
      if (this.deps.games !== undefined && game != null && verifyGame(datum.sessionVk, lockTxHash, game.appId, game.signature)) {
        await this.deps.games.step(lockTxHash, game.appId);
      }
      return;
    }
    if (!(await this.deps.access.joined())) return;
    await this.report(lockTxHash, "paired", "", view.now);
    this.deps.log(`${id}: the buyer's stream is running; the clock starts`);
  }

  /** Hand a PIN the buyer signed to Sunshine, unless that PIN was tried before. */
  private async pairIfAsked(lockTxHash: string, sessionVk: string, view: AgentView): Promise<void> {
    const { pin } = view;
    if (pin === null || view.now - pin.submittedAt > PIN_MAX_AGE_MS) return;
    const tried = view.events.some(
      (event) =>
        (event.kind === "paired" || event.kind === "pairing-failed") && event.at >= pin.submittedAt,
    );
    if (tried || !verifyPin(sessionVk, lockTxHash, pin.pin, pin.signature)) return;
    const id = short(lockTxHash);
    // Sunshine answers only when Moonlight has finished its side, which can
    // take a while; the buyer is billed from the answer, not from the request.
    const asked = this.deps.now();
    let result;
    try {
      result = await this.deps.access.pair(pin.pin, `cafe-${id}`);
    } catch (error) {
      result = { ok: false as const, why: (error as Error).message };
    }
    this.deps.log(result.ok ? `${id}: paired the buyer's device` : `${id}: pairing failed, ${result.why}`);
    await this.report(
      lockTxHash,
      result.ok ? "paired" : "pairing-failed",
      result.ok ? "" : result.why.slice(0, 300),
      view.now + (this.deps.now() - asked),
    );
  }

  /**
   * Shut the buyer out: revoke their invitation or unpair their device, and
   * stop the stream. A failure does not hold up the claim: the session is
   * over either way, and this is tried again on later ticks.
   */
  private async close(lockTxHash: string): Promise<void> {
    const id = short(lockTxHash);
    try {
      await this.deps.access.close(lockTxHash);
      this.cleanupOwed.delete(lockTxHash);
      this.deps.log(
        lockTxHash === START
          ? "Start: nobody is on the machine, and whatever an earlier run left open is closed"
          : `${id}: stream closed, the buyer's access revoked`,
      );
    } catch (error) {
      this.cleanupOwed.add(lockTxHash);
      this.deps.log(
        lockTxHash === START
          ? `Start: the machine could not be closed to earlier buyers, will try again: ${reason(error)}`
          : `${id}: could not revoke the buyer's access, will try again: ${reason(error)}`,
      );
    }
  }

  /** Try again to shut out the buyers of ended sessions. Resolves to whether none is left. */
  private async settleOwed(): Promise<boolean> {
    for (const lockTxHash of [...this.cleanupOwed]) await this.close(lockTxHash);
    return this.cleanupOwed.size === 0;
  }

  private async report(lockTxHash: string, kind: AgentReportKind, detail: string, at: number) {
    const report: AgentReport = { lockTxHash, kind, detail, at };
    await this.deps.backend.report({ ...report, signature: await this.deps.sign(report) });
  }

  private drop(lockTxHash: string): false {
    this.settledWith.add(lockTxHash);
    return false;
  }
}
