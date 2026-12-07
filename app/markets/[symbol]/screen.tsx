"use client";

import { useCallback, useEffect, useState } from "react";

import Link from "@/marks/components/link";
import { TradeDesk } from "@/marks/components/trade-desk";
import { Spinner } from "@/marks/components/v2-ui";
import { mockCall } from "@/marks/lib/mock-chain";
import { phoenixBook, phoenixStatus } from "@/marks/lib/phoenix-book";
import { watchPhoenix } from "@/marks/lib/phoenix-feed";
import type { Book, Market } from "@/marks/lib/rpc";

/** The desk opens once the book and the first candles are in, or after this long. */
const RELEASE_MS = 8_000;

function read(symbol: string) {
  try {
    return {
      ok: true as const,
      market: mockCall<Market>("get_market", { symbol }),
      book: mockCall<Book>("get_l2", { symbol, depth: 12 }),
      rate: mockCall<number>("get_funding_rate_bps", { symbol }),
    };
  } catch (error) {
    return {
      ok: false as const,
      symbol,
      message: error instanceof Error ? error.message : "The market could not be read",
    };
  }
}

export function MarketScreen({ symbol }: { symbol: string }) {
  const [data, setData] = useState(() => read(symbol));
  const [chartReady, setChartReady] = useState(false);
  const [release, setRelease] = useState(false);
  const onChartReady = useCallback(() => setChartReady(true), []);

  useEffect(() => {
    setChartReady(false);
    setRelease(false);
    watchPhoenix(symbol);
    const pull = () => setData(read(symbol));
    window.addEventListener("marks-prices", pull);
    const timer = window.setTimeout(() => setRelease(true), RELEASE_MS);
    return () => {
      window.removeEventListener("marks-prices", pull);
      window.clearTimeout(timer);
    };
  }, [symbol]);

  if (!data.ok) {
    if (phoenixStatus() !== "error") return <Spinner />;
    return (
      <div className="mx-auto w-full max-w-[1440px] space-y-2 px-3 py-6 md:px-4">
        <Link
          href="/markets"
          className="text-sm text-muted-foreground underline-offset-4 hover:underline"
        >
          Markets
        </Link>
        <h1 className="text-xl font-semibold">{data.symbol}</h1>
        <p className="text-sm text-muted-foreground">{data.message}</p>
      </div>
    );
  }

  const open = (chartReady && phoenixBook(data.market.symbol) !== undefined) || release;

  return (
    <>
      {open ? null : (
        <>
          <div className="fixed inset-0 z-30 bg-bg" />
          <Spinner />
        </>
      )}
      <div
        className="mx-auto w-full max-w-[1440px] px-3 py-3 md:px-4"
        inert={!open}
        aria-hidden={!open}
      >
        <TradeDesk
          key={data.market.symbol}
          market={data.market}
          book={data.book}
          fundingBps={data.rate}
          onChartReady={onChartReady}
        />
      </div>
    </>
  );
}
