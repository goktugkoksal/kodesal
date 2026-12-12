"use client";

import Link from "next/link";

type Options = { gpus: string[]; locations: string[]; games: string[] };
type Chosen = { gpu?: string; location?: string; game?: string; maxPrice?: string; online?: string };

function Choice(props: { name: string; label: string; any: string; options: string[]; chosen?: string }) {
  return (
    <label className="field">
      <span>{props.label}</span>
      <select name={props.name} defaultValue={props.chosen ?? ""}>
        <option value="">{props.any}</option>
        {props.options.map((option) => (
          <option key={option}>{option}</option>
        ))}
      </select>
    </label>
  );
}

/** The marketplace filters: a plain GET form that submits itself on change. */
export function FilterBar({ options, chosen }: { options: Options; chosen: Chosen }) {
  const filtered = Object.values(chosen).some(Boolean);
  return (
    <form
      className="filters"
      action="/marketplace"
      method="get"
      aria-label="Filter machines"
      onChange={(event) => event.currentTarget.requestSubmit()}
    >
      <Choice name="game" label="Game" any="Any game" options={options.games} chosen={chosen.game} />
      <Choice name="location" label="Region" any="Anywhere" options={options.locations} chosen={chosen.location} />
      <Choice name="gpu" label="GPU" any="Any GPU" options={options.gpus} chosen={chosen.gpu} />
      <label className="field">
        <span>Max price / hour</span>
        <span className="with-unit">
          <input
            name="maxPrice"
            type="number"
            min="0"
            step="any"
            inputMode="decimal"
            placeholder="No limit"
            defaultValue={chosen.maxPrice ?? ""}
          />
          <span>ADA</span>
        </span>
      </label>
      <label className="check">
        <input type="checkbox" name="online" value="1" defaultChecked={!!chosen.online} />
        Online only
      </label>
      <noscript>
        <button className="btn">Apply</button>
      </noscript>
      {filtered && (
        <Link className="clear" href="/marketplace">
          Clear filters
        </Link>
      )}
    </form>
  );
}
