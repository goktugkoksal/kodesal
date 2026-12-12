import type { AgentReport, AgentReportKind, AgentSignature, ListingNote } from "kodesal-off-chain";

import type { ListingTerms } from "./checks.js";
import type { ListingAnswer, SignedNote } from "./listing.js";
import type { SignedReceipt } from "./session.js";

// The marketplace backend, as the agent uses it: it publishes the listing,
// relays what the buyer's browser signed, and shows the buyer what the agent
// reports. It runs elsewhere (BACKEND_URL), so this is plain HTTP. Whatever
// the agent writes there, and what it reads about a session, is signed with
// its claim key: the backend is public and takes nobody's word for who calls.

export type AgentEvent = { kind: AgentReportKind; detail: string; at: number };

/** GET /api/agent/sessions/<lockTxHash> */
export type AgentView = {
  session: { startedAt: number };
  receipt: SignedReceipt | null;
  pin: { pin: string; signature: string; submittedAt: number } | null;
  /** The buyer's screen as their page measured it, signed with the session key. */
  screen?: { width: number; height: number; hz: number; scale: number; signature: string } | null;
  /** The game the buyer picked, by its Steam app id, signed with the session key. */
  game?: { appId: number; signature: string } | null;
  endSignal: string | null;
  events: AgentEvent[];
  /** The backend's clock, which every time in this view is by. */
  now: number;
};

export type Registration = "registered" | "not-yet" | { refused: string };

export interface Backend {
  listing(id: string): Promise<ListingTerms | undefined>;
  /** "not-yet" while the backend's own chain provider does not show the lock. */
  register(lockTxHash: string, listingId: string): Promise<Registration>;
  view(lockTxHash: string): Promise<AgentView | undefined>;
  report(report: AgentReport & { signature: AgentSignature }): Promise<void>;
}

export class HttpBackend implements Backend {
  private readonly base: string;

  /** `sign` makes the agent's signature over a note; `now` is its clock. */
  constructor(
    url: string,
    private readonly sign: (note: ListingNote) => Promise<AgentSignature>,
    private readonly now: () => number = Date.now,
  ) {
    this.base = url.replace(/\/+$/, "");
  }

  async listing(id: string): Promise<ListingTerms | undefined> {
    const { status, json } = await this.call(`/api/listings/${encodeURIComponent(id)}`);
    if (status === 404) return undefined;
    return this.fine(status, json) as ListingTerms;
  }

  async register(lockTxHash: string, listingId: string): Promise<Registration> {
    const { status, json } = await this.call("/api/sessions", { lockTxHash, listingId });
    if (status === 404) return "not-yet";
    if (status === 422) return { refused: String(json.error ?? "the backend refused the escrow") };
    this.fine(status, json);
    return "registered";
  }

  async view(lockTxHash: string): Promise<AgentView | undefined> {
    // The backend shows a session's view to the agent of its listing only:
    // a "view" note over this lock, signed now.
    const at = this.now();
    const signature = await this.sign({ kind: "view", at, detail: lockTxHash });
    const { status, json } = await this.call(`/api/agent/sessions/${lockTxHash}`, undefined, {
      "x-agent-at": String(at),
      "x-agent-key": signature.key,
      "x-agent-signature": signature.signature,
    });
    if (status === 404) return undefined;
    return this.fine(status, json) as AgentView;
  }

  async report(report: AgentReport & { signature: AgentSignature }): Promise<void> {
    const { status, json } = await this.call(
      `/api/agent/sessions/${report.lockTxHash}/reports`,
      report,
    );
    this.fine(status, json);
  }

  /** Describe the machine: creates or updates the listing of the agent's key. */
  async describe(note: SignedNote): Promise<ListingAnswer> {
    const { status, json } = await this.call("/api/agent/listing", note);
    return this.fine(status, json) as ListingAnswer;
  }

  async heartbeat(note: SignedNote): Promise<ListingAnswer> {
    const { status, json } = await this.call("/api/agent/heartbeat", note);
    return this.fine(status, json) as ListingAnswer;
  }

  private fine(status: number, json: Record<string, unknown>): Record<string, unknown> {
    if (status >= 200 && status < 300) return json;
    throw new Error(`The backend answered ${status}${json.error ? `: ${String(json.error)}` : ""}`);
  }

  private async call(path: string, body?: unknown, headers: Record<string, string> = {}) {
    let response: Response;
    try {
      response = await fetch(this.base + path, {
        method: body === undefined ? "GET" : "POST",
        headers: body === undefined ? headers : { ...headers, "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new Error(`The backend at ${this.base} cannot be reached`);
    }
    const json = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    return { status: response.status, json };
  }
}
