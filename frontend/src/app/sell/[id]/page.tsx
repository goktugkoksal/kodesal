import { notFound } from "next/navigation";

import { SellerSetup } from "@/components/SellerSetup";
import { getListing } from "@/server/listings";
import { store } from "@/server/store";

export const dynamic = "force-dynamic";

/** The seller's page of one machine: what its agent detected, its price and hours, its agent's funds. */
export default async function SellPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { db, config } = store();
  const listing = getListing(db, decodeURIComponent(id));
  if (listing === undefined) notFound();
  return <SellerSetup initial={listing} network={config.network} canFund={config.upstream !== undefined} />;
}
