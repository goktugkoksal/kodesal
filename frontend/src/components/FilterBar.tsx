"use client";

import Link from "next/link";

type Options = { gpus: string[]; locations: string[]; games: string[] };
type Chosen = { gpu?: string; location?: string; game?: string; maxPrice?: string };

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
      action="/"
      method="get"
      onChange={(event) => event.currentTarget.requestSubmit()}
    >
      <Choice name="gpu" label="GPU" any="Any GPU" options={options.gpus} chosen={chosen.gpu} />
      <Choice name="location" label="Location" any="Anywhere" options={options.locations} chosen={chosen.location} />
      <Choice name="game" label="Game installed" any="Any game" options={options.games} chosen={chosen.game} />
      <label className="field">
        <span>Price up to</span>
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
          <span>ADA / hour</span>
        </span>
      </label>
      <noscript>
        <button className="button quiet">Apply</button>
      </noscript>
      {filtered && (
        <Link className="clear" href="/">
          Clear filters
        </Link>
      )}
    </form>
  );
}
