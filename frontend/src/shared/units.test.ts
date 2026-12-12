import { describe, expect, it } from "vitest";

import {
  adaCents,
  adaPerHour,
  adaPerMinute,
  hourlyBilling,
  durationChoices,
  ada,
  clock,
  duration,
  explorerTx,
  minuteOf,
  perMinute,
  presence,
  shorten,
  shownTime,
  timeOfDay,
  toLocalMinute,
  toUtcMinute,
} from "./units";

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

describe("the time a session's clock shows", () => {
  const session = { status: "ended", pairedAt: 1_000_000, endedAt: 1_000_000 + 200_000, minutes: 3, maxMinutes: 15 };
  const MINUTE = 60_000;

  it("runs from the pairing while the session is active, up to the rented time", () => {
    const active = { ...session, status: "active", endedAt: null };
    expect(shownTime(active, 1_000_000 + 90_000, MINUTE)).toBe(90_000);
    expect(shownTime(active, 1_000_000 + 20 * MINUTE, MINUTE)).toBe(15 * MINUTE);
  });

  it("is zero for a session nobody was paired in", () => {
    expect(shownTime({ ...session, pairedAt: null }, 2_000_000, MINUTE)).toBe(0);
  });

  it("stops at the end of an ended session", () => {
    expect(shownTime(session, 9_000_000, MINUTE)).toBe(200_000);
  });

  it("is at most the minutes billed once the session is settled", () => {
    // Marked ended only when the claim confirmed, 17:44 after pairing.
    const settled = { ...session, status: "settled", endedAt: 1_000_000 + 1_064_000, minutes: 15 };
    expect(shownTime(settled, 9_000_000, MINUTE)).toBe(15 * MINUTE);
    expect(shownTime({ ...settled, minutes: 0 }, 9_000_000, MINUTE)).toBe(0);
  });

  it("is the time played when a settled session ended inside its last billed minute", () => {
    const settled = { ...session, status: "settled", endedAt: 1_000_000 + 170_000, minutes: 3 };
    expect(shownTime(settled, 9_000_000, MINUTE)).toBe(170_000);
  });
});

describe("a listing's status line", () => {
  const station = { online: true, open: true, inUse: false };
  it("says Online only for a station that can be rented now", () => {
    expect(presence(station)).toBe("Online");
    expect(presence({ ...station, online: false })).toBe("Offline");
    expect(presence({ ...station, inUse: true })).toBe("In use");
    expect(presence({ ...station, open: false })).toBe("Closed now");
    expect(presence({ online: false, open: false, inUse: true })).toBe("Offline");
  });

  it("says Starting up while the machine's agent says it cannot take a buyer yet", () => {
    expect(presence({ ...station, starting: true })).toBe("Starting up");
    expect(presence({ ...station, starting: true, paused: true, open: false })).toBe("Starting up");
    expect(presence({ ...station, starting: true, inUse: true })).toBe("In use");
    expect(presence({ ...station, starting: true, online: false })).toBe("Offline");
  });

  it("writes hours as HH:MM", () => {
    expect(timeOfDay(0)).toBe("00:00");
    expect(timeOfDay(605)).toBe("10:05");
    expect(timeOfDay(1439)).toBe("23:59");
  });
});

describe("a seller's hours and price", () => {
  it("move between the seller's clock and UTC, around midnight too", () => {
    // Istanbul is UTC+3: getTimezoneOffset() is -180.
    expect(toUtcMinute(18 * 60, -180)).toBe(15 * 60);
    expect(toUtcMinute(60, -180)).toBe(22 * 60);
    expect(toLocalMinute(22 * 60, -180)).toBe(60);
    // New York in winter is UTC-5: 300.
    expect(toUtcMinute(21 * 60, 300)).toBe(2 * 60);
    expect(toLocalMinute(toUtcMinute(1234, 300), 300)).toBe(1234);
  });

  it("read HH:MM, and nothing else", () => {
    expect(minuteOf("00:00")).toBe(0);
    expect(minuteOf("18:30")).toBe(1110);
    expect(minuteOf("24:00")).toBeUndefined();
    expect(minuteOf("7:5")).toBeUndefined();
    expect(minuteOf("")).toBeUndefined();
  });

  it("turn ADA per hour into lovelace per minute", () => {
    expect(perMinute(12)).toBe(200_000);
    expect(perMinute(1)).toBe(16_667);
    expect(perMinute(0.6)).toBe(10_000);
  });
});

describe("the durations a station offers", () => {
  it("go up to the listing's longest rental", () => {
    expect(durationChoices(480)).toEqual([15, 30, 60, 120, 180, 240, 360, 480]);
    expect(durationChoices(1440).at(-1)).toBe(1440);
  });

  it("end with the longest rental itself when it is not a round step", () => {
    expect(durationChoices(300)).toEqual([15, 30, 60, 120, 180, 240, 300]);
    expect(durationChoices(45)).toEqual([15, 30, 45]);
  });

  it("are the one longest rental when it is shorter than every step", () => {
    expect(durationChoices(10)).toEqual([10]);
  });

  it("stay as they were for a four-hour listing", () => {
    expect(durationChoices(240)).toEqual([15, 30, 60, 120, 180, 240]);
  });
});

describe("how a price reads", () => {
  it("is per hour to two decimals, and per minute to three", () => {
    expect(adaPerHour(333_333)).toBe("20");
    expect(adaPerMinute(333_333)).toBe("0.333");
    expect(adaPerHour(200_000)).toBe("12");
    expect(adaPerMinute(200_000)).toBe("0.2");
    expect(adaPerHour(10_000)).toBe("0.6");
    expect(adaPerMinute(10_000)).toBe("0.01");
    expect(adaPerHour(333_000)).toBe("19.98");
    expect(adaPerMinute(1_234_567)).toBe("1.235");
    expect(adaPerHour(25_000_000)).toBe("1500");
  });

  it("shows a running amount with two decimals", () => {
    expect(adaCents(333_333)).toBe("0.33");
    expect(adaCents(12_000_000)).toBe("12.00");
  });

  it("tells the seller the hourly price a typed one is billed at, when it differs", () => {
    expect(hourlyBilling(20)).toEqual({ perMinute: 333_333, effectiveHour: "19.99998" });
    expect(hourlyBilling(12)).toEqual({ perMinute: 200_000 });
    expect(hourlyBilling(0.6)).toEqual({ perMinute: 10_000 });
  });
});
