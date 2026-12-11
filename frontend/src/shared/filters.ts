import type { ListingFilters } from "@/server/listings";

import { ADA } from "./units";

/**
 * Listing filters from a query string: gpu, location, game, and maxPrice in
 * ADA per hour, the unit the marketplace shows. Blank or malformed values
 * mean "no filter".
 */
export function filtersFrom(query: URLSearchParams): ListingFilters {
  const text = (name: string) => query.get(name)?.trim() || undefined;
  const perHour = Number(text("maxPrice"));
  return {
    gpu: text("gpu"),
    location: text("location"),
    game: text("game"),
    maxPrice: Number.isFinite(perHour) && perHour > 0 ? Math.floor((perHour * ADA) / 60) : undefined,
  };
}

/** Whether the marketplace should leave out machines that cannot be rented right now. */
export function onlineOnly(query: URLSearchParams): boolean {
  const value = query.get("online")?.trim().toLowerCase();
  return value !== undefined && value !== "" && value !== "0" && value !== "false";
}
