import Link from "next/link";

export default function NotFound() {
  return (
    <section className="intro">
      <h1>Nothing at this address.</h1>
      <p>
        <Link href="/">See the stations you can rent</Link>
      </p>
    </section>
  );
}
