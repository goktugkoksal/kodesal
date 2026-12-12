import { perHourNumber, perMinuteNumber } from "@/shared/format";

/** What an hour costs, and the per-minute rate it is billed at. */
export function Price({ perMinute, large }: { perMinute: number; large?: boolean }) {
  return (
    <div className={large ? "price large" : "price"}>
      <p className="price-hour">
        {perHourNumber(perMinute)} <small>ADA / {large ? "hour" : "h"}</small>
      </p>
      <p className="price-minute">
        <span className="mono">{perMinuteNumber(perMinute)}</span> ADA/min
        {large && " · billed only for minutes you play"}
      </p>
    </div>
  );
}
