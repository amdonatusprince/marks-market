import type { Metadata } from "next";

import { MarketScreen } from "./screen";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ symbol: string }>;
}): Promise<Metadata> {
  const { symbol } = await params;
  return { title: `Marks - ${decodeURIComponent(symbol)}` };
}

export default async function Page({
  params,
}: {
  params: Promise<{ symbol: string }>;
}) {
  const { symbol } = await params;
  return <MarketScreen symbol={decodeURIComponent(symbol)} />;
}
