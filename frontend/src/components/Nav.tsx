"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

import { useWallet } from "@/client/wallet";

const LINKS = [
  { href: "/marketplace", label: "Marketplace", under: ["/marketplace"] },
  // Only with a wallet connected; without one, a session running in this
  // browser is reached through the line under the header (RunningSession).
  { href: "/sessions", label: "My sessions", under: ["/sessions"], wallet: true },
  { href: "/sell", label: "Become a seller", under: ["/sell"] },
];

/** The network the site runs on, and a mark on the seller's pages. */
export function SiteTags({ network }: { network: string }) {
  const path = usePathname();
  // The seller's own pages; a seller's public record (/sellers/…) is not one.
  const selling = path === "/sell" || path.startsWith("/sell/") || path.startsWith("/machines");
  return (
    <>
      <span className="tag" title="The Cardano network this site uses">
        {network}
      </span>
      {selling && <span className="tag seller">Seller</span>}
    </>
  );
}

export function Nav() {
  const path = usePathname();
  const { address } = useWallet();
  const links = LINKS.filter((link) => !("wallet" in link) || address !== undefined);
  return (
    <nav className="nav" aria-label="Main">
      {links.map(({ href, label, under }) => {
        const here = path === href || under.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
        return (
          <Link key={href} href={href} aria-current={here ? "page" : undefined}>
            {label}
          </Link>
        );
      })}
    </nav>
  );
}
