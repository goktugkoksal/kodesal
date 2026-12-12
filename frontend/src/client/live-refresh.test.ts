import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { startLiveRefresh } from "./live-refresh";

/** A document whose visibility the test switches. */
function fakeDocument(state: DocumentVisibilityState = "visible") {
  const listeners = new Set<() => void>();
  return {
    visibilityState: state,
    addEventListener: (_: "visibilitychange", listener: () => void) => void listeners.add(listener),
    removeEventListener: (_: "visibilitychange", listener: () => void) => void listeners.delete(listener),
    set(next: DocumentVisibilityState) {
      this.visibilityState = next;
      for (const listener of listeners) listener();
    },
    listeners,
  };
}

describe("live refresh", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("refreshes every 15 seconds while the tab is visible", () => {
    const refresh = vi.fn();
    startLiveRefresh(refresh, { doc: fakeDocument(), now: Date.now });
    vi.advanceTimersByTime(14_999);
    expect(refresh).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(refresh).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(30_000);
    expect(refresh).toHaveBeenCalledTimes(3);
  });

  it("asks nothing while the tab is hidden", () => {
    const refresh = vi.fn();
    const doc = fakeDocument();
    startLiveRefresh(refresh, { doc, now: Date.now });
    vi.advanceTimersByTime(5_000);
    doc.set("hidden");
    vi.advanceTimersByTime(120_000);
    expect(refresh).not.toHaveBeenCalled();
  });

  it("catches up at once when shown again after a refresh fell due", () => {
    const refresh = vi.fn();
    const doc = fakeDocument();
    startLiveRefresh(refresh, { doc, now: Date.now });
    doc.set("hidden");
    vi.advanceTimersByTime(60_000);
    doc.set("visible");
    vi.advanceTimersByTime(0);
    expect(refresh).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(15_000);
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it("keeps the rhythm when shown again before a refresh is due", () => {
    const refresh = vi.fn();
    const doc = fakeDocument();
    startLiveRefresh(refresh, { doc, now: Date.now });
    vi.advanceTimersByTime(4_000);
    doc.set("hidden");
    vi.advanceTimersByTime(3_000);
    doc.set("visible");
    vi.advanceTimersByTime(7_999);
    expect(refresh).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("starts paused in a hidden tab", () => {
    const refresh = vi.fn();
    const doc = fakeDocument("hidden");
    startLiveRefresh(refresh, { doc, now: Date.now });
    vi.advanceTimersByTime(60_000);
    expect(refresh).not.toHaveBeenCalled();
  });

  it("stops for good", () => {
    const refresh = vi.fn();
    const doc = fakeDocument();
    const stop = startLiveRefresh(refresh, { doc, now: Date.now });
    stop();
    vi.advanceTimersByTime(60_000);
    doc.set("visible");
    vi.advanceTimersByTime(60_000);
    expect(refresh).not.toHaveBeenCalled();
    expect(doc.listeners.size).toBe(0);
  });
});
