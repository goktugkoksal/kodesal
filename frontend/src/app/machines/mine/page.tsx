import { MyMachines } from "@/components/MyMachines";
import { store } from "@/server/store";

export const dynamic = "force-dynamic";
export const metadata = { title: "My machines" };

/** The seller's own page: their machines, found by the wallet they pay. */
export default function MyMachinesPage() {
  const { config } = store();
  return <MyMachines network={config.network} canFund={config.upstream !== undefined} />;
}
