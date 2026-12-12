// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";

import type { SessionAnswer } from "@/server/relay";
import type { Listing } from "@/server/listings";
import type { OwnMachine } from "@/server/reputation";
import type { Session } from "@/server/sessions";

// No wallet extension in a test: every component sees a connected wallet that does nothing.
vi.mock("@/client/wallet", () => ({
  useWallet: () => ({
    installed: [],
    wallet: undefined,
    address: "addr_test1qexample",
    keyHash: "ab".repeat(28),
    profile: { lovelace: 19_999_980 },
    refresh() {},
    connecting: false,
    error: undefined,
    connect: async () => true,
    disconnect() {},
  }),
  loadLibrary: async () => ({}),
}));

// Nothing reaches a backend: every call waits forever, and no receipt worker starts.
vi.mock("@/client/api", () => {
  const never = () => new Promise(() => {});
  const calls = ["registerSession", "fetchSession", "postReceipt", "postPin", "postScreen", "postGame", "noteRefund", "endSession", "fetchInvite", "fetchListing", "postTerms", "fetchWalletSessions", "fetchMachines", "postRating"];
  return { BackendError: class extends Error {}, ...Object.fromEntries(calls.map((name) => [name, never])) };
});
vi.stubGlobal("fetch", () => new Promise(() => {}));
vi.mock("@/client/receipt-feed", () => ({ startReceipts: () => ({ take() {}, stop() {} }) }));

// React's act() outside a test renderer.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** The page as a browser shows it once its effects have run. */
async function render(node: ReactNode): Promise<string> {
  const host = document.createElement("div");
  const root = createRoot(host);
  await act(async () => root.render(node));
  const html = host.innerHTML;
  await act(async () => root.unmount());
  return html;
}

const { SessionMeter } = await import("./SessionMeter");
const { Machine } = await import("./Machine");
const { MachineManager } = await import("./MyMachines");
const { Price } = await import("./Price");

// Awkward amounts: 20 ADA/h is 333 333 lovelace a minute (19.99998 ADA/h).
const PRICE = 333_333;
const LOCKED = 19_999_980;
const NOW = 1_800_000_000_000;

const session = (over: Partial<Session>): Session => ({
  lockTxHash: "a".repeat(64),
  outputIndex: 0,
  listingId: "l1",
  buyer: "b".repeat(56),
  sessionVk: "c".repeat(64),
  pricePerMinute: PRICE,
  maxMinutes: 60,
  lockedLovelace: LOCKED,
  deadline: NOW + 3_600_000,
  status: "active",
  startedAt: NOW - 600_000,
  pairedAt: NOW - 570_000,
  endedAt: null,
  settledBy: null,
  minutes: 9,
  ...over,
});

const answer = (s: Session, events: SessionAnswer["events"] = []): SessionAnswer =>
  ({ session: s, events, now: NOW, pinSubmittedAt: null, rating: null, rateable: false }) as unknown as SessionAnswer;

const listing: Listing = {
  id: "l1",
  title: "RTX box",
  name: "RTX box",
  gpu: "NVIDIA RTX 4070",
  vramGb: 12,
  cpu: "AMD Ryzen 7 7700",
  ramGb: 32,
  os: "Windows",
  city: "Istanbul",
  country: "TR",
  games: [],
  steam: [],
  steamOnly: true,
  pricePerMinute: PRICE,
  maxMinutes: 95,
  description: "",
  seller: "addr_test1qexample",
  sellerKey: "ab".repeat(28),
  claimKey: "cd".repeat(28),
  agentAddress: "addr_test1qagent",
  agentLovelace: 3_166_664,
  online: true,
  open: true,
  inUse: false,
  paused: false,
  starting: false,
} as unknown as Listing;

/** The page's text without the On-chain details, which alone may show exact amounts. */
function visibleText(html: string): string {
  return html
    .replace(/<details class="more">[\s\S]*?<\/details>/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&[a-z]+;/g, " ")
    .replace(/\s+/g, " ");
}

/** Every amount in the text, with what follows it: "16.67 ADA", "0.333 ADA/min". */
function amounts(text: string): { number: string; unit: string }[] {
  return [...text.matchAll(/(\d[\d,]*(?:\.\d+)?)\s*(ADA\/min|ADA\/h|ADA \/ hour|ADA \/ h|ADA)/g)].map((m) => ({
    number: m[1],
    unit: m[2],
  }));
}

const decimals = (number: string) => (number.includes(".") ? number.split(".")[1].length : 0);

function expectTidy(html: string) {
  const text = visibleText(html);
  for (const raw of ["19.99998", "0.333333", "3.166664", "0.96975", "16.833316"]) expect(text).not.toContain(raw);
  const found = amounts(text);
  expect(found.length).toBeGreaterThan(0);
  for (const { number, unit } of found) {
    if (unit === "ADA/min") expect(decimals(number), `${number} ${unit}`).toBeLessThanOrEqual(3);
    else expect(decimals(number), `${number} ${unit}`).toBeLessThanOrEqual(2);
  }
  // No other long decimal anywhere on the surface either.
  expect(text).not.toMatch(/\d\.\d{4,}/);
}

describe("amounts on the surface have at most the allowed decimals", () => {
  it("on a running session", async () => {
    const html = await render(
      <SessionMeter
        lockTxHash={"a".repeat(64)}
        listing={{ id: "l1", title: "RTX box", city: "Istanbul" }}
        network="preprod"
        feeBps={150}
        settingsPolicyId={undefined}
        minuteMs={60_000}
        initial={answer(session({ minutes: 9 }), [{ kind: "accepted", detail: "", at: NOW } as never])}
      />,
    );
    expectTidy(html);
  });

  it("on the receipt of a settled session, with the exact amounts only in On-chain details", async () => {
    const html = await render(
      <SessionMeter
        lockTxHash={"a".repeat(64)}
        listing={{ id: "l1", title: "RTX box", city: "Istanbul" }}
        network="preprod"
        feeBps={150}
        settingsPolicyId={undefined}
        minuteMs={60_000}
        initial={answer(session({ status: "settled", minutes: 10, settledBy: "d".repeat(64), endedAt: NOW }), [
          { kind: "claimed", detail: "d".repeat(64), at: NOW } as never,
        ])}
      />,
    );
    expectTidy(html);
    expect(html).toContain("Back in your wallet");
    expect(html).toContain("16.67 ADA");
    // The contract's own figures, to the lovelace, under On-chain details.
    expect(html).toContain("19.999980 ADA");
    expect(html).toContain("0.333333 ADA");
    expect(html).toContain("16.666650 ADA");
  });

  it("on a marketplace card and a price", async () => {
    expectTidy(await render(<Machine listing={listing} now={NOW} />));
    const price = visibleText(await render(<Price perMinute={PRICE} large />));
    expect(price).toContain("20 ADA / hour");
    expect(price).toContain("0.333 ADA/min");
  });

  it("on My machines", async () => {
    const machine: OwnMachine = {
      listing,
      earned: 3_166_664,
      claims: [{ lockTxHash: "a".repeat(64), claimTx: "d".repeat(64), at: NOW, minutes: 3, lovelace: 969_750 } as never],
    };
    const html = await render(
      <MachineManager machine={machine} seller={undefined} now={NOW} network="preprod" canFund onSaved={() => {}} />,
    );
    expectTidy(html);
    expect(visibleText(html)).toContain("3.17 ADA");
  });
});
