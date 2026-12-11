import "@fontsource-variable/bricolage-grotesque";
import "@fontsource-variable/instrument-sans";
import "@fontsource-variable/martian-mono";
import "./globals.css";

import Link from "next/link";
import type { ReactNode } from "react";

import { WalletProvider } from "@/client/wallet";
import { WalletButton } from "@/components/WalletButton";

export const metadata = {
  title: "Virtual Internet Cafe",
  description: "Rent a gaming PC by the minute, paid through an escrow on Cardano.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  const network = process.env.NEXT_PUBLIC_CARDANO_NETWORK ?? "preprod";
  return (
    <html lang="en">
      <body>
        <WalletProvider network={network}>
          <header className="top">
            <Link className="wordmark" href="/">
              Virtual Internet Cafe
            </Link>
            <span className="network" title="The Cardano network this site uses">
              {network}
            </span>
            <Link className="top-link" href="/sell">
              Become a seller
            </Link>
            <WalletButton network={network} />
          </header>
          <main>{children}</main>
        </WalletProvider>
      </body>
    </html>
  );
}
