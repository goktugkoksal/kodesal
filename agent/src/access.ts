import type { Screen } from "kodesal-off-chain";

import type { PairResult, Sunshine } from "./sunshine.js";

// How a buyer gets onto the machine. There are two ways, and the agent runs
// with one of them (BUYER_ACCESS):
//
//   browser    the buyer plays in a browser tab. MoonlightWeb, running next to
//              Sunshine, streams to it; the agent makes an invitation (a link
//              and a PIN) for each session and takes it back at the end.
//   moonlight  the buyer installs Moonlight, which shows a PIN; the agent
//              hands that PIN to Sunshine and unpairs at the end.
//
// `BuyerAccess` is what the agent's loop needs from either.

export type AccessMode = "browser" | "moonlight";

/** A buyer's way into the stream from a browser. Whoever holds both is in. */
export type Invite = { url: string; pin: string };

/** The session an invitation is for. */
export type Invited = {
  /** Its lock transaction. */
  session: string;
  /** The longest it may last. */
  minutes: number;
  /** The buyer's screen, when their page told it and they signed it. */
  screen?: Screen;
};

export interface BuyerAccess {
  readonly mode: AccessMode;
  /**
   * Whether an invitation is better made once the buyer's screen is known:
   * the agent then waits a moment for it.
   */
  readonly wantsScreen?: boolean;
  /** What answers, for `check`. Throws when it cannot be reached. */
  version(): Promise<string>;
  /** browser: make the invitation for a session (its lock) of at most `minutes`. */
  invite(session: Invited): Promise<Invite>;
  /** browser: whether the buyer's stream is running. */
  joined(): Promise<boolean>;
  /** moonlight: hand over the PIN the buyer's Moonlight is waiting with. */
  pair(pin: string, clientName: string): Promise<PairResult>;
  /**
   * End of a session: nobody gets in any more and the stream stops. Tries
   * every step even when one fails, then throws for the first failure. It is
   * told which session ended, so that a close that comes late leaves the
   * buyer of a newer session alone.
   */
  close(session: string): Promise<void>;
}

/** Pairing the buyer's Moonlight app through Sunshine's own API. */
export class MoonlightApp implements BuyerAccess {
  readonly mode = "moonlight";

  constructor(private readonly sunshine: Sunshine) {}

  version(): Promise<string> {
    return this.sunshine.version();
  }

  invite(): Promise<Invite> {
    return Promise.reject(new Error("Moonlight pairs with a PIN; there is no invitation to make"));
  }

  joined(): Promise<boolean> {
    return Promise.resolve(false);
  }

  pair(pin: string, clientName: string): Promise<PairResult> {
    return this.sunshine.pair(pin, clientName);
  }

  close(): Promise<void> {
    // Sunshine unpairs every device at once; there is no one session's to pick.
    return this.sunshine.closeSession();
  }
}
