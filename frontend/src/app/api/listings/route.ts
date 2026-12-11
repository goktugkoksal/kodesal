import { respond } from "@/server/errors";
import { filterOptions, listListings } from "@/server/listings";
import { filtersFrom } from "@/shared/filters";
import { store } from "@/server/store";

export const dynamic = "force-dynamic";

/** GET /api/listings?gpu=&location=&maxPrice=&game= */
export function GET(request: Request) {
  return respond(() => {
    const { db } = store();
    const filters = filtersFrom(new URL(request.url).searchParams);
    return { listings: listListings(db, filters), options: filterOptions(db) };
  });
}
