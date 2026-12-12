import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

import type { AgentSignature, ListingNote } from "kodesal-off-chain";

import type { Machine } from "./detect.js";

// The agent's own listing on the marketplace.
//
// The agent describes the machine and sends a heartbeat every 30 seconds,
// both signed with its claim key. Price, hours and who is paid are not its
// business: the seller sets them on the marketplace's seller page.
//
// Who the seller is, the agent learns once. While its listing has no seller
// it makes a secret, announces only the secret's hash, and prints a link
// that carries the secret. Whoever opens that link and signs with a wallet
// becomes the seller, once and within a day: the marketplace takes a secret
// for 24 hours from when it first heard its hash, so the agent makes a new
// one when the old one's day is over. The marketplace then tells the agent that seller's
// address together with the secret; the agent recognises its own secret and
// from then on keeps the address itself, in its state file. Later the
// marketplace can say what it likes: the agent serves escrows paying that
// address and no other.

/** What the agent keeps between runs, next to its settings. */
export type AgentState = {
  /** The secret of the onboarding link, while no seller is bound. */
  onboardToken?: string;
  /** When that secret was made, POSIX milliseconds in decimal; it is good for a day. */
  onboardAt?: string;
  /** The payout address of the seller this agent serves. */
  seller?: string;
  listingId?: string;
};

export type StateStore = { load(): AgentState; save(state: AgentState): void };

const STATE_KEYS = ["onboardToken", "onboardAt", "seller", "listingId"] as const;

/** How long the marketplace takes an onboarding secret for. */
export const ONBOARD_TTL_MS = 24 * 60 * 60_000;

/**
 * The state in a JSON file readable by its owner only. A missing or broken
 * file is an empty state. The file holds more than the listing's state (the
 * seller's Steam games, see games.ts): what else is in it stays as it is.
 */
export function fileState(path: string): StateStore {
  const whole = (): Record<string, unknown> => {
    if (!existsSync(path)) return {};
    try {
      const json = JSON.parse(readFileSync(path, "utf-8")) as Record<string, unknown>;
      return json !== null && typeof json === "object" && !Array.isArray(json) ? json : {};
    } catch {
      return {};
    }
  };
  return {
    load() {
      const json = whole();
      const state: AgentState = {};
      for (const key of STATE_KEYS) if (typeof json[key] === "string") state[key] = json[key];
      return state;
    },
    save(state) {
      const others = Object.fromEntries(
        Object.entries(whole()).filter(([key]) => !(STATE_KEYS as readonly string[]).includes(key)),
      );
      writeFileSync(path, `${JSON.stringify({ ...state, ...others }, null, 2)}\n`, { mode: 0o600 });
    },
  };
}

/** What the marketplace answers to a description or a heartbeat. */
export type ListingAnswer = {
  id: string;
  seller: string | null;
  token: string | null;
  /** The seller has paused the machine on the marketplace. */
  paused?: boolean;
};
export type SignedNote = { at: number; detail: string; signature: AgentSignature };

export type PublisherDeps = {
  backend: {
    describe(note: SignedNote): Promise<ListingAnswer>;
    heartbeat(note: SignedNote): Promise<ListingAnswer>;
  };
  sign(note: ListingNote): Promise<AgentSignature>;
  detect(): Promise<Machine>;
  /** The agent's balance in lovelace; undefined when it cannot be read just now. */
  balance(): Promise<bigint | undefined>;
  /**
   * Why the machine cannot let a buyer in yet, or undefined when it can. While
   * there is a reason the heartbeat says "starting" and the marketplace does
   * not offer the machine.
   */
  notReady?(): Promise<string | undefined>;
  state: StateStore;
  /** The agent's own address. */
  address: string;
  /** Where the marketplace is, as a browser reaches it. */
  marketUrl: string;
  now(): number;
  log(line: string): void;
  newToken?(): string;
};

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

export class ListingPublisher {
  private state: AgentState;
  private lastAt = 0;
  private warned = false;
  private isPaused = false;

  constructor(private readonly deps: PublisherDeps) {
    this.state = deps.state.load();
  }

  /** The payout address this agent serves; undefined until a seller is bound. */
  seller(): string | undefined {
    return this.state.seller;
  }

  /** Whether the seller has paused the machine, as of the marketplace's last answer. */
  paused(): boolean {
    return this.isPaused;
  }

  listingId(): string | undefined {
    return this.state.listingId;
  }

  /** The link that makes whoever opens it the seller; undefined once there is one. */
  onboardingLink(): string | undefined {
    const { seller, onboardToken, listingId } = this.state;
    if (seller !== undefined || onboardToken === undefined || listingId === undefined) return undefined;
    return `${this.deps.marketUrl}/sell/${encodeURIComponent(listingId)}#${onboardToken}`;
  }

  /**
   * Look at the machine and bring the listing up to date. While there is no
   * seller, the onboarding secret is made anew when there is none, when the
   * one there has had its day, or when `renew` asks for it.
   */
  async describe(renew = false): Promise<void> {
    const machine = await this.deps.detect();
    if (this.state.seller === undefined) {
      const now = this.deps.now();
      const madeAt = Number(this.state.onboardAt ?? Number.NaN);
      // A secret without a time is from before secrets had an age.
      const spent = !Number.isFinite(madeAt) || now - madeAt >= ONBOARD_TTL_MS || madeAt > now;
      if (renew || this.state.onboardToken === undefined || spent) {
        this.keep({ ...this.state, onboardToken: (this.deps.newToken ?? newToken)(), onboardAt: String(now) });
      }
    }
    const { onboardToken } = this.state;
    const detail = JSON.stringify({
      agentAddress: this.deps.address,
      ...machine,
      ...(this.state.seller === undefined && onboardToken !== undefined ? { onboardHash: sha256(onboardToken) } : {}),
    });
    this.take(await this.deps.backend.describe(await this.signed("describe", detail)));
  }

  /** Say the agent is running, what it holds, and whether it is still starting up. */
  async beat(): Promise<void> {
    let lovelace: bigint | undefined;
    try {
      lovelace = await this.deps.balance();
    } catch {
      lovelace = undefined;
    }
    let starting = false;
    try {
      starting = (await this.deps.notReady?.()) !== undefined;
    } catch {
      starting = true;
    }
    const detail = JSON.stringify({
      lovelace: lovelace === undefined ? null : Number(lovelace),
      ...(starting ? { state: "starting" } : {}),
    });
    this.take(await this.deps.backend.heartbeat(await this.signed("heartbeat", detail)));
  }

  private async signed(kind: ListingNote["kind"], detail: string): Promise<SignedNote> {
    // Strictly later than the last one: the marketplace takes no note twice.
    const at = Math.max(this.deps.now(), this.lastAt + 1);
    this.lastAt = at;
    return { at, detail, signature: await this.deps.sign({ kind, at, detail }) };
  }

  private take(answer: ListingAnswer): void {
    const { seller, onboardToken } = this.state;
    const paused = answer.paused === true;
    if (paused !== this.isPaused) {
      this.isPaused = paused;
      this.deps.log(
        paused
          ? "Paused by the seller: the agent keeps running and takes no new rental until the machine is made available again."
          : "Available again: the seller ended the pause.",
      );
    }
    if (this.state.listingId !== answer.id) this.keep({ ...this.state, listingId: answer.id });
    if (seller !== undefined) {
      if (answer.seller !== seller && !this.warned) {
        this.warned = true;
        this.deps.log(
          `The marketplace names ${answer.seller ?? "no seller"} for this listing, but this agent is bound to ${seller} and serves nobody else.`,
        );
      }
      return;
    }
    if (answer.seller === null) return;
    if (onboardToken !== undefined && answer.token === onboardToken) {
      this.keep({ seller: answer.seller, listingId: answer.id });
      this.deps.log(`A seller is bound: escrows must pay ${answer.seller}. Any other payout address is refused.`);
    } else if (!this.warned) {
      this.warned = true;
      this.deps.log(
        "The marketplace names a seller that did not come through this agent's onboarding link. Nothing is served for them.",
      );
    }
  }

  private keep(state: AgentState): void {
    this.state = state;
    this.deps.state.save(state);
  }
}

/** A secret for an onboarding link: 32 random bytes. */
export function newToken(): string {
  return randomBytes(32).toString("base64url");
}

/**
 * What an address holds, asked of a Blockfrost-style `get`: 0 for an address
 * the chain has never seen, undefined when the provider did not say.
 */
export async function addressLovelace(
  get: (path: string) => Promise<unknown>,
  address: string,
): Promise<bigint | undefined> {
  try {
    const { amount } = (await get(`addresses/${address}`)) as { amount?: { unit?: string; quantity?: string }[] };
    const lovelace = Array.isArray(amount) ? amount.find((one) => one?.unit === "lovelace")?.quantity : undefined;
    return typeof lovelace === "string" && /^\d+$/.test(lovelace) ? BigInt(lovelace) : undefined;
  } catch (error) {
    // The provider's errors are JSON text with the HTTP status in it.
    return /"status":\s*404\b/.test(String(error)) ? 0n : undefined;
  }
}
