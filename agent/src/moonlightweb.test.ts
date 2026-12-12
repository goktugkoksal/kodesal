import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { afterEach, describe, expect, it } from "vitest";

import { chooseApp, MoonlightWeb } from "./moonlightweb.js";

// A stand-in for MoonlightWeb's own API, shaped after its v0.5.0 sources:
// backend/src/server/RequestGuard.cpp (who may call), routes/HostRoutes.cpp,
// routes/ShareRoutes.cpp, ShareManager.cpp and the stop-session route in
// backend/src/main.cpp.

type Call = { method: string; path: string; body: unknown; headers: IncomingMessage["headers"] };
type Slot = {
  state: "off" | "shared" | "binded";
  permissions: { gamepad: boolean; keyboardMouse: boolean; hid: boolean };
  streaming: boolean;
  ttl: number;
  host: string;
  app: number;
};
type Stub = {
  url: string;
  calls: Call[];
  hosts: { uuid: string; name: string; customName: string; pairState: string; isLocalHost: boolean }[];
  apps: { id: number; name: string; device?: Record<string, unknown> }[];
  slot: Slot;
  /** The permissions the next activation of the slot is minted with. */
  remembered: Slot["permissions"];
  stopped: string[];
  failing: Set<string>;
  minted: number;
  /** Answer as to a caller from another machine. */
  remote: boolean;
  /** Mint invitations as a plain viewer's, whatever was asked. */
  viewerOnly: boolean;
  /** The link an activation answers with, and where it says the link opens from. */
  link: string;
  reach: string;
  /** Where the owner's sharing board says links lead; undefined on a MoonlightWeb without the setting. */
  linkAddress: string | undefined;
  /** What /api/internet/status answers. */
  internet: Record<string, unknown>;
};

const TOKEN = "Zk3v9Qw1".repeat(8);
/** A public address as MoonlightWeb's rendezvous gives one: its server, then the machine's identifier. */
const PUBLIC = "https://stream.example.org/7zk3m9q2w8x4c6v1b5n0p3r7t9";
const TTL_CHOICES = [3600, 14400, 28800, 86400, 172800, 0];
const VIEWER = { gamepad: false, keyboardMouse: false, hid: false };

let server: Server | undefined;
afterEach(() => new Promise<void>((done) => (server ? server.close(() => done()) : done())));

async function moonlightWeb(): Promise<Stub> {
  const stub: Stub = {
    url: "",
    calls: [],
    hosts: [{ uuid: "host-1", name: "CAFE-T4", customName: "", pairState: "paired", isLocalHost: true }],
    apps: [
      { id: 881448767, name: "Desktop" },
      { id: 1093255277, name: "Steam Big Picture" },
    ],
    slot: { state: "off", permissions: VIEWER, streaming: false, ttl: 28800, host: "", app: 0 },
    remembered: VIEWER,
    stopped: [],
    failing: new Set(),
    minted: 0,
    remote: false,
    viewerOnly: false,
    link: `https://10.0.3.17:8443/p/${TOKEN}`,
    reach: "lan",
    linkAddress: "auto",
    internet: { internet_access_enabled: false, active: false, rendezvous: { url: "", online: false } },
  };
  const slotJson = () => ({
    slot: 2,
    state: stub.slot.state,
    name: "Player 1",
    permissions: stub.slot.permissions,
    streaming: stub.slot.streaming,
    ttl_secs: stub.slot.ttl,
    devices: stub.slot.state === "binded" ? [{ bound_at: 1, user_agent: "Firefox" }] : [],
  });
  server = createServer((request, response) => {
    let raw = "";
    request.on("data", (chunk) => (raw += chunk));
    request.on("end", () => {
      const method = request.method ?? "";
      const path = request.url ?? "";
      const body = raw === "" ? undefined : JSON.parse(raw);
      stub.calls.push({ method, path, body, headers: request.headers });
      const send = (status: number, json: unknown) => {
        response.writeHead(status, { "content-type": "application/json" });
        response.end(JSON.stringify(json));
      };
      // RequestGuard: no other site's page, JSON bodies only; the rights of
      // this machine only for a caller that names it as this machine.
      if (request.headers.origin !== undefined || request.headers["sec-fetch-site"] === "cross-site") {
        return send(403, { error: "cross_site_request_blocked" });
      }
      if (raw !== "" && request.headers["content-type"] !== "application/json") {
        return send(415, { error: "unsupported_media_type" });
      }
      const route = `${method} ${path}`;
      if (route === "GET /api/health") return send(200, { status: "ok", version: "0.5.0" });
      const hostName = (request.headers.host ?? "").replace(/:\d+$/, "");
      if (stub.remote || !["localhost", "127.0.0.1"].includes(hostName)) {
        return send(401, { error: "authentication_required" });
      }
      if (stub.failing.has(route)) return send(500, { error: "Internal error" });

      if (route === "GET /api/hosts") return send(200, { hosts: stub.hosts });
      const apps = /^GET \/api\/hosts\/([^/]+)\/apps$/.exec(route);
      if (apps) {
        return stub.hosts.some((host) => host.uuid === apps[1])
          ? send(200, { status: "ok", apps: stub.apps })
          : send(404, { status: "error", message: "Host not found" });
      }
      const stop = /^POST \/api\/hosts\/([^/]+)\/stop-session$/.exec(route);
      if (stop) {
        if (!stub.hosts.some((host) => host.uuid === stop[1])) return send(404, { error: "Host not found" });
        stub.stopped.push(stop[1]!);
        // It ends this host's guests and their invitations as well.
        if (stub.slot.host === stop[1]) stub.slot = { ...stub.slot, state: "off", streaming: false };
        return send(200, { status: "stopped", currentGameId: 0 });
      }
      if (route === "GET /api/share/status" || route.startsWith("GET /api/share/status?host=")) {
        return send(200, {
          slots: [slotJson()],
          streaming: Number(stub.slot.streaming),
          remote_reachable: false,
          ...(stub.linkAddress === undefined ? {} : { link_address: stub.linkAddress }),
        });
      }
      if (route === "POST /api/share/link-address") {
        if (stub.linkAddress === undefined) return send(404, { error: "Not found" });
        if (!stub.hosts.some((host) => host.uuid === body?.host_uuid)) return send(400, { error: "Pick a host" });
        stub.linkAddress = body.link_address;
        return send(200, { link_address: stub.linkAddress });
      }
      if (route === "GET /api/internet/status") return send(200, stub.internet);
      if (route === "POST /api/share/slots/2/permissions") {
        const wanted = {
          gamepad: body?.gamepad === true,
          keyboardMouse: body?.keyboardMouse === true,
          hid: body?.gamepad === true && body?.hid === true,
        };
        stub.remembered = wanted;
        if (stub.slot.state !== "off") stub.slot.permissions = wanted;
        return send(200, slotJson());
      }
      if (route === "POST /api/share/slots/2/activate") {
        if (!TTL_CHOICES.includes(body?.ttl_secs)) return send(400, { error: "Unsupported lifetime" });
        if (!body?.host_uuid) return send(400, { error: "Pick a host to share" });
        const known =
          stub.hosts.some((host) => host.uuid === body.host_uuid) &&
          stub.apps.some((app) => app.id === body.app_id);
        if (!known) return send(404, { error: "Unknown host or app" });
        stub.minted += 1;
        stub.slot = {
          state: "shared",
          permissions: stub.viewerOnly ? VIEWER : stub.remembered,
          streaming: false,
          ttl: body.ttl_secs,
          host: body.host_uuid,
          app: body.app_id,
        };
        // Asked from this machine itself, the link names its LAN address.
        return send(200, {
          ...slotJson(),
          url: stub.link,
          reach: stub.reach,
          local_only: stub.reach !== "public",
          pin: "493027",
        });
      }
      if (route === "POST /api/share/slots/2/deactivate") {
        stub.slot = { ...stub.slot, state: "off", streaming: false };
        return send(200, slotJson());
      }
      return send(404, { error: "Not found" });
    });
  });
  await new Promise<void>((done) => server!.listen(0, "127.0.0.1", done));
  stub.url = `http://localhost:${(server.address() as AddressInfo).port}`;
  return stub;
}

const routes = (stub: Stub) => stub.calls.map((call) => `${call.method} ${call.path}`);
const LOCK = "5b".repeat(32);
const LOCK_2 = "6c".repeat(32);
const session = { session: LOCK, minutes: 30 };

describe("MoonlightWeb", () => {
  it("says which version answers", async () => {
    const stub = await moonlightWeb();
    expect(await new MoonlightWeb({ url: stub.url, app: "Desktop" }).version()).toBe("0.5.0");
  });

  it("invites one player with keyboard and mouse to the app, and hands back link and PIN", async () => {
    const stub = await moonlightWeb();
    const access = new MoonlightWeb({ url: stub.url, app: "Desktop", publicUrl: "https://100.64.0.9:8443" });

    expect(await access.invite(session)).toEqual({ url: `https://100.64.0.9:8443/p/${TOKEN}`, pin: "493027" });
    expect(stub.slot).toMatchObject({
      state: "shared",
      permissions: { gamepad: false, keyboardMouse: true, hid: false },
      host: "host-1",
      app: 881448767,
    });
  });

  it("sets the permissions before the invitation exists, so it is never minted wider or narrower", async () => {
    const stub = await moonlightWeb();
    stub.remembered = { gamepad: true, keyboardMouse: false, hid: true };
    await new MoonlightWeb({ url: stub.url, app: "Desktop" }).invite(session);

    const order = routes(stub);
    expect(order.indexOf("POST /api/share/slots/2/permissions")).toBeGreaterThan(-1);
    expect(order.indexOf("POST /api/share/slots/2/permissions")).toBeLessThan(
      order.indexOf("POST /api/share/slots/2/activate"),
    );
    expect(stub.slot.permissions).toEqual({ gamepad: false, keyboardMouse: true, hid: false });
  });

  it("gives the invitation the shortest lifetime MoonlightWeb offers that covers the session", async () => {
    const stub = await moonlightWeb();
    const access = new MoonlightWeb({ url: stub.url, app: "Desktop" });
    await access.invite({ session: LOCK, minutes: 30 });
    expect(stub.slot.ttl).toBe(3600);
    await access.invite({ session: LOCK, minutes: 60 });
    expect(stub.slot.ttl).toBe(14400);
    await access.invite({ session: LOCK, minutes: 180 });
    expect(stub.slot.ttl).toBe(14400);
    await access.invite({ session: LOCK, minutes: 10_000 });
    expect(stub.slot.ttl).toBe(172800);
  });

  it("keeps MoonlightWeb's own link when no public address is set", async () => {
    const stub = await moonlightWeb();
    const invite = await new MoonlightWeb({ url: stub.url, app: "Desktop" }).invite(session);
    expect(invite.url).toBe(`https://10.0.3.17:8443/p/${TOKEN}`);
  });

  it("finds the app whatever the case of its name", async () => {
    const stub = await moonlightWeb();
    await new MoonlightWeb({ url: stub.url, app: "steam big picture" }).invite(session);
    expect(stub.slot.app).toBe(1093255277);
  });

  it("says which apps there are when the one asked for is missing", async () => {
    const stub = await moonlightWeb();
    await expect(new MoonlightWeb({ url: stub.url, app: "Fortnite" }).invite(session)).rejects.toThrow(
      /no app "Fortnite".*Desktop, Steam Big Picture/,
    );
    expect(stub.minted).toBe(0);
  });

  it("refuses to invite when no host is paired", async () => {
    const stub = await moonlightWeb();
    stub.hosts[0]!.pairState = "not_paired";
    await expect(new MoonlightWeb({ url: stub.url, app: "Desktop" }).invite(session)).rejects.toThrow(/paired/);
    expect(stub.minted).toBe(0);
  });

  it("takes the host that is this machine when several are paired, or the one named", async () => {
    const stub = await moonlightWeb();
    stub.hosts.unshift({ uuid: "host-0", name: "LIVING-ROOM", customName: "", pairState: "paired", isLocalHost: false });
    await new MoonlightWeb({ url: stub.url, app: "Desktop" }).invite(session);
    expect(stub.slot.host).toBe("host-1");
    await new MoonlightWeb({ url: stub.url, app: "Desktop", host: "living-room" }).invite(session);
    expect(stub.slot.host).toBe("host-0");
  });

  it("mints nothing when the permissions cannot be set", async () => {
    const stub = await moonlightWeb();
    stub.failing.add("POST /api/share/slots/2/permissions");
    await expect(new MoonlightWeb({ url: stub.url, app: "Desktop" }).invite(session)).rejects.toThrow();
    expect(stub.minted).toBe(0);
  });

  it("revokes an invitation that did not come out with keyboard and mouse only", async () => {
    const stub = await moonlightWeb();
    stub.viewerOnly = true;
    await expect(new MoonlightWeb({ url: stub.url, app: "Desktop" }).invite(session)).rejects.toThrow(
      /keyboard and mouse/,
    );
    expect(stub.slot.state).toBe("off");
  });

  it("reads the token from a link that carries it in the fragment", async () => {
    const stub = await moonlightWeb();
    stub.link = `https://stream.example.org/k3x9#t=${TOKEN}`;
    const access = new MoonlightWeb({ url: stub.url, app: "Desktop", publicUrl: "https://100.64.0.9:8443" });
    expect((await access.invite(session)).url).toBe(`https://100.64.0.9:8443/p/${TOKEN}`);
  });

  it("hands on MoonlightWeb's public link as it is, whatever PUBLIC_PLAY_URL says", async () => {
    const stub = await moonlightWeb();
    stub.link = `${PUBLIC}#t=${TOKEN}`;
    stub.reach = "public";
    const lines: string[] = [];
    const access = new MoonlightWeb({
      url: stub.url,
      app: "Desktop",
      publicUrl: "https://100.64.0.9:8443",
      log: (line) => lines.push(line),
    });

    expect(await access.invite(session)).toEqual({ url: `${PUBLIC}#t=${TOKEN}`, pin: "493027" });
    expect(lines.join("\n")).toContain("public address");
    expect(lines.join("\n")).not.toContain(TOKEN);
    expect(lines.join("\n")).not.toContain("493027");
  });

  it("does not take a link for public on its word alone: it must be https", async () => {
    const stub = await moonlightWeb();
    stub.link = `http://stream.example.org/k3x9#t=${TOKEN}`;
    stub.reach = "public";
    const access = new MoonlightWeb({ url: stub.url, app: "Desktop", publicUrl: "https://100.64.0.9:8443" });
    expect((await access.invite(session)).url).toBe(`https://100.64.0.9:8443/p/${TOKEN}`);
  });

  it("puts the host's links back on Automatic before it makes one", async () => {
    const stub = await moonlightWeb();
    stub.linkAddress = "tailscale";
    await new MoonlightWeb({ url: stub.url, app: "Desktop" }).invite(session);

    expect(stub.linkAddress).toBe("auto");
    const order = routes(stub);
    expect(order.indexOf("POST /api/share/link-address")).toBeLessThan(order.indexOf("POST /api/share/slots/2/activate"));
    expect(stub.calls.find((call) => call.path === "/api/share/link-address")?.body).toEqual({
      host_uuid: "host-1",
      link_address: "auto",
    });
  });

  it("leaves links that are on Automatic alone, and invites on a MoonlightWeb without the setting", async () => {
    const stub = await moonlightWeb();
    await new MoonlightWeb({ url: stub.url, app: "Desktop" }).invite(session);
    expect(routes(stub)).not.toContain("POST /api/share/link-address");

    stub.linkAddress = undefined;
    stub.failing.add("GET /api/share/status?host=host-1");
    expect((await new MoonlightWeb({ url: stub.url, app: "Desktop" }).invite(session)).pin).toBe("493027");
  });

  it("tells this machine's public address, and whether its line there is up", async () => {
    const stub = await moonlightWeb();
    const access = new MoonlightWeb({ url: stub.url });
    expect(await access.publicAddress()).toBeUndefined();

    stub.internet = { internet_access_enabled: true, active: true, rendezvous: { url: PUBLIC, online: true } };
    expect(await access.publicAddress()).toEqual({ url: PUBLIC, online: true });

    stub.internet = { internet_access_enabled: true, active: true, rendezvous: { url: PUBLIC, online: false } };
    expect(await access.publicAddress()).toEqual({ url: PUBLIC, online: false });

    // Switched off, the address it once claimed answers to nobody.
    stub.internet = { internet_access_enabled: false, active: false, rendezvous: { url: PUBLIC, online: false } };
    expect(await access.publicAddress()).toBeUndefined();
  });

  it("knows the buyer is in once their stream runs, not when they only typed the PIN", async () => {
    const stub = await moonlightWeb();
    const access = new MoonlightWeb({ url: stub.url, app: "Desktop" });
    await access.invite(session);
    expect(await access.joined()).toBe(false);
    stub.slot.state = "binded";
    expect(await access.joined()).toBe(false);
    stub.slot.streaming = true;
    expect(await access.joined()).toBe(true);
  });

  it("closes a session: revokes the invitation, then stops the stream on the host", async () => {
    const stub = await moonlightWeb();
    const access = new MoonlightWeb({ url: stub.url, app: "Desktop" });
    await access.invite(session);
    stub.slot.streaming = true;
    stub.calls.length = 0;

    await access.close(LOCK);
    expect(stub.slot).toMatchObject({ state: "off", streaming: false });
    expect(stub.stopped).toEqual(["host-1"]);
    const order = routes(stub);
    expect(order.indexOf("POST /api/share/slots/2/deactivate")).toBeLessThan(
      order.indexOf("POST /api/hosts/host-1/stop-session"),
    );
  });

  it("leaves the invitation of a newer session alone when an earlier one is closed late", async () => {
    const stub = await moonlightWeb();
    const access = new MoonlightWeb({ url: stub.url, app: "Desktop" });
    await access.invite(session);
    await access.invite({ session: LOCK_2, minutes: 30 });
    stub.slot.streaming = true;
    stub.calls.length = 0;

    await access.close(LOCK);
    expect(stub.calls).toEqual([]);
    expect(stub.slot).toMatchObject({ state: "shared", streaming: true });
    expect(stub.stopped).toEqual([]);

    await access.close(LOCK_2);
    expect(stub.slot.state).toBe("off");
    expect(stub.stopped).toEqual(["host-1"]);
  });

  it("closes a session whose invitation it made before a restart", async () => {
    const stub = await moonlightWeb();
    await new MoonlightWeb({ url: stub.url, app: "Desktop" }).invite(session);

    await new MoonlightWeb({ url: stub.url, app: "Desktop" }).close(LOCK);
    expect(stub.slot.state).toBe("off");
    expect(stub.stopped).toEqual(["host-1"]);
  });

  it("still stops the stream when revoking fails, and reports the failure", async () => {
    const stub = await moonlightWeb();
    const access = new MoonlightWeb({ url: stub.url, app: "Desktop" });
    await access.invite(session);
    stub.failing.add("POST /api/share/slots/2/deactivate");

    await expect(access.close(LOCK)).rejects.toThrow(/deactivate/);
    expect(stub.stopped).toEqual(["host-1"]);
  });

  it("still revokes when the stream cannot be stopped, and reports the failure", async () => {
    const stub = await moonlightWeb();
    const access = new MoonlightWeb({ url: stub.url, app: "Desktop" });
    await access.invite(session);
    stub.failing.add("POST /api/hosts/host-1/stop-session");

    await expect(access.close(LOCK)).rejects.toThrow(/stop-session/);
    expect(stub.slot.state).toBe("off");
  });

  it("calls like a program on the same machine: no Origin, JSON bodies", async () => {
    const stub = await moonlightWeb();
    const access = new MoonlightWeb({ url: stub.url, app: "Desktop" });
    await access.invite(session);
    await access.close(LOCK);
    for (const call of stub.calls) {
      expect(call.headers.origin).toBeUndefined();
      if (call.body !== undefined) expect(call.headers["content-type"]).toBe("application/json");
    }
  });

  it("explains a refusal for not being on the same machine", async () => {
    const stub = await moonlightWeb();
    stub.remote = true;
    await expect(new MoonlightWeb({ url: stub.url, app: "Desktop" }).invite(session)).rejects.toThrow(
      /same machine/,
    );
  });

  it("never puts the link or the PIN into an error", async () => {
    const stub = await moonlightWeb();
    stub.link = "https://10.0.3.17:8443/somewhere-else";
    const access = new MoonlightWeb({ url: stub.url, app: "Desktop", publicUrl: "https://100.64.0.9:8443" });
    const error = await access.invite(session).then(
      () => undefined,
      (cause: Error) => cause,
    );
    expect(error).toBeInstanceOf(Error);
    expect(error!.message).not.toContain(TOKEN);
    expect(error!.message).not.toContain("493027");
    expect(stub.slot.state).toBe("off");
  });
});

// MoonlightWeb's own capture of this PC lists each display as an app, the
// primary one first (NativeHostBackend.cpp): { id, name: "Display 1", device:
// { os, display, model, key, battery } }, and on a PC with several graphics
// cards also device.gpu, the name of the card that draws the display.
const display = (id: number, name: string, gpu?: string, more: Record<string, unknown> = {}) => ({
  id,
  name,
  device: { os: "windows", display: "unknown", model: "", key: `\\\\?\\DISPLAY#${id}`, battery: false, ...(gpu ? { gpu } : {}), ...more },
});
const BASIC = "Microsoft Basic Render Driver";
const T4 = "NVIDIA Tesla T4";
const VIRTUAL_CARD = { id: 1000, name: "MoonlightWeb Virtual Display", device: { os: "windows", display: "virtual", gpu: T4 } };
const LOCKED_CARD = { id: 1050, name: "This PC's screen (locked)", device: { os: "windows", display: "unknown" } };
const OWNERS_APP = {
  id: 1100,
  name: "Notepad",
  device: { os: "windows", display: "unknown", key: "host-app-1", screen: "primary" },
};

describe("which display buyers get", () => {
  it("is the one on the NVIDIA card, not the first one, when Windows put a display without a GPU first", async () => {
    const stub = await moonlightWeb();
    stub.apps = [display(1, "Display 1", BASIC), display(2, "Display 2", T4)];
    const log: string[] = [];
    const access = new MoonlightWeb({ url: stub.url, log: (line) => log.push(line) });

    await access.invite(session);

    expect(stub.slot.app).toBe(2);
    expect(log[0]).toBe(`${LOCK.slice(0, 8)}: buyers get "Display 2" on ${T4}`);
  });

  it("is chosen again at every invitation, so it follows the card when Windows renumbers", async () => {
    const stub = await moonlightWeb();
    stub.apps = [display(1, "Display 1", T4), display(2, "Display 2", BASIC)];
    const access = new MoonlightWeb({ url: stub.url });
    await access.invite(session);
    expect(stub.slot.app).toBe(1);

    // After a restart the same screen has another number and another id.
    stub.apps = [display(7, "Display 1", BASIC), display(8, "Display 2", T4)];
    await access.invite({ session: LOCK_2, minutes: 30 });
    expect(stub.slot.app).toBe(8);
  });

  it("is the primary one, which MoonlightWeb lists first, among those on the NVIDIA card", () => {
    const apps = [display(3, "Display 2", T4), display(1, "Display 1", T4), display(2, "Display 3", BASIC)];
    expect(chooseApp(apps)).toMatchObject({ app: { id: 3 } });
  });

  it("is the first one listed on a PC with one graphics card, where no card is named", () => {
    const apps = [display(2, "Display 2"), display(1, "Display 1")];
    expect(chooseApp(apps)).toEqual({ app: apps[0], why: ": the first display MoonlightWeb lists" });
  });

  it("is on another real card when there is no NVIDIA one", () => {
    const apps = [display(1, "Display 1", BASIC), display(2, "Display 2", "AMD Radeon RX 7800 XT")];
    expect(chooseApp(apps)).toMatchObject({ app: { id: 2 } });
  });

  it("is never a card of MoonlightWeb's that is not a display of this PC", () => {
    const apps = [VIRTUAL_CARD, LOCKED_CARD, OWNERS_APP, display(4, "Display 1", T4)];
    expect(chooseApp(apps)).toMatchObject({ app: { id: 4 } });
  });

  it("is none, with no invitation made, when every display is drawn without a graphics card", async () => {
    const stub = await moonlightWeb();
    stub.apps = [display(1, "Display 1", BASIC), VIRTUAL_CARD];

    await expect(new MoonlightWeb({ url: stub.url }).invite(session)).rejects.toThrow(
      /no display is on a graphics card.*Display 1 \(Microsoft Basic Render Driver\)/,
    );
    expect(stub.minted).toBe(0);
  });

  it("is the app named in MOONLIGHTWEB_APP when one is, whatever the cards", async () => {
    const stub = await moonlightWeb();
    stub.apps = [display(1, "Display 1", BASIC), display(2, "Display 2", T4)];
    const log: string[] = [];
    await new MoonlightWeb({ url: stub.url, app: "display 1", log: (line) => log.push(line) }).invite(session);

    expect(stub.slot.app).toBe(1);
    expect(log[0]).toMatch(/buyers get "Display 1", named in MOONLIGHTWEB_APP/);
  });

  it("is Sunshine's Desktop on a host that lists apps, not displays", () => {
    const apps = [
      { id: 1093255277, name: "Steam Big Picture" },
      { id: 881448767, name: "Desktop" },
    ];
    expect(chooseApp(apps)).toEqual({ app: apps[1], why: ": the host's Desktop app" });
    expect(chooseApp([apps[0]!])).toEqual({
      problem: expect.stringMatching(/no display and no app "Desktop".*Steam Big Picture.*MOONLIGHTWEB_APP/),
    });
  });
});

describe("which app buyers get on a Steam-only machine", () => {
  const BIG_PICTURE = { id: 1101, name: "Steam Big Picture", device: { os: "windows", display: "unknown", screen: "primary" } };

  it("is the display on the graphics card, as on any machine: Steam is all that display shows", async () => {
    const stub = await moonlightWeb();
    stub.apps = [display(1, "Display 1", BASIC), display(2, "Display 2", T4), BIG_PICTURE];
    const log: string[] = [];
    await new MoonlightWeb({ url: stub.url, never: "Steam Big Picture", log: (line) => log.push(line) }).invite(session);

    expect(stub.slot.app).toBe(2);
    expect(log[0]).toMatch(new RegExp(`buyers get "Display 2" on ${T4}$`));
  });

  it("is never MoonlightWeb's Steam Big Picture, which does not show the account's Steam", () => {
    const apps = [BIG_PICTURE, display(1, "Display 1", BASIC), display(2, "Display 2", T4)];
    expect(chooseApp(apps, undefined, "Steam Big Picture")).toMatchObject({ app: { id: 2 }, why: ` on ${T4}` });
  });

  it("is not that app even when MOONLIGHTWEB_APP names it, and says so", () => {
    const apps = [display(2, "Display 2", T4), BIG_PICTURE];
    const choice = chooseApp(apps, "steam big picture", "Steam Big Picture");
    expect(choice).toMatchObject({ app: { id: 2 } });
    expect("why" in choice && choice.why).toMatch(/MOONLIGHTWEB_APP names "steam big picture", which is not used on a Steam-only machine/);
  });

  it("still gives way to another app named in MOONLIGHTWEB_APP", () => {
    const apps = [display(1, "Display 1", T4), display(2, "Display 2", T4), BIG_PICTURE];
    expect(chooseApp(apps, "Display 2", "Steam Big Picture")).toMatchObject({ app: { id: 2 }, why: ", named in MOONLIGHTWEB_APP" });
  });

  it("leaves a machine that is not Steam only its Steam Big Picture, when that is named", () => {
    const apps = [display(2, "Display 2", T4), BIG_PICTURE];
    expect(chooseApp(apps, "Steam Big Picture")).toMatchObject({ app: { id: 1101 } });
  });
});
