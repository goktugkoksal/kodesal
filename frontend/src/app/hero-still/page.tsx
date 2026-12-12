import { notFound } from "next/navigation";

import { HeroStill } from "@/components/hero3d/HeroStill";

export const dynamic = "force-dynamic";
export const metadata = { title: "Hero still", robots: { index: false } };

type Query = Record<string, string | string[] | undefined>;

const size = (value: string | string[] | undefined, fallback: number) => {
  const n = Number(Array.isArray(value) ? value[0] : value);
  return Number.isInteger(n) && n >= 100 && n <= 4000 ? n : fallback;
};

/**
 * Development only: the hero's case drawn once for `scripts/render-hero-still.mjs`,
 * which saves it as public/hero-case.webp and hero-case-phone.webp.
 */
export default async function HeroStillPage({ searchParams }: { searchParams: Promise<Query> }) {
  if (process.env.NODE_ENV === "production") notFound();
  const query = await searchParams;
  return <HeroStill width={size(query.w, 736)} height={size(query.h, 692)} />;
}
