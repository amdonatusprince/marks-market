"use client";

import { useEffect, useMemo, useState } from "react";

import {
  MarketBoard,
  Notice,
  PageHead,
  PageShell,
} from "@/marks/components/market-board";
import { mockCall } from "@/marks/lib/mock-chain";
import { phoenixStatus } from "@/marks/lib/phoenix-book";
import type { Market } from "@/marks/lib/rpc";

function read() {
  return { markets: mockCall<Market[]>("get_markets", {}) };
}

const CLASS_NAMES: Record<string, string[]> = {
  equities: ["equity", "stock", "stocks"],
  commodities: ["commodity", "gold", "oil"],
  crypto: ["crypto"],
};

function matches(market: Market, query: string) {
  const symbol = market.symbol.toLowerCase();
  const category = market.category.toLowerCase();
  const names = [
    symbol,
    symbol.replace(/-perp$/, ""),
    market.asset_id.toLowerCase(),
    category,
    ...(CLASS_NAMES[category] ?? []),
  ];
  return names.some((name) => name.includes(query));
}

export default function Board() {
  const [data, setData] = useState(read);
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const shown = useMemo(
    () => data.markets.filter((market) => !needle || matches(market, needle)),
    [data, needle],
  );

  useEffect(() => {
    const pull = () => setData(read());
    window.addEventListener("marks-prices", pull);
    return () => window.removeEventListener("marks-prices", pull);
  }, []);

  return (
    <PageShell>
      <PageHead
        center
        title="The book."
        italic="One balance."
        lede="The balance, the position, the loan and the gift stay on this desk."
      />
      {data.markets.length > 0 ? (
        <>
          <div className="mx-auto mb-4 w-full">
            <input
              id="market-search"
              type="search"
              value={query}
              placeholder="SOL, NVDA, equity"
              aria-label="Search markets"
              autoComplete="off"
              spellCheck={false}
              className="field"
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
          {shown.length > 0 ? (
            <MarketBoard key={needle} markets={shown} />
          ) : (
            <p className="panel mx-auto px-4 py-6 text-center text-sm text-ink-muted" role="status">
              No market matches {query.trim()}.
            </p>
          )}
        </>
      ) : (
        <Notice
          title={phoenixStatus() === "loading" ? "Reading the book" : "The board could not load"}
          body={
            phoenixStatus() === "loading"
              ? "Marks is loading the markets."
              : "The markets could not be read."
          }
        />
      )}
    </PageShell>
  );
}
