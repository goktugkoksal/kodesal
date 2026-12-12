import Link from "next/link";

import { OnChain } from "@/components/ui";

export const metadata = { title: "Become a seller" };

const COMMAND =
  "irm https://raw.githubusercontent.com/goktugkoksal/kodesal/main/setup-seller.ps1 -OutFile setup-seller.ps1; " +
  "powershell -ExecutionPolicy Bypass -File .\\setup-seller.ps1";

/** The installer itself, from the latest release: the browser downloads it, no GitHub page in between. */
const INSTALLER = "https://github.com/goktugkoksal/kodesal/releases/latest/download/SellerSetup.exe";

export default function BecomeASeller() {
  return (
    <section style={{ maxWidth: 920 }}>
      <Link className="back" href="/marketplace">
        ← All machines
      </Link>
      <p className="eyebrow pink">Your GPU, earning</p>
      <h1>Rent out your gaming PC.</h1>
      <p className="lede">
        Buyers play on it from their browser and pay by the minute. Their ADA waits in a smart
        contract on Cardano until the session ends; your share goes straight to your wallet.
      </p>
      <ol className="install">
        <li>
          <strong>Run the setup</strong>
          On the Windows PC, signed in to the account players will use. It installs the streaming
          software and the agent that serves and settles sessions.
        </li>
        <li>
          <strong>Open its link</strong>
          The last page of the setup links to your seller page. It already knows the PC&apos;s
          graphics card and Steam games; you connect your wallet and set a price and hours.
        </li>
        <li>
          <strong>Sign once</strong>
          That ties the agent to your wallet: it serves only sessions that pay you.
        </li>
      </ol>
      <span className="glow">
        <a className="btn primary big" href={INSTALLER} download>
          Download SellerSetup.exe
        </a>
      </span>
      <p className="note" style={{ marginTop: 16, maxWidth: "68ch" }}>
        The file is not signed, so Windows shows &quot;Windows protected your PC&quot; when you
        open it: choose &quot;More info&quot;, then &quot;Run anyway&quot;. The setup can be run
        again at any time and skips what is already done.
      </p>
      <div style={{ marginTop: 12 }}>
        <OnChain title="Other ways to install">
          <p className="note" style={{ maxWidth: "68ch" }}>
            The setup is a wizard around one script, setup-seller.ps1 in the project&apos;s
            repository. To run that yourself, in PowerShell as administrator (it asks for any
            password it needs, hidden):
          </p>
          <pre className="command">
            <code>{COMMAND}</code>
          </pre>
        </OnChain>
      </div>
    </section>
  );
}
