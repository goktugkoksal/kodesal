import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";

import type { BuyerAccess, Invite, Invited } from "./access.js";
import { SOFTWARE_RENDERER } from "./display.js";
import type { PairResult } from "./sunshine.js";

// The buyer plays in a browser tab: MoonlightWeb
// (https://github.com/linckosz/moonlight-web, GPL-3.0, run as released) sits
// next to Sunshine on the rented machine and streams it to a web page. Its
// "session sharing" makes an invitation, a link and a six-digit PIN, that
// lets one device into one app. The agent makes one per session.
//
// The agent talks to the API MoonlightWeb's own pages use, as read from the
// sources of v0.5.0:
//
//   GET  /api/health                         { version }
//   GET  /api/hosts                          { hosts: [{ uuid, name, customName, pairState, isLocalHost }] }
//   GET  /api/hosts/<uuid>/apps              { apps: [{ id, name, device? }] }
//   POST /api/share/slots/2/permissions      { gamepad, keyboardMouse, hid }
//   POST /api/share/slots/2/activate         { ttl_secs, host_uuid, app_id } -> { url, reach, pin, permissions }
//   GET  /api/share/status?host=<uuid>       { slots: [{ slot, state, streaming }], link_address }
//   POST /api/share/link-address             { host_uuid, link_address }: where a host's links lead
//   GET  /api/internet/status                { internet_access_enabled, rendezvous: { url, online } }
//   POST /api/share/slots/2/deactivate       revokes link, PIN and the guest's cookie
//   POST /api/hosts/<uuid>/stop-session      ends every stream on the host and closes the app
//
// (backend/src/server/routes/HostRoutes.cpp, ShareRoutes.cpp, SystemRoutes.cpp,
// ShareManager.cpp and the stop-session route in backend/src/main.cpp.)
//
// Where the link leads. With MoonlightWeb's "Internet access" on, the machine
// holds a line to MoonlightWeb's rendezvous server and has a public address
// there, https://stream.moonlightweb.top/<id>. A link left on "Automatic" then
// comes back as <that address>#t=<token> with reach "public": the buyer's
// browser asks the rendezvous for the machine, the two set up a direct WebRTC
// connection, and page, video and input all travel inside it. No VPN, no
// certificate, no web port open on this PC. The token rides in the fragment,
// which the rendezvous is never sent. That link is used as it comes. Only
// when MoonlightWeb has no public address does PUBLIC_PLAY_URL count: the
// address of MoonlightWeb's own page on this PC, as buyers reach it (a VPN
// address, a forwarded port), with the token in the path, /p/<token>.
//
// There is nothing to log in with. MoonlightWeb gives a caller on the machine
// itself, asking under the name localhost, the rights of its owner
// (RequestGuard.cpp), and asks a browser's key proof only of sessions that
// have one. So the agent must run on the same machine, and MOONLIGHTWEB_URL
// must say localhost. No Origin header is sent: with one, the request would be
// judged as a web page's.
//
// What the API does not have:
//   - a way to start a stream without a viewer: /api/hosts/<uuid>/start sets up
//     the caller's own WebRTC session. Instead the invitation names the app,
//     and the guest's arrival launches it.
//   - a lifetime of the agent's choosing: 1, 4, 8, 24 or 48 hours, or none.
//     The agent takes the shortest that covers the session and revokes the
//     invitation itself when the session ends.

// Which app. A host that is Sunshine lists Sunshine's apps. MoonlightWeb's own
// capture of this PC lists its displays instead, one app each, the primary
// first, named by Windows' number ("Display 1"). That number, and the app's
// id, change when Windows renumbers its displays, so the agent names none:
// before every invitation it reads the list and takes the display on the
// graphics card that can encode. The list says of a display only the name of
// its card (device.gpu, and only on a PC with more than one card;
// NativeHostBackend.cpp, NativeCapabilitiesJson::displayGpu), so the choice
// goes by that name: an NVIDIA card first, any other real card next, never
// Windows' software renderer.

/** The first of MoonlightWeb's four player slots; one session, one slot. */
const SLOT = 2;
const LIFETIMES_S = [3600, 4 * 3600, 8 * 3600, 24 * 3600, 48 * 3600];
const KEYBOARD_AND_MOUSE = { gamepad: false, keyboardMouse: true, hid: false };
const TIMEOUT_MS = 15_000;
/** Stopping waits for Sunshine to close the app. */
const STOP_TIMEOUT_MS = 45_000;

type Json = Record<string, unknown>;
export type App = {
  id: number;
  name: string;
  /** What MoonlightWeb's own capture says of a display or of an owner's app. */
  device?: { display?: string; gpu?: string; screen?: string };
};
type Host = { uuid: string; name: string; customName: string; pairState: string; isLocalHost: boolean };

export type MoonlightWebOptions = {
  /** MoonlightWeb on this machine, e.g. https://localhost:8443 */
  url: string;
  /** The app buyers get, by name. Unset: the display on the graphics card, see chooseApp. */
  app?: string;
  /** An app that is never taken, even when named: "Steam Big Picture" on a Steam-only machine. */
  never?: string;
  /** Hears which app each invitation is for. */
  log?: (line: string) => void;
  /** Which host, by name, when MoonlightWeb knows several. */
  host?: string;
  /**
   * The address buyers reach MoonlightWeb's own page at, for a machine
   * without a public address of MoonlightWeb's; its own link when unset.
   */
  publicUrl?: string;
};

/** The address MoonlightWeb's rendezvous gives this machine, and whether its line there is up. */
export type PublicAddress = { url: string; online: boolean };

export class MoonlightWeb implements BuyerAccess {
  readonly mode = "browser";
  private readonly base: URL;
  /**
   * The session whose invitation the slot holds, as far as this process made
   * it. Unknown after a restart; then the slot is taken to be the session's
   * that is being closed, as the agent lets one in at a time.
   */
  private holder: string | undefined;

  constructor(private readonly options: MoonlightWebOptions) {
    this.base = new URL(options.url);
  }

  async version(): Promise<string> {
    const json = await this.call("GET", "/api/health");
    return typeof json.version === "string" ? json.version : "unknown";
  }

  /** The host and app buyers are let into, and why that app; throws when either is missing. */
  async target(): Promise<{ host: Host; app: App; why: string }> {
    const { host, apps } = await this.apps();
    const choice = chooseApp(apps, this.options.app, this.options.never);
    if ("problem" in choice) throw this.problem(`host "${host.name}": ${choice.problem}`);
    return { host, ...choice };
  }

  /**
   * This machine's public address at MoonlightWeb's rendezvous, or undefined
   * when it has none ("Internet access" is off, or no address is claimed yet).
   */
  async publicAddress(): Promise<PublicAddress | undefined> {
    const json = await this.call("GET", "/api/internet/status");
    const rendezvous = json.rendezvous as { url?: unknown; online?: unknown } | undefined;
    const url = typeof rendezvous?.url === "string" ? rendezvous.url : "";
    if (json.internet_access_enabled !== true || !isHttps(url)) return undefined;
    return { url, online: rendezvous?.online === true };
  }

  /** The host buyers are let onto and every app it offers. */
  async apps(): Promise<{ host: Host; apps: App[] }> {
    const host = await this.host();
    const json = await this.call("GET", `/api/hosts/${encodeURIComponent(host.uuid)}/apps`);
    return { host, apps: (Array.isArray(json.apps) ? json.apps : []) as App[] };
  }

  async invite(session: Invited): Promise<Invite> {
    const { host, app, why } = await this.target();
    this.options.log?.(`${session.session.slice(0, 8)}: buyers get "${app.name}"${why}`);
    // An invitation is minted with the permissions its slot remembers, so
    // they are set first: it never exists with any others.
    await this.call("POST", `/api/share/slots/${SLOT}/permissions`, KEYBOARD_AND_MOUSE);
    await this.automaticLinks(host);
    const needed = session.minutes * 60;
    const lifetime = LIFETIMES_S.find((choice) => choice > needed) ?? LIFETIMES_S.at(-1);
    // Activating replaces whatever the slot held: from here it is this session's.
    this.holder = session.session;
    const answer = await this.call("POST", `/api/share/slots/${SLOT}/activate`, {
      ttl_secs: lifetime,
      host_uuid: host.uuid,
      app_id: app.id,
    });

    const granted = answer.permissions as Partial<typeof KEYBOARD_AND_MOUSE> | undefined;
    const token = typeof answer.url === "string" ? tokenOf(answer.url) : undefined;
    const pin = typeof answer.pin === "string" ? answer.pin : "";
    let wrong: string | undefined;
    if (granted?.keyboardMouse !== true || granted.gamepad === true || granted.hid === true) {
      wrong = "the invitation did not come out with keyboard and mouse only";
    } else if (token === undefined || !/^\d{4,12}$/.test(pin)) {
      // Not quoted: what did come back may be half of a way in.
      wrong = "the invitation came without a link and PIN this agent can read";
    }
    if (wrong !== undefined) {
      await this.call("POST", `/api/share/slots/${SLOT}/deactivate`).catch(() => undefined);
      throw this.problem(wrong);
    }
    const own = answer.url as string;
    const { publicUrl } = this.options;
    // Said without the link: its token is half of the way in.
    const short = session.session.slice(0, 8);
    if (answer.reach === "public" && isHttps(own)) {
      this.options.log?.(`${short}: the link opens at MoonlightWeb's public address`);
      return { url: own, pin };
    }
    if (publicUrl) {
      this.options.log?.(`${short}: MoonlightWeb has no public address; the link opens at PUBLIC_PLAY_URL`);
      return { url: `${publicUrl.replace(/\/+$/, "")}/p/${token}`, pin };
    }
    this.options.log?.(`${short}: MoonlightWeb has no public address; the link opens on this PC's own network only`);
    return { url: own, pin };
  }

  /**
   * Leaves the host's links on "Automatic", MoonlightWeb's own setting for
   * where they lead: the public address whenever the machine has one. An
   * owner may have pinned them to the LAN or a VPN on the sharing board.
   * Nothing here holds an invitation up: a link that comes out otherwise is
   * dealt with where it is read.
   */
  private async automaticLinks(host: Host): Promise<void> {
    try {
      const status = await this.call("GET", `/api/share/status?host=${encodeURIComponent(host.uuid)}`);
      if (typeof status.link_address !== "string" || status.link_address === "auto") return;
      await this.call("POST", "/api/share/link-address", { host_uuid: host.uuid, link_address: "auto" });
    } catch {
      // An older MoonlightWeb has no such setting.
    }
  }

  async joined(): Promise<boolean> {
    const json = await this.call("GET", "/api/share/status");
    const slots = (Array.isArray(json.slots) ? json.slots : []) as { slot?: unknown; streaming?: unknown }[];
    return slots.some((slot) => slot.slot === SLOT && slot.streaming === true);
  }

  pair(): Promise<PairResult> {
    return Promise.resolve({ ok: false, why: "this machine is played in the browser, without a Moonlight PIN" });
  }

  async close(session: string): Promise<void> {
    // The slot was given to a newer session since: this one's invitation is
    // gone already, and the stream on the host is the newer buyer's.
    if (this.holder !== undefined && this.holder !== session) return;
    const failures: Error[] = [];
    // The way in goes first, so that nobody rejoins a stream being stopped.
    await this.call("POST", `/api/share/slots/${SLOT}/deactivate`).catch((error) => failures.push(error));
    try {
      const host = await this.host();
      await this.call("POST", `/api/hosts/${encodeURIComponent(host.uuid)}/stop-session`, {}, STOP_TIMEOUT_MS);
    } catch (error) {
      failures.push(error as Error);
    }
    if (failures[0] !== undefined) throw failures[0];
  }

  private async host(): Promise<Host> {
    const json = await this.call("GET", "/api/hosts");
    const hosts = (Array.isArray(json.hosts) ? json.hosts : []) as Host[];
    const named = this.options.host?.toLowerCase();
    const paired = hosts.filter((host) => host.pairState === "paired");
    const candidates =
      named === undefined
        ? paired
        : paired.filter((host) => [host.name, host.customName, host.uuid].some((name) => name?.toLowerCase() === named));
    const host = candidates.find((one) => one.isLocalHost) ?? (candidates.length === 1 ? candidates[0] : undefined);
    if (host !== undefined) return host;
    if (candidates.length > 1) {
      throw this.problem(
        `several hosts are paired (${candidates.map((one) => one.name).join(", ")}): name one in MOONLIGHTWEB_HOST`,
      );
    }
    throw this.problem(
      named === undefined
        ? "no host is paired: open its page on this machine and pair it with Sunshine"
        : `no paired host is called "${this.options.host}"`,
    );
  }

  private problem(why: string): Error {
    return new Error(`MoonlightWeb at ${this.base.origin}: ${why}`);
  }

  /**
   * One request. The certificate is MoonlightWeb's own, self-signed, so it is
   * not verified; the address is this machine's.
   */
  private call(method: "GET" | "POST", path: string, body?: unknown, timeoutMs = TIMEOUT_MS): Promise<Json> {
    const url = new URL(path, this.base);
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const headers: Record<string, string> = {};
    if (payload !== undefined) {
      headers["content-type"] = "application/json";
      headers["content-length"] = String(Buffer.byteLength(payload));
    }
    return new Promise<Json>((resolve, reject) => {
      const fail = (why: string) => reject(this.problem(why));
      const send = url.protocol === "https:" ? httpsRequest : httpRequest;
      const request = send(url, { method, headers, timeout: timeoutMs, rejectUnauthorized: false }, (response) => {
        let raw = "";
        response.setEncoding("utf8");
        response.on("data", (chunk) => (raw += chunk));
        response.on("end", () => {
          const status = response.statusCode ?? 0;
          let json: Json = {};
          try {
            json = JSON.parse(raw) as Json;
          } catch {
            // An answer that is not JSON has nothing the agent reads.
          }
          if (status >= 200 && status <= 299) return resolve(json);
          if (status === 401) {
            return fail("wants a login. The agent has none: it must run on the same machine and call it as localhost");
          }
          if (status >= 300 && status <= 399) return fail("redirects: MOONLIGHTWEB_URL must be its https address");
          // Only its short error code is quoted, never a whole answer.
          const code = [json.code, json.error].find((one) => typeof one === "string" && one.length <= 80);
          fail(`${method} ${path} answered ${status}${code ? ` (${code as string})` : ""}`);
        });
      });
      request.on("timeout", () => request.destroy(new Error("no answer in time")));
      request.on("error", (error) => fail(`${method} ${path} failed: ${error.message || "no connection"}`));
      request.end(payload);
    });
  }
}

/** MoonlightWeb numbers a display's app below 1000; its own cards and the owner's apps above. */
const DISPLAY_IDS_END = 1000;

/**
 * The app an invitation is for, with the reason as the log puts it after the
 * app's name, or the problem when there is none to take.
 *
 * `named` (MOONLIGHTWEB_APP) is taken as it is, unless it is `never`.
 * Otherwise: of this PC's
 * displays, the first listed (MoonlightWeb lists the primary first) on an
 * NVIDIA card, else on any card that is not Windows' software renderer; where
 * no card is named there is only one, and the first display is taken. A host
 * that lists no displays is Sunshine, and its "Desktop" is taken.
 *
 * A Steam-only machine is no exception: the account's shell makes Steam all
 * that its display shows, so the display is what buyers get. MoonlightWeb's
 * own "Steam Big Picture" app is `never` taken there: it starts another Steam
 * and does not show the one the account runs, so buyers saw a black screen.
 */
export function chooseApp(
  apps: App[],
  named?: string,
  never?: string,
): { app: App; why: string } | { problem: string } {
  const listed = apps.map((app) => app.name).join(", ") || "none";
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const refused = named !== undefined && never !== undefined && same(named, never);
  if (named !== undefined && named !== "" && !refused) {
    const app = apps.find((one) => String(one.name).toLowerCase() === named.toLowerCase());
    return app !== undefined
      ? { app, why: ", named in MOONLIGHTWEB_APP" }
      : { problem: `there is no app "${named}". It has: ${listed}` };
  }
  const note = refused ? ` (MOONLIGHTWEB_APP names "${named}", which is not used on a Steam-only machine)` : "";
  const displays = apps.filter(
    (app) => app.device !== undefined && app.device.screen === undefined && app.id > 0 && app.id < DISPLAY_IDS_END,
  );
  if (displays.length === 0) {
    const desktop = apps.find((app) => app.device === undefined && String(app.name).toLowerCase() === "desktop");
    return desktop !== undefined
      ? { app: desktop, why: `: the host's Desktop app${note}` }
      : { problem: `it has no display and no app "Desktop". It has: ${listed}. Name one in MOONLIGHTWEB_APP` };
  }
  const cardOf = (app: App) => (typeof app.device?.gpu === "string" ? app.device.gpu : "");
  if (displays.every((app) => cardOf(app) === "")) {
    return { app: displays[0]!, why: `: the first display MoonlightWeb lists${note}` };
  }
  const real = displays.filter((app) => cardOf(app) !== "" && !SOFTWARE_RENDERER.test(cardOf(app)));
  const app = real.find((one) => /nvidia/i.test(cardOf(one))) ?? real[0];
  if (app === undefined) {
    const each = displays.map((one) => `${one.name} (${cardOf(one) || "no card named"})`).join(", ");
    return { problem: `no display is on a graphics card that can encode a stream: ${each}` };
  }
  return { app, why: ` on ${cardOf(app)}${note}` };
}

function isHttps(link: string): boolean {
  try {
    return new URL(link).protocol === "https:";
  } catch {
    return false;
  }
}

/** The invitation's token: MoonlightWeb writes links as …/p/<token> or …#t=<token>. */
function tokenOf(link: string): string | undefined {
  try {
    const url = new URL(link);
    const token =
      /^\/p\/([^/]+)$/.exec(url.pathname)?.[1] ?? new URLSearchParams(url.hash.replace(/^#/, "")).get("t") ?? "";
    return /^[A-Za-z0-9_-]{16,}$/.test(token) ? token : undefined;
  } catch {
    return undefined;
  }
}
