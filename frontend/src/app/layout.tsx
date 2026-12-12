import "@fontsource/rajdhani/600.css";
import "@fontsource/rajdhani/700.css";
import "@fontsource-variable/inter";
import "@fontsource-variable/jetbrains-mono";
import "./globals.css";

import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";

import { WalletProvider } from "@/client/wallet";
import { DotGrid } from "@/components/DotGrid";
import { Footer } from "@/components/Footer";
import { Nav, SiteTags } from "@/components/Nav";
import { RunningSession } from "@/components/RunningSession";
import { Logo } from "@/components/ui";
import { WalletButton } from "@/components/WalletButton";

const TITLE = "PlayMeter · Play by the minute";
const DESCRIPTION =
  "Rent a gaming PC by the minute and play in your browser. Lock ADA, play, end anytime: you pay only for the minutes you use.";

// The share image is app/opengraph-image.png (and twitter-image.png), which
// Next links by itself. Link previews need its full address: SITE_URL is where
// this site is reached from outside.
export const metadata: Metadata = {
  metadataBase: process.env.SITE_URL ? new URL(process.env.SITE_URL) : undefined,
  title: { default: TITLE, template: "%s · PlayMeter" },
  description: DESCRIPTION,
  applicationName: "PlayMeter",
  openGraph: { type: "website", siteName: "PlayMeter", title: TITLE, description: DESCRIPTION },
  twitter: { card: "summary_large_image", title: TITLE, description: DESCRIPTION },
};

// The footer reads live figures from the database on every page.
export const dynamic = "force-dynamic";

export const viewport = { themeColor: "#07080B" };

export default function RootLayout({ children }: { children: ReactNode }) {
  const network = process.env.NEXT_PUBLIC_CARDANO_NETWORK ?? "preprod";
  return (
    <html lang="en">
      <body>
        <DotGrid />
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
          <RunningSession />
          <main>{children}</main>
          <Footer />
        </WalletProvider>
      </body>
    </html>
  );
}
