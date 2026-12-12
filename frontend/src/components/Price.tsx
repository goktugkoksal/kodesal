import { adaPerHour, adaPerMinute } from "@/shared/units";

/** What an hour costs, and the per-minute rate it is billed at. */
export function Price({ perMinute, large }: { perMinute: number; large?: boolean }) {
  return (
    <div className={large ? "price large" : "price"}>
      <p className="price-hour">
        {adaPerHour(perMinute)} <small>ADA / {large ? "hour" : "h"}</small>
      </p>
      <p className="price-minute">
        <span className="mono">{adaPerMinute(perMinute)}</span> ADA/min
        {large && " · billed only for minutes you play"}
      </p>
    </div>
  );
}
