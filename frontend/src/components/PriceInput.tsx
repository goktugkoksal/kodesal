import { formatAdaPerMin } from "@/shared/format";
import { hourlyBilling } from "@/shared/units";

/**
 * The price, typed per hour. Under it: the exact price per minute it is
 * stored and billed as, and the hourly price that makes when it is not
 * exactly the one typed.
 */
export function PriceInput({ value, onChange, note }: { value: string; onChange(value: string): void; note?: string }) {
  const hourly = Number(value);
  const billing = Number.isFinite(hourly) && hourly > 0 ? hourlyBilling(hourly) : undefined;
  return (
    <label className="field">
      <span>Price per hour</span>
      <span className="with-unit">
        <input
          type="number"
          min="0.6"
          step="any"
          inputMode="decimal"
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
        <span>ADA/h</span>
      </span>
      {billing && (
        <span className="note mono">
          {formatAdaPerMin(billing.perMinute)}
          {billing.effectiveHour !== undefined && <> · billed as {billing.effectiveHour} ADA/h</>}
        </span>
      )}
      {note && <span className="note">{note}</span>}
    </label>
  );
}
