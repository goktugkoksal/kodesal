import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";

// Control of the game stream host. The agent needs three things from it: pair
// the buyer's Moonlight client when the buyer sends the PIN, cut everything
// off when the session ends, and say what it is. `Sunshine` is that contract;
// `SunshineApi` fulfils it over Sunshine's local configuration API, the one
// behind its web UI (https://localhost:47990).
//
// Endpoints as read from src/confighttp.cpp of Sunshine v2026.914.233613:
//
//   GET  /api/config               { version, platform, ... }
//   GET  /api/pin                  { pairings: [{ id, name, address }] }
//   POST /api/pin                  { pairing_id, pin, name } -> { status }
//   GET  /api/clients/list         { named_certs: [{ name, uuid, enabled }] }
//   POST /api/clients/update       { uuid, enabled } -> { status }
//   POST /api/clients/unpair-all   -> { status }
//   POST /api/apps/close           -> { status }
//
// Releases up to v2025.924 have no GET /api/pin and take { pin, name }; they
// have no /api/clients/update either. Both are handled below. `npm start
// check` (or `just agent check`) shows what the installed version answers.

export type PairResult = { ok: true } | { ok: false; why: string };

export interface Sunshine {
  /** The version of the host software. Throws when it cannot be reached. */
  version(): Promise<string>;
  /** Hand over the PIN a client is waiting to be paired with. */
  pair(pin: string, clientName: string): Promise<PairResult>;
  /** End of a session: stop the stream and forget every paired client. */
  closeSession(): Promise<void>;
}

type Answer = { status: number; json: Record<string, unknown> | undefined };

/** How long a request may take. Pairing answers only when Moonlight has finished its side. */
const TIMEOUT_MS = 15_000;
const PAIR_TIMEOUT_MS = 60_000;

export class SunshineApi implements Sunshine {
  private readonly base: URL;
  private readonly authorization: string;

  constructor(options: { url: string; user: string; password: string }) {
    this.base = new URL(options.url);
    this.authorization = `Basic ${Buffer.from(`${options.user}:${options.password}`).toString("base64")}`;
  }

  async version(): Promise<string> {
    const { json } = await this.call("GET", "/api/config");
    return typeof json?.version === "string" ? json.version : "unknown";
  }

  async pair(pin: string, clientName: string): Promise<PairResult> {
    const waiting = await this.call("GET", "/api/pin", undefined, [404]);
    if (waiting.status === 404) {
      // Before pairing ids: Sunshine matches the PIN to the waiting client itself.
      const { json } = await this.call("POST", "/api/pin", { pin, name: clientName }, [], PAIR_TIMEOUT_MS);
      return json?.status === true || json?.status === "true"
        ? { ok: true }
        : { ok: false, why: "Sunshine did not accept the PIN" };
    }
    const pairings = Array.isArray(waiting.json?.pairings)
      ? (waiting.json.pairings as { id?: unknown }[])
      : [];
    if (pairings.length === 0) {
      return { ok: false, why: "no device is waiting to pair: select the host in Moonlight first" };
    }
    // The PIN says which waiting client is the buyer's: only theirs takes it.
    for (const pairing of pairings) {
      const { json } = await this.call(
        "POST",
        "/api/pin",
        { pairing_id: pairing.id, pin, name: clientName },
        [400],
        PAIR_TIMEOUT_MS,
      );
      if (json?.status === true) return { ok: true };
    }
    return { ok: false, why: "Sunshine did not accept the PIN" };
  }

  /** The clients paired right now. */
  async clients(): Promise<{ name: string; uuid: string }[]> {
    const { json } = await this.call("GET", "/api/clients/list");
    const certs = Array.isArray(json?.named_certs) ? json.named_certs : [];
    return (certs as { name?: unknown; uuid?: unknown }[]).map((cert) => ({
      name: String(cert.name ?? ""),
      uuid: String(cert.uuid ?? ""),
    }));
  }

  async closeSession(): Promise<void> {
    // Disabling a client is what ends its running stream; unpairing alone
    // only removes its certificate. Older releases cannot disable (404).
    for (const client of await this.clients()) {
      await this.call("POST", "/api/clients/update", { uuid: client.uuid, enabled: false }, [404]);
    }
    await this.call("POST", "/api/clients/unpair-all");
    await this.call("POST", "/api/apps/close");
  }

  /**
   * One request. Sunshine's certificate is self-signed, generated on its first
   * start, so it is not verified; the address is the machine's own. No Origin
   * or Referer is sent: with either, Sunshine applies its CSRF rules.
   */
  private call(
    method: "GET" | "POST",
    path: string,
    body?: unknown,
    alsoFine: number[] = [],
    timeoutMs = TIMEOUT_MS,
  ): Promise<Answer> {
    const url = new URL(path, this.base);
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const headers: Record<string, string> = { authorization: this.authorization };
    if (payload !== undefined) {
      headers["content-type"] = "application/json";
      headers["content-length"] = String(Buffer.byteLength(payload));
    }
    return new Promise<Answer>((resolve, reject) => {
      const fail = (why: string) => reject(new Error(`Sunshine at ${this.base.origin}: ${why}`));
      const send = url.protocol === "https:" ? httpsRequest : httpRequest;
      const request = send(
        url,
        { method, headers, timeout: timeoutMs, rejectUnauthorized: false },
        (response) => {
          let raw = "";
          response.setEncoding("utf8");
          response.on("data", (chunk) => (raw += chunk));
          response.on("end", () => {
            const status = response.statusCode ?? 0;
            let json: Answer["json"];
            try {
              json = JSON.parse(raw);
            } catch {
              json = undefined;
            }
            if (status === 401) return fail("the user name or password is wrong");
            if (status === 403) return fail("refused this address (see origin_web_ui_allowed in its settings)");
            if (status === 307) return fail("has no user yet: open its web UI once and create one");
            if ((status < 200 || status > 299) && !alsoFine.includes(status)) {
              return fail(`${method} ${path} answered ${status}${typeof json?.error === "string" ? ` (${json.error})` : ""}`);
            }
            resolve({ status, json });
          });
        },
      );
      request.on("timeout", () => request.destroy(new Error("no answer in time")));
      request.on("error", (error) => fail(`${method} ${path} failed: ${error.message || "no connection"}`));
      request.end(payload);
    });
  }
}
