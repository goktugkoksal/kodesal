import { ada } from "@/shared/units";

/** What an hour costs, and the per-minute rate it is billed at. */
export function Price({ perMinute, large }: { perMinute: number; large?: boolean }) {
  return (
    <div className={large ? "price large" : "price"}>
      <p className="price-hour">
        {ada(perMinute * 60)} <small>ADA / {large ? "hour" : "h"}</small>
      </p>
      <p className="price-minute">
        <span className="mono">{ada(perMinute)}</span> ADA per minute
        {large && " · billed only for minutes you play"}
      </p>
    </div>
  );
}
