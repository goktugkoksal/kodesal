import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { afterEach, describe, expect, it } from "vitest";

import { SunshineApi } from "./sunshine.js";

// A stand-in for Sunshine's configuration API, shaped after
// src/confighttp.cpp of Sunshine v2026.914.233613 (and, with `legacy`, of
// v2025.924.154138, which pairs without a pairing id).

type Call = { method: string; path: string; body: unknown; headers: IncomingMessage["headers"] };
type Stub = {
  url: string;
  calls: Call[];
  pending: { id: string; name: string; address: string }[];
  clients: { name: string; uuid: string; enabled: boolean }[];
  /** The PIN each pending pairing expects. */
  pins: Record<string, string>;
};

let server: Server | undefined;
afterEach(() => new Promise<void>((done) => (server ? server.close(() => done()) : done())));

const AUTH = `Basic ${Buffer.from("cafe:secret").toString("base64")}`;

async function sunshine(options: { legacy?: boolean; legacyPin?: string } = {}): Promise<Stub> {
  const stub: Stub = { url: "", calls: [], pending: [], clients: [], pins: {} };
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
      const needsJson = ["/api/pin", "/api/clients/unpair", "/api/clients/update"].includes(path);
      if (method !== "GET" && needsJson && request.headers["content-type"] !== "application/json") {
        return send(400, { status_code: 400, status: false, error: "Content type not provided" });
      }
      if (request.headers.authorization !== AUTH) {
        return send(401, { status_code: 401, status: false, error: "Unauthorized" });
      }
      const route = `${method} ${path}`;
      if (route === "GET /api/config") return send(200, { status: true, platform: "windows", version: "2026.914.233613" });
      if (route === "GET /api/pin" && !options.legacy) return send(200, { status: true, pairings: stub.pending });
      if (route === "POST /api/pin" && options.legacy) {
        return send(200, { status: body.pin === options.legacyPin && body.name !== "" });
      }
      if (route === "POST /api/pin") {
        if (!/^[0-9a-f]{32}$/.test(body.pairing_id ?? "")) {
          return send(400, { status_code: 400, status: false, error: "pairing_id must contain exactly 32 hexadecimal characters" });
        }
        const ok = stub.pins[body.pairing_id] === body.pin && body.name !== "";
        stub.pending = stub.pending.filter((pairing) => pairing.id !== body.pairing_id);
        if (ok) stub.clients.push({ name: body.name, uuid: `uuid-${stub.clients.length}`, enabled: true });
        return send(200, { status: ok });
      }
      if (route === "GET /api/clients/list") return send(200, { status: true, named_certs: stub.clients });
      if (route === "POST /api/clients/update" && !options.legacy) {
        const client = stub.clients.find((one) => one.uuid === body.uuid);
        if (client) client.enabled = body.enabled;
        return send(200, { status: client !== undefined });
      }
      if (route === "POST /api/clients/unpair-all") {
        stub.clients = [];
        return send(200, { status: true });
      }
      if (route === "POST /api/apps/close") return send(200, { status: true });
      return send(404, { status_code: 404, status: false, error: "Not Found" });
    });
  });
  await new Promise<void>((done) => server!.listen(0, "127.0.0.1", done));
  stub.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return stub;
}

const api = (stub: Stub, password = "secret") =>
  new SunshineApi({ url: stub.url, user: "cafe", password });

const A = "0a".repeat(16);
const B = "0b".repeat(16);

describe("the Sunshine client", () => {
  it("reads the version", async () => {
    expect(await api(await sunshine()).version()).toBe("2026.914.233613");
  });

  it("says so when the user name or password is wrong", async () => {
    await expect(api(await sunshine(), "wrong").version()).rejects.toThrow(/user name or password/);
  });

  it("says so when nothing answers at the address", async () => {
    const stub = await sunshine();
    await new Promise<void>((done) => server!.close(() => done()));
    server = undefined;
    await expect(api(stub).version()).rejects.toThrow(/Sunshine/);
  });

  it("pairs the client that is waiting for its PIN", async () => {
    const stub = await sunshine();
    stub.pending = [{ id: A, name: "Buyer's laptop", address: "100.64.0.7" }];
    stub.pins[A] = "4821";
    expect(await api(stub).pair("4821", "cafe-5b5b5b5b")).toEqual({ ok: true });
    expect(stub.clients).toEqual([{ name: "cafe-5b5b5b5b", uuid: "uuid-0", enabled: true }]);
  });

  it("finds the waiting client the PIN belongs to among several", async () => {
    const stub = await sunshine();
    stub.pending = [
      { id: A, name: "someone", address: "100.64.0.8" },
      { id: B, name: "buyer", address: "100.64.0.7" },
    ];
    stub.pins = { [A]: "1111", [B]: "4821" };
    expect(await api(stub).pair("4821", "cafe")).toEqual({ ok: true });
  });

  it("explains that Moonlight has to ask first when no client is waiting", async () => {
    const result = await api(await sunshine()).pair("4821", "cafe");
    expect(result).toMatchObject({ ok: false, why: expect.stringMatching(/Moonlight/) });
  });

  it("reports a PIN that Sunshine does not accept", async () => {
    const stub = await sunshine();
    stub.pending = [{ id: A, name: "buyer", address: "100.64.0.7" }];
    stub.pins[A] = "4821";
    const result = await api(stub).pair("0000", "cafe");
    expect(result).toMatchObject({ ok: false, why: expect.stringMatching(/PIN/) });
    expect(stub.clients).toEqual([]);
  });

  it("pairs on a Sunshine that has no pairing ids yet", async () => {
    const stub = await sunshine({ legacy: true, legacyPin: "4821" });
    expect(await api(stub).pair("4821", "cafe")).toEqual({ ok: true });
    expect(stub.calls.at(-1)?.body).toEqual({ pin: "4821", name: "cafe" });
    expect(await api(stub).pair("0000", "cafe")).toMatchObject({ ok: false });
  });

  it("closes a session: cuts every client's stream, unpairs all, closes the app", async () => {
    const stub = await sunshine();
    stub.clients = [
      { name: "cafe-1", uuid: "u1", enabled: true },
      { name: "cafe-2", uuid: "u2", enabled: true },
    ];
    await api(stub).closeSession();
    expect(stub.clients).toEqual([]);
    expect(stub.calls.map((call) => `${call.method} ${call.path}`)).toEqual([
      "GET /api/clients/list",
      "POST /api/clients/update",
      "POST /api/clients/update",
      "POST /api/clients/unpair-all",
      "POST /api/apps/close",
    ]);
    expect(stub.calls[1].body).toEqual({ uuid: "u1", enabled: false });
  });

  it("closes a session on a Sunshine that cannot disable a single client", async () => {
    const stub = await sunshine({ legacy: true });
    stub.clients = [{ name: "cafe-1", uuid: "u1", enabled: true }];
    await api(stub).closeSession();
    expect(stub.clients).toEqual([]);
  });

  it("lists the paired clients", async () => {
    const stub = await sunshine();
    stub.clients = [{ name: "cafe-1", uuid: "u1", enabled: true }];
    expect(await api(stub).clients()).toEqual([{ name: "cafe-1", uuid: "u1" }]);
  });

  it("sends no Origin or Referer, which Sunshine would hold to its CSRF rules", async () => {
    const stub = await sunshine();
    await api(stub).closeSession();
    for (const call of stub.calls) {
      expect(call.headers.origin).toBeUndefined();
      expect(call.headers.referer).toBeUndefined();
    }
  });
});
