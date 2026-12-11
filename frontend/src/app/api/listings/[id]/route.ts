import { ApiError, respond } from "@/server/errors";
import { getListing } from "@/server/listings";
import { store } from "@/server/store";

export const dynamic = "force-dynamic";

export function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  return respond(async () => {
    const { id } = await params;
    const listing = getListing(store().db, id);
    if (listing === undefined) throw new ApiError(404, `No listing "${id}"`);
    return listing;
  });
}
