import { describe, expect, it } from "vitest";

import { filtersFrom } from "./filters";

const from = (query: string) => filtersFrom(new URLSearchParams(query));

describe("filters from a query string", () => {
  it("reads the text filters as they are", () => {
    expect(from("gpu=NVIDIA+Tesla+T4&location=Sweden&game=Rocket+League")).toEqual({
      gpu: "NVIDIA Tesla T4",
      location: "Sweden",
      game: "Rocket League",
      maxPrice: undefined,
    });
  });

  it("turns a price ceiling in ADA per hour into lovelace per minute", () => {
    expect(from("maxPrice=12").maxPrice).toBe(200_000);
    expect(from("maxPrice=0.5").maxPrice).toBe(8_333);
  });

  it("treats blank and malformed values as no filter", () => {
    expect(from("gpu=&location=+&maxPrice=abc")).toEqual({
      gpu: undefined,
      location: undefined,
      game: undefined,
      maxPrice: undefined,
    });
    expect(from("maxPrice=-3").maxPrice).toBeUndefined();
    expect(from("maxPrice=0").maxPrice).toBeUndefined();
  });
});
