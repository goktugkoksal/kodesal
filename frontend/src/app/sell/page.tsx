import Link from "next/link";

export const metadata = { title: "Become a seller: Virtual Internet Cafe" };

const COMMAND =
  "irm https://raw.githubusercontent.com/goktugkoksal/kodesal/main/setup-seller.ps1 -OutFile setup-seller.ps1; " +
  "powershell -ExecutionPolicy Bypass -File .\\setup-seller.ps1 -BackendUrl <this site's address> -PublicPlayUrl https://<this PC's address>";

const INSTALLER = "https://github.com/goktugkoksal/kodesal/releases/latest";

export default function BecomeASeller() {
  return (
    <section className="seller-intro">
      <p className="back">
        <Link href="/">All stations</Link>
      </p>
      <h1>Rent out your gaming PC.</h1>
      <p className="lede">
        Buyers play on it from their browser and pay by the minute. The money sits in an escrow on
        Cardano until the session ends; your share goes straight to your wallet.
      </p>
      <ol className="steps">
        <li>
          <p>
            <strong>Download and run the setup</strong> on the Windows PC, logged in to the account
            players will use. It installs the streaming software and the agent that serves and
            settles sessions.
          </p>
        </li>
        <li>
          <p>
            <strong>Open the link</strong> on its last page. That page already knows the PC&apos;s graphics
            card and installed Steam games; you connect your wallet, set a price and your hours.
          </p>
        </li>
        <li>
          <p>
            <strong>Sign once.</strong> That ties the agent to your wallet: it serves only sessions
            that pay you.
          </p>
        </li>
      </ol>
      <p>
        <a className="button big" href={INSTALLER}>
          Download SellerSetup.exe
        </a>
      </p>
      <p className="fine">
        The file is not signed, so Windows shows &quot;Windows protected your PC&quot; when you
        open it: choose &quot;More info&quot;, then &quot;Run anyway&quot;. The setup can be run
        again at any time and skips what is already done.
      </p>
      <p className="fine">
        The setup is a wizard around one script, setup-seller.ps1 in the project&apos;s repository.
        To run that yourself, in PowerShell as administrator:
      </p>
      <pre className="command">
        <code>{COMMAND}</code>
      </pre>
    </section>
  );
}
