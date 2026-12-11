import type { AccessMode, BuyerAccess, Invite, Invited } from "./access.js";
import type { PairResult } from "./sunshine.js";

/**
 * A stand-in for the software that lets buyers onto the machine, for tests:
 * it keeps what it was asked, in order, and answers as it is set up to.
 */
export class FakeAccess implements BuyerAccess {
  /** What was asked of it, in order. */
  asked: string[] = [];
  /** The invitation the next `invite` hands out. */
  next: Invite = { url: "https://play.example/p/s3cr3t-t0k3n-s3cr3t-t0k3n", pin: "493027" };
  /** The invitation that is live, if one is. */
  live: Invite | undefined;
  buyerJoined = false;
  pairResult: PairResult = { ok: true };
  /** The screens the invitations were made for, in order; undefined where none was known. */
  screens: Invited["screen"][] = [];
  /** Set to have the agent wait for the buyer's screen before it invites. */
  wantsScreen = false;
  inviteFails = false;
  closeFails = false;

  constructor(readonly mode: AccessMode = "browser") {}

  async version() {
    return "fake";
  }

  async invite(session: Invited) {
    this.asked.push(`invite ${session.session.slice(0, 8)} ${session.minutes}`);
    if (this.inviteFails) throw new Error("MoonlightWeb: no connection");
    this.screens.push(session.screen);
    this.live = this.next;
    return this.next;
  }

  async joined() {
    return this.live !== undefined && this.buyerJoined;
  }

  async pair(pin: string, clientName: string) {
    this.asked.push(`pair ${pin} ${clientName}`);
    return this.pairResult;
  }

  async close(session: string) {
    if (this.closeFails) throw new Error("MoonlightWeb: no connection");
    this.asked.push(`close ${session.slice(0, 8)}`);
    this.live = undefined;
    this.buyerJoined = false;
  }
}
