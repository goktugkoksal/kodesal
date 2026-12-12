import { MySessions } from "@/components/MySessions";
import { store } from "@/server/store";

export const dynamic = "force-dynamic";
export const metadata = { title: "My sessions" };

export default function SessionsPage() {
  const { network, deployment } = store().config;
  return <MySessions network={network} settingsPolicyId={deployment?.settings.policyId} />;
}
