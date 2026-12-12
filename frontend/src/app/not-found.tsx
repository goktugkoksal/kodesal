import Link from "next/link";

import { StateCard } from "@/components/ui";

export default function NotFound() {
  return (
    <StateCard label="Not found" title="Nothing at this address" tone="empty" center>
      <p>The machine or session you were looking for is not here.</p>
      <div className="actions">
        <Link className="btn primary" href="/marketplace">
          See all machines
        </Link>
      </div>
    </StateCard>
  );
}
