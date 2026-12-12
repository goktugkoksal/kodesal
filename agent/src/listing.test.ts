import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ListingNote } from "kodesal-off-chain";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { Machine } from "./detect.js";
import {
  addressLovelace,
  fileState,
  ListingPublisher,
  type AgentState,
  type ListingAnswer,
  type SignedNote,
} from "./listing.js";

const NOW = 1_800_000_000_000;
const SELLER = "addr_test1seller";
const machine: Machine = {
  gpu: "NVIDIA Tesla T4",
  vramGb: 15,
  cpu: "Xeon, 4 threads",
  ramGb: 16,
  os: "Windows Server 2022",
  city: "Stockholm",
  country: "Sweden",
  games: [{ appId: 730, name: "Counter-Strike 2" }],
};
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

/** The marketplace, the wallet and the disk around a publisher. */
class World {
  now = NOW;
  saved: AgentState = {};
  sent: { kind: string; note: SignedNote }[] = [];
  answer: ListingAnswer = { id: "pc-abababababab", seller: null, token: null };
  lovelace: bigint | undefined | Error = 12_000_000n;
  log: string[] = [];
  tokens = ["first-secret", "second-secret"];
  notReady: string | undefined | Error = undefined;

  publisher() {
    const send = (kind: string) => async (note: SignedNote) => {
      this.sent.push({ kind, note });
      return this.answer;
    };
    return new ListingPublisher({
      backend: { describe: send("describe"), heartbeat: send("heartbeat") },
      sign: async (note: ListingNote) => ({ key: "agent", signature: JSON.stringify(note) }),
      detect: async () => machine,
      balance: async () => {
        if (this.lovelace instanceof Error) throw this.lovelace;
        return this.lovelace;
      },
      notReady: async () => {
        if (this.notReady instanceof Error) throw this.notReady;
        return this.notReady;
      },
      state: { load: () => structuredClone(this.saved), save: (state) => (this.saved = structuredClone(state)) },
      address: "addr_test1agent",
      marketUrl: "http://market.example:3000",
      now: () => this.now,
      log: (line) => this.log.push(line),
      newToken: () => this.tokens.shift()!,
    });
  }

  details() {
    return this.sent.map(({ note }) => JSON.parse(note.detail) as Record<string, unknown>);
  }
}

let world: World;
beforeEach(() => {
  world = new World();
});

describe("describing the machine", () => {
  it("sends what was detected with the agent's address, signed as a description", async () => {
    await world.publisher().describe();
    expect(world.sent).toHaveLength(1);
    const { kind, note } = world.sent[0]!;
    expect(kind).toBe("describe");
    expect(JSON.parse(note.detail)).toMatchObject({ agentAddress: "addr_test1agent", ...machine });
    expect(note.signature).toEqual({ key: "agent", signature: JSON.stringify({ kind: "describe", at: NOW, detail: note.detail }) });
  });

  it("names no price, hours or seller", async () => {
    await world.publisher().describe();
    expect(Object.keys(world.details()[0]!).sort()).toEqual(
      ["agentAddress", "city", "country", "cpu", "games", "gpu", "onboardHash", "os", "ramGb", "vramGb"].sort(),
    );
  });

  it("announces the hash of its onboarding secret, never the secret", async () => {
    await world.publisher().describe();
    expect(world.details()[0]!.onboardHash).toBe(sha256("first-secret"));
    expect(JSON.stringify(world.sent)).not.toContain("first-secret");
  });

  it("keeps one secret over restarts, so that a link printed earlier still works", async () => {
    await world.publisher().describe();
    await world.publisher().describe();
    expect(world.details().map((detail) => detail.onboardHash)).toEqual([sha256("first-secret"), sha256("first-secret")]);
  });
});

describe("the onboarding link", () => {
  it("points at the seller page of the listing and carries the secret after the #", async () => {
    const publisher = world.publisher();
    expect(publisher.onboardingLink()).toBeUndefined();
    await publisher.describe();
    expect(publisher.onboardingLink()).toBe("http://market.example:3000/sell/pc-abababababab#first-secret");
  });

  it("keeps its secret for a day, then gets a new one", async () => {
    const publisher = world.publisher();
    await publisher.describe();
    world.now = NOW + 24 * 60 * 60_000 - 1;
    await publisher.describe();
    expect(publisher.onboardingLink()).toContain("#first-secret");
    world.now = NOW + 24 * 60 * 60_000;
    await publisher.describe();
    expect(publisher.onboardingLink()).toBe("http://market.example:3000/sell/pc-abababababab#second-secret");
    expect(world.details().at(-1)!.onboardHash).toBe(sha256("second-secret"));
    expect(world.saved).toMatchObject({ onboardToken: "second-secret", onboardAt: String(world.now) });
  });

  it("gets a new secret when one is asked for, and in place of one kept without its time", async () => {
    world.saved = { onboardToken: "from-an-older-version", listingId: "pc-abababababab" };
    const publisher = world.publisher();
    await publisher.describe();
    expect(publisher.onboardingLink()).toContain("#first-secret");
    await publisher.describe(true);
    expect(publisher.onboardingLink()).toContain("#second-secret");
  });

  it("is gone once a seller is bound", async () => {
    const publisher = world.publisher();
    await publisher.describe();
    world.answer = { ...world.answer, seller: SELLER, token: "first-secret" };
    await publisher.beat();
    expect(publisher.onboardingLink()).toBeUndefined();
  });
});

describe("the seller the agent serves", () => {
  it("is nobody until the marketplace names one", async () => {
    const publisher = world.publisher();
    await publisher.describe();
    await publisher.beat();
    expect(publisher.seller()).toBeUndefined();
  });

  it("is the one the marketplace names together with the agent's own secret", async () => {
    const publisher = world.publisher();
    await publisher.describe();
    world.answer = { ...world.answer, seller: SELLER, token: "first-secret" };
    await publisher.beat();
    expect(publisher.seller()).toBe(SELLER);
    expect(world.saved).toEqual({ seller: SELLER, listingId: "pc-abababababab" });
    expect(world.log.join("\n")).toContain(SELLER);
  });

  it("is nobody when the marketplace names one without that secret", async () => {
    const publisher = world.publisher();
    await publisher.describe();
    for (const token of [null, "a guess", ""]) {
      world.answer = { ...world.answer, seller: "addr_test1stranger", token };
      await publisher.beat();
      expect(publisher.seller()).toBeUndefined();
    }
    expect(world.log.filter((line) => line.includes("onboarding link"))).toHaveLength(1);
  });

  it("stays the same whatever the marketplace says later", async () => {
    const publisher = world.publisher();
    await publisher.describe();
    world.answer = { ...world.answer, seller: SELLER, token: "first-secret" };
    await publisher.beat();
    world.answer = { ...world.answer, seller: "addr_test1stranger", token: "first-secret" };
    await publisher.beat();
    await publisher.describe();
    expect(publisher.seller()).toBe(SELLER);
    expect(world.log.join("\n")).toMatch(/serves nobody else/);
  });

  it("is remembered over a restart, and no new secret is made for a bound agent", async () => {
    world.saved = { seller: SELLER, listingId: "pc-abababababab" };
    const publisher = world.publisher();
    expect(publisher.seller()).toBe(SELLER);
    await publisher.describe();
    expect(world.details()[0]).not.toHaveProperty("onboardHash");
    expect(world.tokens).toHaveLength(2);
  });
});

describe("a heartbeat while the machine starts up", () => {
  it("says \"starting\" while the machine cannot let a buyer in, and nothing of it once it can", async () => {
    const publisher = world.publisher();
    world.notReady = "Steam is updating";
    await publisher.beat();
    world.notReady = new Error("tasklist answered 1");
    await publisher.beat();
    world.notReady = undefined;
    await publisher.beat();
    expect(world.details()).toEqual([
      { lovelace: 12_000_000, state: "starting" },
      { lovelace: 12_000_000, state: "starting" },
      { lovelace: 12_000_000 },
    ]);
  });
});

describe("a pause by the seller", () => {
  it("is learnt from the marketplace's answer to a heartbeat, and said once in the log", async () => {
    const publisher = world.publisher();
    await publisher.beat();
    expect(publisher.paused()).toBe(false);
    world.answer = { ...world.answer, paused: true };
    await publisher.beat();
    await publisher.beat();
    expect(publisher.paused()).toBe(true);
    expect(world.log.filter((line) => /Paused by the seller/.test(line))).toHaveLength(1);
    world.answer = { ...world.answer, paused: false };
    await publisher.beat();
    expect(publisher.paused()).toBe(false);
    expect(world.log.at(-1)).toMatch(/Available again/);
  });

  it("is not assumed of a marketplace that does not say", async () => {
    const publisher = world.publisher();
    await publisher.beat();
    expect(publisher.paused()).toBe(false);
    expect(world.log).toEqual([]);
  });
});

describe("a heartbeat", () => {
  it("carries the agent's balance, signed as a heartbeat", async () => {
    await world.publisher().beat();
    const { kind, note } = world.sent[0]!;
    expect(kind).toBe("heartbeat");
    expect(note.detail).toBe('{"lovelace":12000000}');
    expect(JSON.parse(note.signature.signature)).toMatchObject({ kind: "heartbeat", at: NOW });
  });

  it("goes out without a balance when that cannot be read", async () => {
    world.lovelace = undefined;
    await world.publisher().beat();
    world.lovelace = new Error("provider down");
    await world.publisher().beat();
    expect(world.sent.map(({ note }) => note.detail)).toEqual(['{"lovelace":null}', '{"lovelace":null}']);
  });

  it("is always later than the note before it, also within one millisecond", async () => {
    const publisher = world.publisher();
    await publisher.describe();
    await publisher.beat();
    await publisher.beat();
    expect(world.sent.map(({ note }) => note.at)).toEqual([NOW, NOW + 1, NOW + 2]);
  });
});

describe("the state file", () => {
  let directory: string;
  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "agent-state-"));
  });
  afterEach(() => rmSync(directory, { recursive: true, force: true }));

  it("holds what was saved", () => {
    const store = fileState(join(directory, "state.json"));
    expect(store.load()).toEqual({});
    store.save({ seller: SELLER, listingId: "pc-1" });
    expect(fileState(join(directory, "state.json")).load()).toEqual({ seller: SELLER, listingId: "pc-1" });
    expect(JSON.parse(readFileSync(join(directory, "state.json"), "utf-8"))).toEqual({ seller: SELLER, listingId: "pc-1" });
  });

  it("reads as empty when it is broken", () => {
    writeFileSync(join(directory, "state.json"), "{ half");
    expect(fileState(join(directory, "state.json")).load()).toEqual({});
  });
});

describe("the agent's balance", () => {
  it("is the lovelace the provider reports for its address", async () => {
    const asked: string[] = [];
    const get = async (path: string) => {
      asked.push(path);
      return { amount: [{ unit: "abc", quantity: "5" }, { unit: "lovelace", quantity: "12500000" }] };
    };
    expect(await addressLovelace(get, "addr_test1agent")).toBe(12_500_000n);
    expect(asked).toEqual(["addresses/addr_test1agent"]);
  });

  it("is nothing for an address the chain has never seen", async () => {
    const get = async () => {
      throw JSON.stringify({ data: { status_code: 404 }, headers: {}, status: 404 });
    };
    expect(await addressLovelace(get, "addr_test1agent")).toBe(0n);
  });

  it("is unknown, not nothing, when the provider fails or answers something else", async () => {
    const failing = async () => {
      throw JSON.stringify({ data: {}, headers: {}, status: 500 });
    };
    expect(await addressLovelace(failing, "addr_test1agent")).toBeUndefined();
    expect(await addressLovelace(async () => [], "addr_test1agent")).toBeUndefined();
    expect(await addressLovelace(async () => ({ amount: [] }), "addr_test1agent")).toBeUndefined();
  });
});
