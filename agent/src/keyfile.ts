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
