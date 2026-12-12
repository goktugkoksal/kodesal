"use client";

import { useEffect, useState } from "react";

import { adaNumber, perMinuteNumber } from "@/shared/format";

import { billingAt } from "./clock";

export type Example = { gpu: string; city: string; pricePerMinute: number };

/**
 * What a session on the cheapest machine online would be costing by now. An
 * illustration with a made-up clock, and it says so: the tag is always there.
 */
export function BillingPill({ example, startedAt }: { example: Example; startedAt: number | null }) {
  const [now, setNow] = useState<number | null>(null);

  useEffect(() => {
    if (startedAt === null) return;
    let timer = 0;
    // On the second of the example's own clock, so the pill turns over with
    // the meter, not up to a second after it.
    const tick = () => {
      const at = Date.now();
      setNow(at);
      timer = window.setTimeout(tick, 1000 - ((at - startedAt) % 1000) + 5);
    };
    tick();
    return () => window.clearTimeout(timer);
  }, [startedAt]);

  const billing = startedAt === null || now === null ? null : billingAt(now - startedAt, example.pricePerMinute);

  return (
    <p className="hero-pill" aria-label="An example of how a session is billed">
      <span className="live">
        <span className="dot" aria-hidden="true" />
        Live
      </span>
      <span className="what">
        {example.gpu} · {example.city}
      </span>
      <span>
        <b className="mono time">{billing ? billing.time : "--:--"}</b> played
      </span>
      <span>
        <b className="mono">{billing ? adaNumber(billing.billedLovelace) : "-.--"}</b> ADA billed
      </span>
      <span className="per-minute">
        <b className="mono">+{perMinuteNumber(example.pricePerMinute)}</b> ADA/min
      </span>
      <span className="example">Example</span>
    </p>
  );
}
