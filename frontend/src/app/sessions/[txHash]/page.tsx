import { notFound } from "next/navigation";

import { SessionMeter } from "@/components/SessionMeter";
import { getListing } from "@/server/listings";
import { sessionAnswer } from "@/server/relay";
import { store } from "@/server/store";
import { minuteMs } from "@/shared/units";

export const dynamic = "force-dynamic";
export const metadata = { title: "Your session" };

type Props = {
  params: Promise<{ txHash: string }>;
  searchParams: Promise<{ listing?: string }>;
};

export default async function SessionPage({ params, searchParams }: Props) {
  const { txHash } = await params;
  if (!/^[0-9a-f]{64}$/.test(txHash)) notFound();
  const { db, config } = store();
  const answer = sessionAnswer(db, txHash, Date.now());
  // Before the session is registered, the listing is only known from the link
  // the rent panel made.
  const listing = getListing(db, answer?.session.listingId ?? (await searchParams).listing ?? "");

  return (
    <SessionMeter
      lockTxHash={txHash}
      listing={listing && { id: listing.id, title: listing.title, city: listing.city, steamOnly: listing.steamOnly }}
      network={config.network}
      feeBps={config.deployment?.feeBps}
      settingsPolicyId={config.deployment?.settings.policyId}
      minuteMs={minuteMs()}
      initial={answer}
    />
  );
}
