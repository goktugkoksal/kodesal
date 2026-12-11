import { describe, expect, it } from "vitest";

import { cpuLabel, machineName } from "./hardware";

describe("a processor's name as shown", () => {
  it("loses the trademark signs, the word CPU and the clock speed", () => {
    expect(cpuLabel("Intel(R) Xeon(R) Platinum 8259CL CPU @ 2.50GHz, 4 threads")).toBe(
      "Intel Xeon Platinum 8259CL · 4 threads",
    );
    expect(cpuLabel("Intel(R) Core(TM) i7-9700K CPU @ 3.60GHz, 8 threads")).toBe("Intel Core i7-9700K · 8 threads");
    expect(cpuLabel("12th Gen Intel(R) Core(TM) i5-12400F, 12 threads")).toBe("12th Gen Intel Core i5-12400F · 12 threads");
  });

  it("loses AMD's core count, which the thread count already tells", () => {
    expect(cpuLabel("AMD Ryzen 7 5800X 8-Core Processor, 16 threads")).toBe("AMD Ryzen 7 5800X · 16 threads");
    expect(cpuLabel("AMD Ryzen 5 5600X 6-Core Processor            , 12 threads")).toBe("AMD Ryzen 5 5600X · 12 threads");
  });

  it("says one thread in the singular", () => {
    expect(cpuLabel("Intel(R) Atom(TM) CPU @ 1.60GHz, 1 threads")).toBe("Intel Atom · 1 thread");
  });

  it("leaves alone what it does not recognise", () => {
    expect(cpuLabel("Apple M2")).toBe("Apple M2");
    expect(cpuLabel("Unknown processor, 0 threads")).toBe("Unknown processor");
    expect(cpuLabel("")).toBe("");
  });
});

describe("what a machine is called", () => {
  it("is the seller's name for it", () => {
    expect(machineName("  Corner desk ", "NVIDIA Tesla T4")).toBe("Corner desk");
  });

  it("is the graphics card's name while the seller gave none", () => {
    expect(machineName("", "NVIDIA Tesla T4")).toBe("NVIDIA Tesla T4");
    expect(machineName("   ", "NVIDIA GeForce RTX 4070")).toBe("NVIDIA GeForce RTX 4070");
  });
});
