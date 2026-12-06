"use client";

import { useRef, useState } from "react";

import { AccountLink } from "@/marks/components/account-link";
import { AssetMark } from "@/marks/components/asset-mark";
import { grouped, money, openInterest, price } from "@/marks/lib/format";
import { contractSize } from "@/marks/lib/markets";
import type { Network } from "@/marks/lib/network";
import { view, type Market } from "@/marks/lib/rpc";

/** Each market's funding rate in basis points, or null where the read failed. */
export function fundingRates(network: Network, markets: Market[]) {
  return Promise.all(
    markets.map((market) =>
      view<number>(network, "get_funding_rate_bps", {
        symbol: market.symbol,
      }).catch(() => null),
    ),
  );
}

const PAGE_SIZE = 12;

function spreadOf(market: Market) {
  const bid = market.bid_ticks ?? 0;
  const ask = market.ask_ticks ?? 0;
  if (bid <= 0 || ask < bid) return "—";
  return price(ask - bid, market.tick_size);
}

function tradedOf(market: Market) {
  try {
    return BigInt(market.volume_quote || "0");
  } catch {
    return BigInt(0);
  }
}

/** Every perp as a table from 768px and as cards below it. Busiest markets first. */
export function MarketBoard({ markets }: { markets: Market[] }) {
  const board = useRef<HTMLDivElement>(null);
  const [page, setPage] = useState(0);
  const ranked = [...markets].sort((a, b) => {
    const left = tradedOf(a);
    const right = tradedOf(b);
    if (left === right) return a.symbol.localeCompare(b.symbol);
    return left > right ? -1 : 1;
  });
  const busiest = ranked.reduce((max, market) => {
    const traded = tradedOf(market);
    return traded > max ? traded : max;
  }, BigInt(0));
  const pages = Math.max(1, Math.ceil(ranked.length / PAGE_SIZE));
  const current = Math.min(page, pages - 1);
  const start = current * PAGE_SIZE;
  const visible = ranked.slice(start, start + PAGE_SIZE);

  function show(next: number) {
    setPage(next);
    board.current?.scrollIntoView({ block: "start" });
  }

  return (
    <div ref={board} className="scroll-mt-20">
      <ul className="grid gap-3 md:hidden">
        {visible.map((market) => (
          <li key={market.symbol}>
            <AccountLink
              href={`/markets/${market.symbol}`}
              className="panel flex items-center justify-between gap-4 p-4 hover:border-gold"
            >
              <span className="flex min-w-0 items-center gap-3">
                <AssetMark asset={market} />
                <span className="min-w-0">
                  <span className="block font-semibold">{market.symbol}</span>
                  <span className="label-mono block truncate">
                    {contractSize(market.symbol)}
                  </span>
                </span>
              </span>
              <span className="w-28 shrink-0 text-right">
                <span className="block font-mono">
                  {price(market.mark_ticks, market.tick_size)}
                </span>
                <span className="mt-1 block text-xs text-ink-muted">Spread {spreadOf(market)}</span>
                <VolumeBar
                  traded={tradedOf(market)}
                  busiest={busiest}
                  className="mt-2"
                />
              </span>
            </AccountLink>
          </li>
        ))}
      </ul>
      <div className="panel hidden overflow-x-auto md:block">
        <table className="w-full text-left text-sm">
          <thead className="label-mono border-b border-line">
            <tr>
              <th className="px-4 py-3 font-normal">Market</th>
              <th className="px-4 py-3 font-normal">Price</th>
              <th className="px-4 py-3 font-normal">Spread</th>
              <th className="px-4 py-3 font-normal">Volume</th>
              <th className="px-4 py-3 font-normal">Open interest</th>
              <th className="px-4 py-3 font-normal">Traded</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((market) => (
              <tr
                key={market.symbol}
                className="border-b border-line last:border-0"
              >
                <td className="px-4 py-4">
                  <AccountLink
                    href={`/markets/${market.symbol}`}
                    className="flex items-center gap-3 font-semibold underline-offset-4 hover:text-gold hover:underline"
                  >
                    <AssetMark asset={market} size={32} />
                    <span className="min-w-0">
                      <span className="block">{market.symbol}</span>
                      <span className="mt-1 block text-xs font-normal text-ink-muted">
                        {contractSize(market.symbol)} · {market.category}
                      </span>
                    </span>
                  </AccountLink>
                </td>
                <td className="px-4 py-4 font-mono">
                  {price(market.mark_ticks, market.tick_size)}
                </td>
                <td className="px-4 py-4 font-mono">{spreadOf(market)}</td>
                <td className="px-4 py-4">
                  <VolumeBar traded={tradedOf(market)} busiest={busiest} />
                </td>
                <td className="px-4 py-4">
                  <span className="font-mono">
                    {openInterest(
                      market.open_interest_lots,
                      market.mark_ticks,
                      market.tick_size,
                    )}
                  </span>
                  <span className="mt-1 block text-xs text-ink-muted">
                    {grouped(market.open_interest_lots)}{" "}
                    {market.open_interest_lots === 1 ? "contract" : "contracts"}
                  </span>
                </td>
                <td className="px-4 py-4 font-mono">
                  {money(market.volume_quote)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {pages > 1 ? (
        <nav
          className="mt-4 flex flex-wrap items-center justify-between gap-3"
          aria-label="Market pages"
        >
          <p className="label-mono">
            {start + 1}–{start + visible.length} of {ranked.length}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className="btn-line px-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink"
              disabled={current === 0}
              onClick={() => show(current - 1)}
            >
              Previous
            </button>
            {Array.from({ length: pages }, (_, index) => (
              <button
                key={index}
                type="button"
                aria-current={index === current ? "page" : undefined}
                aria-label={`Page ${index + 1}`}
                className={`inline-flex h-11 min-w-11 items-center justify-center rounded-lg border px-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink ${
                  index === current
                    ? "border-ink font-semibold"
                    : "border-line text-ink-muted"
                }`}
                onClick={() => show(index)}
              >
                {index + 1}
              </button>
            ))}
            <button
              type="button"
              className="btn-line px-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink"
              disabled={current === pages - 1}
              onClick={() => show(current + 1)}
            >
              Next
            </button>
          </div>
        </nav>
      ) : null}
    </div>
  );
}

function VolumeBar({
  traded,
  busiest,
  className = "",
}: {
  traded: bigint;
  busiest: bigint;
  className?: string;
}) {
  const share = busiest > 0n ? Number((traded * 1000n) / busiest) / 10 : 0;
  const width = traded > 0n ? Math.max(share, 4) : 0;
  return (
    <span
      className={`block h-1.5 w-full max-w-36 overflow-hidden rounded-full bg-line ${className}`}
      title={money(traded)}
      aria-hidden="true"
    >
      <span className="block h-full rounded-full bg-gold" style={{ width: `${width}%` }} />
    </span>
  );
}

export function Notice({ title, body }: { title: string; body: string }) {
  return (
    <div className="panel mx-auto max-w-prose space-y-2 p-6 text-center">
      <h1 className="font-display text-2xl font-semibold">{title}</h1>
      <p className="text-sm text-ink-muted">{body}</p>
    </div>
  );
}

export function PageShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="stage-light mx-auto w-full max-w-[1440px] flex-1 px-4 py-8 md:px-6 md:py-10">
      {children}
    </div>
  );
}

export function PageHead({
  label,
  title,
  italic,
  lede,
  center = false,
}: {
  label?: string;
  title: string;
  italic?: string;
  lede?: string;
  center?: boolean;
}) {
  return (
    <header className={`mb-8${center ? " text-center" : ""}`}>
      {label ? <p className="label-mono">{label}</p> : null}
      <h1
        className={`display text-[clamp(2.4rem,6vw,4.5rem)]${label ? " mt-3" : ""}`}
      >
        {title}{" "}
        {italic ? <span className="display-italic">{italic}</span> : null}
      </h1>
      {lede ? (
        <p
          className={`mt-4 max-w-[60ch] text-base text-ink-muted md:text-lg${center ? " mx-auto" : ""}`}
        >
          {lede}
        </p>
      ) : null}
    </header>
  );
}
