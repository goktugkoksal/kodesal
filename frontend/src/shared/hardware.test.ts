import { describe, expect, it } from "vitest";

import { cpuLabel, cpuShort, gpuShort, machineName } from "./hardware";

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

describe("hardware in a card's narrow cell", () => {
  it("names a processor by its family and model", () => {
    expect(cpuShort("Intel(R) Xeon(R) Platinum 8259CL CPU @ 2.50GHz, 4 threads")).toBe("Xeon 8259CL · 4 threads");
    expect(cpuShort("Intel(R) Core(TM) i7-9700K CPU @ 3.60GHz, 8 threads")).toBe("i7-9700K · 8 threads");
    expect(cpuShort("12th Gen Intel(R) Core(TM) i5-12400F, 12 threads")).toBe("i5-12400F · 12 threads");
    expect(cpuShort("AMD Ryzen 7 5800X 8-Core Processor, 16 threads")).toBe("Ryzen 7 5800X · 16 threads");
    expect(cpuShort("Apple M2")).toBe("Apple M2");
  });

  it("names a graphics card without its maker", () => {
    expect(gpuShort("NVIDIA Tesla T4")).toBe("Tesla T4");
    expect(gpuShort("NVIDIA GeForce RTX 4070")).toBe("RTX 4070");
    expect(gpuShort("AMD Radeon RX 7800 XT")).toBe("Radeon RX 7800 XT");
    expect(gpuShort("Intel(R) Arc(TM) A770 Graphics")).toBe("Arc A770 Graphics");
    expect(gpuShort("NVIDIA")).toBe("NVIDIA");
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
