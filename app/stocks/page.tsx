"use client";

import { useEffect, useMemo, useState } from "react";

import { Notice, PageHead, PageShell } from "@/marks/components/market-board";
import { StocksBoard } from "@/marks/components/stocks-board";
import { Spinner } from "@/marks/components/v2-ui";
import type { Stock } from "@/marks/lib/stocks";

export default function StocksPage() {
  const [stocks, setStocks] = useState<Stock[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const shown = useMemo(
    () =>
      (stocks ?? []).filter((stock) => {
        if (!needle) return true;
        return stock.symbol.toLowerCase().includes(needle) || stock.name.toLowerCase().includes(needle);
      }),
    [needle, stocks],
  );

  useEffect(() => {
    let live = true;
    fetch("/api/stocks")
      .then(async (response) => {
        if (!response.ok) throw new Error("prices");
        return (await response.json()) as Stock[];
      })
      .then((rows) => {
        if (live) setStocks(rows);
      })
      .catch(() => {
        if (live) setFailed(true);
      });
    return () => {
      live = false;
    };
  }, []);

  if (!stocks && !failed) return <Spinner />;

  return (
    <PageShell>
      <PageHead
        center
        title="Stocks."
        italic="One posted price."
        lede="Buy or sell at the posted dollar price. The holding stays on the Marks ledger."
      />
      {stocks && stocks.length > 0 ? (
        <>
          <div className="mx-auto mb-4 w-full">
            <input
              id="stock-search"
              type="search"
              value={query}
              placeholder="NVDA, Apple, Tesla"
              aria-label="Search stocks"
              autoComplete="off"
              spellCheck={false}
              className="field"
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
          {shown.length > 0 ? (
            <StocksBoard key={needle} stocks={shown} />
          ) : (
            <p className="panel mx-auto px-4 py-6 text-center text-sm text-ink-muted" role="status">
              No stock matches {query.trim()}.
            </p>
          )}
        </>
      ) : (
        <Notice
          title="The board could not load"
          body="The stock prices could not be read."
        />
      )}
    </PageShell>
  );
}
