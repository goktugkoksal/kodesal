import { ada } from "@/shared/units";

/** A price plate: what an hour costs, and the per-minute rate it is billed at. */
export function Price({ perMinute }: { perMinute: number }) {
  return (
    <p className="price">
      <span className="price-hour">
        <span className="mono">{ada(perMinute * 60)}</span> ADA / hour
      </span>
      <span className="price-minute">billed by the minute, {ada(perMinute)} ADA each</span>
    </p>
  );
}
