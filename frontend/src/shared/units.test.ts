import { describe, expect, it } from "vitest";

import { ada, clock, duration, explorerTx, shorten } from "./units";

describe("units", () => {
  it("writes lovelace as ADA with two to six decimals", () => {
    expect(ada(12_000_000)).toBe("12.00");
    expect(ada(200_000)).toBe("0.20");
    expect(ada(1_234_567)).toBe("1.234567");
    expect(ada(1_230_000)).toBe("1.23");
    expect(ada(0)).toBe("0.00");
  });

  it("writes elapsed time as a clock", () => {
    expect(clock(0)).toBe("00:00");
    expect(clock(452_900)).toBe("07:32");
    expect(clock(3_723_000)).toBe("1:02:03");
    expect(clock(-5)).toBe("00:00");
  });

  it("writes a number of minutes as a duration", () => {
    expect(duration(45)).toBe("45 min");
    expect(duration(60)).toBe("1 h");
    expect(duration(90)).toBe("1 h 30 min");
  });

  it("shortens long identifiers only", () => {
    expect(shorten("addr_test1qpg8c0wl0zmr8vah8paedwq32m8uw")).toBe("addr_test1qp…32m8uw");
    expect(shorten("short")).toBe("short");
  });

  it("links a transaction to the explorer of its network", () => {
    expect(explorerTx("preprod", "ab")).toBe("https://preprod.cardanoscan.io/transaction/ab");
    expect(explorerTx("mainnet", "ab")).toBe("https://cardanoscan.io/transaction/ab");
  });
});
