import { execFile } from "node:child_process";
import { cpus, release, totalmem, type } from "node:os";

import { installedGames, usualSteamDirs, type SteamGame } from "./steam.js";

// What the agent finds out about the machine it runs on, for its listing:
// the graphics card and its memory, processor, memory, system, the installed
// Steam games, and roughly where it is. Nobody types these in.

export type Machine = {
  gpu: string;
  vramGb: number;
  cpu: string;
  ramGb: number;
  os: string;
  city: string;
  country: string;
  games: SteamGame[];
  /** Steam is all the machine offers: buyers pick among `games` and can add none. */
  steamOnly?: boolean;
};

const GIB = 1024 ** 3;
const UNKNOWN_GPU = { gpu: "Unknown graphics card", vramGb: 0 };

/**
 * The first card `nvidia-smi --query-gpu=name,memory.total
 * --format=csv,noheader,nounits` lists: "Tesla T4, 15360" (MiB).
 */
export function parseNvidiaSmi(output: string): { gpu: string; vramGb: number } | undefined {
  for (const line of output.split(/\r?\n/)) {
    const match = /^\s*(.+?)\s*,\s*(\d+)\s*$/.exec(line);
    if (match === null) continue;
    const name = match[1]!;
    return {
      gpu: (/^nvidia\b/i.test(name) ? name : `NVIDIA ${name}`).slice(0, 80),
      vramGb: Math.round(Number(match[2]) / 1024),
    };
  }
  return undefined;
}

/** What `WINDOWS_QUERY` prints: video controllers, their true memory, and the system. */
export type WindowsFacts = {
  /** Win32_VideoController: AdapterRAM is 32 bits, so 4 GB at most. */
  gpus?: { name?: string | null; ram?: number | null }[];
  /** The display drivers' own 64-bit memory size, from the registry. */
  wide?: { name?: string | null; ram?: number | null }[];
  os?: string | null;
  steam?: string | null;
};

/** One PowerShell command that prints a `WindowsFacts` as JSON. */
export const WINDOWS_QUERY = [
  "$ErrorActionPreference = 'SilentlyContinue'",
  "$class = 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}\\0*'",
  "@{",
  "  gpus = @(Get-CimInstance Win32_VideoController | ForEach-Object { @{ name = $_.Name; ram = [double]$_.AdapterRAM } })",
  "  wide = @(Get-ItemProperty $class | ForEach-Object { @{ name = $_.DriverDesc; ram = [double]$_.'HardwareInformation.qwMemorySize' } })",
  "  os = (Get-CimInstance Win32_OperatingSystem).Caption",
  "  steam = (Get-ItemProperty 'HKLM:\\SOFTWARE\\WOW6432Node\\Valve\\Steam').InstallPath",
  "} | ConvertTo-Json -Compress -Depth 4",
].join("\n");

/** Adapters that draw a screen without being a graphics card worth renting. */
const NOT_A_CARD = /basic display|basic render|remote display|virtual|indirect display|parsec|mirror|meta monitor/i;

/** The graphics card among Windows' video controllers: the real one with the most memory. */
export function windowsGpu(facts: WindowsFacts): { gpu: string; vramGb: number } | undefined {
  const wide = new Map<string, number>();
  for (const entry of facts.wide ?? []) {
    if (typeof entry?.name === "string" && typeof entry.ram === "number" && entry.ram > 0) {
      wide.set(entry.name, Math.max(entry.ram, wide.get(entry.name) ?? 0));
    }
  }
  const cards = (facts.gpus ?? [])
    .filter((card): card is { name: string; ram?: number | null } => typeof card?.name === "string" && card.name !== "")
    .map((card) => ({ name: card.name, bytes: wide.get(card.name) ?? (typeof card.ram === "number" ? card.ram : 0) }));
  const real = cards.filter((card) => !NOT_A_CARD.test(card.name));
  const best = (real.length > 0 ? real : cards).sort((a, b) => b.bytes - a.bytes)[0];
  return best && { gpu: best.name.slice(0, 80), vramGb: Math.round(best.bytes / GIB) };
}

/** The city and country an IP-location service answered with, if it did. */
export function parseLocation(answer: unknown): { city: string; country: string } | undefined {
  const { success, city, country } = (answer ?? {}) as Record<string, unknown>;
  if (success !== true || typeof city !== "string" || typeof country !== "string") return undefined;
  if (city.trim() === "" || country.trim() === "") return undefined;
  return { city: city.trim().slice(0, 80), country: country.trim().slice(0, 80) };
}

/** What detection needs from the system, so tests can stand in for it. */
export type System = {
  platform: string;
  /** Run a program; resolves to what it printed, rejects when it is missing or fails. */
  run(program: string, args: string[]): Promise<string>;
  cpus(): { model: string }[];
  totalmem(): number;
  osName(): string;
  /** Ask the location service; its JSON answer. */
  locate(): Promise<unknown>;
  games(steamDirs: string[]): SteamGame[];
  usualSteamDirs(): string[];
};

/** Where the agent asks which city its public address is in. Only city and country are kept. */
export const LOCATION_URL = "https://ipwho.is/?fields=success,city,country";

export const realSystem: System = {
  platform: process.platform,
  run: (program, args) =>
    new Promise((resolve, reject) => {
      execFile(program, args, { timeout: 20_000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) =>
        error ? reject(error) : resolve(stdout),
      );
    }),
  cpus,
  totalmem,
  osName: () => `${type()} ${release()}`,
  locate: async () => (await fetch(LOCATION_URL, { signal: AbortSignal.timeout(10_000) })).json(),
  games: installedGames,
  usualSteamDirs: () => usualSteamDirs(),
};

export type DetectOptions = {
  /** Set by the seller instead of looking the location up. */
  city?: string;
  country?: string;
  /** Steam's folder, when it is not where it usually is. */
  steamDir?: string;
};

/**
 * Look at the machine. Whatever cannot be found out is said to be unknown;
 * detection never fails as a whole.
 */
export async function detectMachine(system: System = realSystem, options: DetectOptions = {}): Promise<Machine> {
  let windows: WindowsFacts = {};
  if (system.platform === "win32") {
    try {
      const printed = await system.run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", WINDOWS_QUERY]);
      windows = JSON.parse(printed) as WindowsFacts;
    } catch {
      windows = {};
    }
  }
  let card: { gpu: string; vramGb: number } | undefined;
  try {
    card = parseNvidiaSmi(
      await system.run("nvidia-smi", ["--query-gpu=name,memory.total", "--format=csv,noheader,nounits"]),
    );
  } catch {
    card = undefined;
  }
  card ??= windowsGpu(windows) ?? UNKNOWN_GPU;

  const processors = system.cpus();
  const model = processors[0]?.model.replace(/\s+/g, " ").trim() || "Unknown processor";
  const cpu = `${model}, ${processors.length} threads`.slice(0, 120);

  let place: { city: string; country: string } | undefined;
  if (options.city && options.country) {
    place = { city: options.city, country: options.country };
  } else {
    try {
      place = parseLocation(await system.locate());
    } catch {
      place = undefined;
    }
  }

  const steamDirs = [options.steamDir, windows.steam, ...system.usualSteamDirs()].filter(
    (dir): dir is string => typeof dir === "string" && dir !== "",
  );
  let games: SteamGame[];
  try {
    games = system.games([...new Set(steamDirs)]);
  } catch {
    games = [];
  }

  return {
    ...card,
    cpu,
    ramGb: Math.max(1, Math.round(system.totalmem() / GIB)),
    os: (typeof windows.os === "string" && windows.os.trim() ? windows.os.trim() : system.osName()).slice(0, 80),
    city: place?.city ?? "Unknown",
    country: place?.country ?? "Unknown",
    games,
  };
}
