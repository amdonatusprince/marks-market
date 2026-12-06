"use client";

import { useRef, useState } from "react";

import { AccountLink } from "@/marks/components/account-link";
import { AssetMark } from "@/marks/components/asset-mark";
import { money } from "@/marks/lib/format";
import { priceAtoms, type Stock } from "@/marks/lib/stocks";

const PAGE_SIZE = 12;

function usd(price: number) {
  return price.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: price >= 1 ? 2 : 4,
    maximumFractionDigits: price >= 1 ? 2 : 4,
  });
}

function spreadText(spread: number | null) {
  if (spread == null || !Number.isFinite(spread) || spread < 0) return "—";
  return usd(spread);
}

function volumeAtoms(volume: number) {
  if (!(volume > 0) || !Number.isFinite(volume)) return 0n;
  return priceAtoms(volume);
}

/** Tokenized stocks, busiest first. The icon sits beside the name and volume is a bar. */
export function StocksBoard({ stocks }: { stocks: Stock[] }) {
  const board = useRef<HTMLDivElement>(null);
  const [page, setPage] = useState(0);
  const pages = Math.max(1, Math.ceil(stocks.length / PAGE_SIZE));
  const current = Math.min(page, pages - 1);
  const visible = stocks.slice(current * PAGE_SIZE, current * PAGE_SIZE + PAGE_SIZE);
  const busiest = stocks.reduce((best, stock) => Math.max(best, stock.volume), 0);

  function show(next: number) {
    setPage(next);
    board.current?.scrollIntoView({ block: "start" });
  }

  return (
    <div ref={board} className="scroll-mt-24">
      <ul className="grid gap-3 md:hidden">
        {visible.map((stock) => (
          <li key={stock.symbol}>
            <AccountLink
              href={`/stocks/${stock.symbol}`}
              className="panel flex items-center justify-between gap-4 px-4 py-3"
            >
              <span className="flex min-w-0 items-center gap-3">
                <AssetMark asset={{ symbol: stock.symbol, name: stock.name, logo: stock.image }} size={28} />
                <span className="min-w-0">
                  <span className="block truncate font-semibold">{stock.name}</span>
                  <span className="label-mono block">{stock.symbol}</span>
                </span>
              </span>
              <span className="w-28 shrink-0 text-right">
                <span className="block font-mono">{usd(stock.price)}</span>
                <span className="mt-1 block text-xs text-ink-muted">Spread {spreadText(stock.spread)}</span>
                <VolumeBar volume={stock.volume} busiest={busiest} className="mt-2" />
              </span>
            </AccountLink>
          </li>
        ))}
      </ul>
      <div className="panel hidden overflow-x-auto md:block">
        <table className="w-full text-left text-sm">
          <thead className="label-mono border-b border-line">
            <tr>
              <th className="px-4 py-3 font-normal">Stock</th>
              <th className="px-4 py-3 font-normal">Price</th>
              <th className="px-4 py-3 font-normal">Spread</th>
              <th className="px-4 py-3 font-normal">24h</th>
              <th className="px-4 py-3 font-normal">Volume</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((stock) => (
              <tr key={stock.symbol} className="border-b border-line last:border-0">
                <td className="px-4 py-4">
                  <AccountLink
                    href={`/stocks/${stock.symbol}`}
                    className="flex items-center gap-3 font-semibold underline-offset-4 hover:text-gold hover:underline"
                  >
                    <AssetMark asset={{ symbol: stock.symbol, name: stock.name, logo: stock.image }} size={28} />
                    <span>
                      <span className="block">{stock.name}</span>
                      <span className="label-mono font-normal">{stock.symbol}</span>
                    </span>
                  </AccountLink>
                </td>
                <td className="px-4 py-4 font-mono">{usd(stock.price)}</td>
                <td className="px-4 py-4 font-mono">{spreadText(stock.spread)}</td>
                <td className={`px-4 py-4 font-mono ${stock.change < 0 ? "text-error" : "text-gold"}`}>
                  {stock.change > 0 ? "+" : ""}
                  {stock.change.toFixed(2)}%
                </td>
                <td className="px-4 py-4">
                  <span className="mb-2 block font-mono">{money(volumeAtoms(stock.volume))}</span>
                  <VolumeBar volume={stock.volume} busiest={busiest} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {pages > 1 ? (
        <nav className="mt-4 flex items-center justify-between gap-3" aria-label="Stock pages">
          <button type="button" className="btn-line px-4" disabled={current === 0} onClick={() => show(current - 1)}>
            Previous
          </button>
          <p className="text-sm text-ink-muted">
            Page {current + 1} of {pages}
          </p>
          <button
            type="button"
            className="btn-line px-4"
            disabled={current === pages - 1}
            onClick={() => show(current + 1)}
          >
            Next
          </button>
        </nav>
      ) : null}
    </div>
  );
}

function VolumeBar({ volume, busiest, className = "" }: { volume: number; busiest: number; className?: string }) {
  const share = busiest > 0 ? (volume / busiest) * 100 : 0;
  const width = volume > 0 ? Math.max(share, 4) : 0;
  return (
    <span className={`block h-1.5 w-full max-w-36 overflow-hidden rounded-full bg-line ${className}`} aria-hidden="true">
      <span className="block h-full rounded-full bg-gold" style={{ width: `${width}%` }} />
    </span>
  );
}
