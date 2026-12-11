// How a machine's hardware is written on the pages. What the agent detected
// is stored as Windows names it; this only changes how it reads.

/**
 * A processor's name without what a renter does not read: the trademark
 * signs, the word "CPU", the clock speed and AMD's "8-Core Processor". The
 * agent appends ", N threads"; that becomes " · N threads".
 */
export function cpuLabel(cpu: string): string {
  const [, model = cpu, threads] = /^(.*?)(?:,\s*(\d+) threads?)?\s*$/.exec(cpu) ?? [];
  const name = model
    .replace(/\((?:R|TM|C)\)/gi, " ")
    .replace(/@\s*[\d.]+\s*[GM]Hz/gi, " ")
    .replace(/\b\d+-Core(?:\s+Processor)?\b/gi, " ")
    .replace(/\bCPU\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const count = Number(threads ?? 0);
  if (name === "") return "";
  return count > 0 ? `${name} · ${count} ${count === 1 ? "thread" : "threads"}` : name;
}

/** The longest name a seller may give a machine. */
export const MAX_MACHINE_NAME = 40;

/** What a machine is called: the seller's name for it, else its graphics card's. */
export function machineName(name: string, gpu: string): string {
  return name.trim() || gpu;
}
