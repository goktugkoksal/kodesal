import { describe, expect, it } from "vitest";

import { detectMachine, parseLocation, parseNvidiaSmi, windowsGpu, type System } from "./detect.js";

const GIB = 1024 ** 3;

/** A Windows machine with an NVIDIA card and Steam, unless told otherwise. */
const system = (over: Partial<System> = {}, programs: Record<string, string | Error> = {}): System & { ran: string[] } => {
  const ran: string[] = [];
  const answers: Record<string, string | Error> = {
    "nvidia-smi": "Tesla T4, 15360\n",
    "powershell.exe": JSON.stringify({
      gpus: [
        { name: "Microsoft Basic Display Adapter", ram: 0 },
        { name: "NVIDIA Tesla T4", ram: 4293918720 },
      ],
      wide: [{ name: "NVIDIA Tesla T4", ram: 16106127360 }],
      os: "Microsoft Windows Server 2022 Datacenter",
      steam: "D:\\Steam",
    }),
    ...programs,
  };
  return {
    ran,
    platform: "win32",
    run: async (program) => {
      ran.push(program);
      const answer = answers[program];
      if (answer === undefined || answer instanceof Error) throw answer ?? new Error("ENOENT");
      return answer;
    },
    cpus: () => Array.from({ length: 4 }, () => ({ model: "Intel(R) Xeon(R) Platinum 8259CL CPU @ 2.50GHz " })),
    totalmem: () => 15.6 * GIB,
    osName: () => "Windows_NT 10.0.20348",
    locate: async () => ({ success: true, city: "Stockholm", country: "Sweden" }),
    games: (dirs) => (dirs.includes("D:\\Steam") ? [{ appId: 730, name: "Counter-Strike 2" }] : []),
    usualSteamDirs: () => ["C:\\Program Files (x86)\\Steam"],
    ...over,
  };
};

describe("nvidia-smi's answer", () => {
  it("gives the card's name and its memory in GB", () => {
    expect(parseNvidiaSmi("Tesla T4, 15360\n")).toEqual({ gpu: "NVIDIA Tesla T4", vramGb: 15 });
    expect(parseNvidiaSmi("NVIDIA GeForce RTX 4090, 24564\r\n")).toEqual({ gpu: "NVIDIA GeForce RTX 4090", vramGb: 24 });
  });

  it("takes the first of several cards", () => {
    expect(parseNvidiaSmi("GeForce RTX 3080, 10240\nGeForce GT 710, 2048\n")?.gpu).toBe("NVIDIA GeForce RTX 3080");
  });

  it("is nothing when it lists no card", () => {
    expect(parseNvidiaSmi("")).toBeUndefined();
    expect(parseNvidiaSmi("NVIDIA-SMI has failed because it couldn't communicate with the NVIDIA driver.")).toBeUndefined();
  });
});

describe("Windows' video controllers", () => {
  it("give the real card, with its memory from the driver when Windows' own figure stops at 4 GB", () => {
    expect(
      windowsGpu({
        gpus: [
          { name: "Microsoft Basic Display Adapter", ram: 0 },
          { name: "AMD Radeon RX 7900 XT", ram: 4293918720 },
        ],
        wide: [{ name: "AMD Radeon RX 7900 XT", ram: 20 * GIB }],
      }),
    ).toEqual({ gpu: "AMD Radeon RX 7900 XT", vramGb: 20 });
  });

  it("fall back on Windows' own figure", () => {
    expect(windowsGpu({ gpus: [{ name: "Intel(R) UHD Graphics 630", ram: GIB }] })).toEqual({
      gpu: "Intel(R) UHD Graphics 630",
      vramGb: 1,
    });
  });

  it("give a virtual adapter only when there is nothing else", () => {
    expect(windowsGpu({ gpus: [{ name: "Microsoft Basic Display Adapter", ram: 0 }] })?.gpu).toBe(
      "Microsoft Basic Display Adapter",
    );
    expect(windowsGpu({ gpus: [] })).toBeUndefined();
    expect(windowsGpu({})).toBeUndefined();
  });
});

describe("the location service's answer", () => {
  it("gives city and country, and nothing else of it", () => {
    expect(parseLocation({ success: true, city: "Stockholm", country: "Sweden", ip: "203.0.113.7", latitude: 59.3 })).toEqual({
      city: "Stockholm",
      country: "Sweden",
    });
  });

  it("is nothing when the service failed or left one out", () => {
    expect(parseLocation({ success: false, message: "limit" })).toBeUndefined();
    expect(parseLocation({ success: true, city: "", country: "Sweden" })).toBeUndefined();
    expect(parseLocation(null)).toBeUndefined();
  });
});

describe("looking at the machine", () => {
  it("finds card, processor, memory, system, place and games", async () => {
    expect(await detectMachine(system())).toEqual({
      gpu: "NVIDIA Tesla T4",
      vramGb: 15,
      cpu: "Intel(R) Xeon(R) Platinum 8259CL CPU @ 2.50GHz, 4 threads",
      ramGb: 16,
      os: "Microsoft Windows Server 2022 Datacenter",
      city: "Stockholm",
      country: "Sweden",
      games: [{ appId: 730, name: "Counter-Strike 2" }],
    });
  });

  it("asks Windows for the card when there is no nvidia-smi", async () => {
    const machine = await detectMachine(system({}, { "nvidia-smi": new Error("ENOENT") }));
    expect(machine).toMatchObject({ gpu: "NVIDIA Tesla T4", vramGb: 15 });
  });

  it("does not run PowerShell anywhere but on Windows", async () => {
    const mac = system({ platform: "darwin", osName: () => "Darwin 27.0.0" }, { "nvidia-smi": new Error("ENOENT") });
    expect(await detectMachine(mac)).toMatchObject({ gpu: "Unknown graphics card", vramGb: 0, os: "Darwin 27.0.0" });
    expect(mac.ran).toEqual(["nvidia-smi"]);
  });

  it("says unknown for what it cannot find out, and still describes the rest", async () => {
    const machine = await detectMachine(
      system(
        {
          locate: async () => {
            throw new Error("offline");
          },
          games: () => {
            throw new Error("EACCES");
          },
          cpus: () => [],
        },
        { "nvidia-smi": new Error("ENOENT"), "powershell.exe": "not json" },
      ),
    );
    expect(machine).toEqual({
      gpu: "Unknown graphics card",
      vramGb: 0,
      cpu: "Unknown processor, 0 threads",
      ramGb: 16,
      os: "Windows_NT 10.0.20348",
      city: "Unknown",
      country: "Unknown",
      games: [],
    });
  });

  it("takes the seller's own word for the location, without asking anybody", async () => {
    let asked = false;
    const machine = await detectMachine(
      system({
        locate: async () => {
          asked = true;
          return {};
        },
      }),
      { city: "Izmir", country: "Türkiye" },
    );
    expect(machine).toMatchObject({ city: "Izmir", country: "Türkiye" });
    expect(asked).toBe(false);
  });

  it("looks for Steam where it is told to first", async () => {
    let looked: string[] = [];
    await detectMachine(system({ games: (dirs) => ((looked = dirs), []) }), { steamDir: "E:\\Steam" });
    expect(looked).toEqual(["E:\\Steam", "D:\\Steam", "C:\\Program Files (x86)\\Steam"]);
  });
});
