// The agent's key lives in one line of agent/.env.local: AGENT_MNEMONIC. These
// two functions read and write that line and nothing else, so `keygen` can add
// a key to a settings file without disturbing the rest of it.

const LINE = /^[ \t]*AGENT_MNEMONIC[ \t]*=[ \t]*(.*?)[ \t]*$/m;

/** The mnemonic a settings file holds, if it holds one. */
export function storedKey(file: string): string | undefined {
  const value = LINE.exec(file)?.[1].replace(/^(["'])(.*)\1$/, "$2").trim();
  return value ? value : undefined;
}

/**
 * The settings file with the mnemonic written into it: the existing file, or
 * the example when there is none yet. Undefined when the file already holds a
 * key, which is never replaced: funds and open sessions may depend on it.
 */
export function withAgentKey(
  existing: string | undefined,
  example: string,
  mnemonic: string,
): string | undefined {
  const file = existing ?? example;
  if (storedKey(file) !== undefined) return undefined;
  const line = `AGENT_MNEMONIC=${mnemonic}`;
  if (LINE.test(file)) return file.replace(LINE, line);
  return `${file}${file === "" || file.endsWith("\n") ? "" : "\n"}${line}\n`;
}

/**
 * A settings file with `values` written into it. A setting that has a line
 * already, live or commented out as in the example, is set on that line, so
 * the explanation above it still reads right; any other is added at the end.
 * A value never spans lines: one that would could smuggle in another setting.
 */
export function withSettings(file: string, values: Record<string, string>): string {
  let result = file;
  for (const [name, value] of Object.entries(values)) {
    if (!/^[A-Z][A-Z0-9_]*$/.test(name)) throw new Error(`"${name}" is not the name of a setting`);
    if (/[\r\n]/.test(value)) throw new Error(`The value of ${name} must be a single line`);
    const line = `${name}=${value}`;
    const live = new RegExp(`^[ \\t]*${name}[ \\t]*=.*$`, "m");
    const commented = new RegExp(`^[ \\t]*#[ \\t]*${name}[ \\t]*=.*$`, "m");
    if (live.test(result)) result = result.replace(live, () => line);
    else if (commented.test(result)) result = result.replace(commented, () => line);
    else result = `${result}${result === "" || result.endsWith("\n") ? "" : "\n"}${line}\n`;
  }
  return result;
}

/** The settings `init` takes from its environment, when they are set there. */
export const INIT_SETTINGS = [
  "DEMETER_API_KEY",
  "BACKEND_URL",
  "MARKET_URL",
  "BUYER_ACCESS",
  "MOONLIGHTWEB_URL",
  "MOONLIGHTWEB_HOST",
  "MOONLIGHTWEB_APP",
  "PUBLIC_PLAY_URL",
  "LISTING_CITY",
  "LISTING_COUNTRY",
  "STEAM_DIR",
] as const;

/**
 * A first settings file: the example, with the agent's new key and whatever
 * of `INIT_SETTINGS` the environment holds. Undefined when a file exists
 * already: it holds the agent's only key and is left exactly as it is.
 */
export function firstSettings(
  existing: string | undefined,
  example: string,
  mnemonic: string,
  env: Record<string, string | undefined>,
): string | undefined {
  if (existing !== undefined) return undefined;
  const values: Record<string, string> = {};
  for (const name of INIT_SETTINGS) {
    const value = env[name]?.trim();
    if (value) values[name] = value;
  }
  const keyed = withAgentKey(undefined, example, mnemonic);
  return keyed === undefined ? undefined : withSettings(keyed, values);
}

/**
 * An existing settings file pointed at another marketplace: the same file
 * with BACKEND_URL set to `url`. Undefined when there is nothing to change:
 * no address given, one that is no http(s) address, or the one the file has.
 */
export function withBackendUrl(existing: string, url: string | undefined): string | undefined {
  const wanted = url?.trim().replace(/\/+$/, "") ?? "";
  if (!/^https?:\/\/[^/\s]+/.test(wanted)) return undefined;
  const current = /^[ \t]*BACKEND_URL[ \t]*=[ \t]*(.*?)[ \t]*$/m.exec(existing)?.[1]?.replace(/\/+$/, "");
  return current === wanted ? undefined : withSettings(existing, { BACKEND_URL: wanted });
}
