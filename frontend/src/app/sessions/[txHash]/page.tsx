import { notFound } from "next/navigation";

import { SessionMeter } from "@/components/SessionMeter";
import { getListing } from "@/server/listings";
import { getSession } from "@/server/sessions";
import { store } from "@/server/store";
import { minuteMs } from "@/shared/units";

export const dynamic = "force-dynamic";

type Props = {
  params: Promise<{ txHash: string }>;
  searchParams: Promise<{ listing?: string }>;
};

export default async function SessionPage({ params, searchParams }: Props) {
  const { txHash } = await params;
  if (!/^[0-9a-f]{64}$/.test(txHash)) notFound();
  const { db, config } = store();
  const session = getSession(db, txHash);
  // Before the session is registered, the listing is only known from the link
  // the rent panel made.
  const listing = getListing(db, session?.listingId ?? (await searchParams).listing ?? "");

  return (
    <SessionMeter
      lockTxHash={txHash}
      listing={listing && { id: listing.id, title: listing.title }}
      network={config.network}
      minuteMs={minuteMs()}
      initial={session && { session, now: Date.now() }}
    />
  );
}
