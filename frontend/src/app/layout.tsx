import "@fontsource/rajdhani/600.css";
import "@fontsource/rajdhani/700.css";
import "@fontsource-variable/inter";
import "@fontsource-variable/jetbrains-mono";
import "./globals.css";

import Link from "next/link";
import type { ReactNode } from "react";

import { WalletProvider } from "@/client/wallet";
import { Nav, SiteTags } from "@/components/Nav";
import { Logo } from "@/components/ui";
import { WalletButton } from "@/components/WalletButton";

export const metadata = {
  title: { default: "PlayMeter", template: "%s · PlayMeter" },
  description:
    "Rent a gaming PC by the minute and play in your browser. Lock ADA, play, end anytime: you pay only for the minutes you use.",
  applicationName: "PlayMeter",
};

export const viewport = { themeColor: "#07080B" };

export default function RootLayout({ children }: { children: ReactNode }) {
  const network = process.env.NEXT_PUBLIC_CARDANO_NETWORK ?? "preprod";
  return (
    <html lang="en">
      <body>
        <WalletProvider network={network}>
          <header className="top">
            <div className="top-in">
              <Link className="brand" href="/" aria-label="PlayMeter, home">
                <Logo />
                <span className="wordmark">PLAYMETER</span>
              </Link>
              <SiteTags network={network} />
              <Nav />
              <WalletButton network={network} />
            </div>
          </header>
          <main>{children}</main>
        </WalletProvider>
      </body>
    </html>
  );
}
