import { BalanceStrip, Stat, Spinner } from "@/marks/components/v2-ui";
import { grouped, money, positionPnl, signedMoney } from "@/marks/lib/format";
import { holdingsOf, readDefined, type DefinedPosition, type StockHolding } from "@/marks/lib/ledger";
import { priceAtoms, shareCost, sharesText, type Stock } from "@/marks/lib/stocks";
import { optionPayoff } from "@/marks/lib/option-math";
import { useSession } from "@/marks/lib/session";
import { AssetMark } from "@/marks/components/asset-mark";
import type { Market, Trader } from "@/marks/lib/rpc";
import { useWallet, useOnTraded } from "@/marks/lib/use-v2";
import { viewMarks, type Gift } from "@/marks/lib/v2";
import Link from "@/marks/components/link";
import { useEffect, useRef, useState, useCallback } from "react";

const ZERO = BigInt(0);

function pnlOf(trader: Trader, market: Market, live: Market[]) {
  const current = live.find((item) => item.symbol === market.symbol) ?? market;
  return (
    positionPnl(
      trader.base_lots,
      trader.entry_quote_per_lot,
      current.mark_ticks,
      current.tick_size,
    ) ?? BigInt(trader.unrealized_pnl ?? "0")
  );
}

type Book = {
  perps: { market: Market; trader: Trader }[];
  sent: Gift[];
  received: Gift[];
};

export function PortfolioDesk({ markets }: { markets: Market[] }) {
  const { account, network, openDialog } = useSession();
  const { wallet, loading } = useWallet();
  const [book, setBook] = useState<Book | null>(null);
  const [options, setOptions] = useState<DefinedPosition[] | null>(null);
  const [tick, setTick] = useState(0);
  useOnTraded(useCallback(() => setTick((value) => value + 1), []));
  const marketsRef = useRef(markets);
  marketsRef.current = markets;
  const marketKey = markets.map((market) => market.symbol).join("\n");

  useEffect(() => {
    if (!account) {
      setOptions(null);
      return;
    }
    let cancelled = false;
    void readDefined(account).then((next) => {
      if (!cancelled) setOptions(next.positions);
    });
    return () => {
      cancelled = true;
    };
  }, [account, tick]);

  useEffect(() => {
    if (!account) {
      setBook(null);
      return;
    }
    const markets = marketsRef.current;
    let cancelled = false;
    void Promise.all([
      Promise.all(
        markets.map((market) =>
          viewMarks<Trader>(network, "get_trader", {
            symbol: market.symbol,
            account_id: account,
          })
            .then((trader) => ({ market, trader }))
            .catch(() => null),
        ),
      ),
      viewMarks<Gift[]>(network, "get_gifts_sent", {
        account_id: account,
      }).catch(() => [] as Gift[]),
      viewMarks<Gift[]>(network, "get_gifts_received", {
        account_id: account,
      }).catch(() => [] as Gift[]),
    ]).then(([perps, sent, received]) => {
      if (cancelled) return;
      setBook({
        perps: perps.filter(
          (row): row is NonNullable<typeof row> =>
            row !== null &&
            (row.trader.base_lots !== 0 ||
              BigInt(row.trader.collateral) > ZERO ||
              BigInt(row.trader.debt ?? "0") > ZERO),
        ),
        sent,
        received,
      });
    });
    return () => {
      cancelled = true;
    };
  }, [account, network, tick, marketKey]);

  if (!account) {
    return (
      <div className="panel space-y-3 p-6">
        <p>
          Sign in to see your positions, loans, options and gifts in one place.
        </p>
        <button type="button" className="btn-gold" onClick={openDialog}>
          Sign in
        </button>
      </div>
    );
  }

  const perpEquity = (book?.perps ?? []).reduce((sum, row) => {
    const pnl = pnlOf(row.trader, row.market, markets);
    return sum + BigInt(row.trader.collateral) + pnl - BigInt(row.trader.debt ?? "0");
  }, ZERO);
  const debt = (book?.perps ?? []).reduce(
    (sum, row) => sum + BigInt(row.trader.debt ?? "0"),
    ZERO,
  );
  const total = BigInt(wallet.usdc) + BigInt(wallet.balance) + perpEquity;

  return (
    <div className="space-y-6">
      <BalanceStrip wallet={wallet} loading={loading} />
      <div className="panel grid gap-4 p-5 sm:grid-cols-3">
        <Stat
          label="Everything, in USDC"
          value={money(total)}
          hint="Wallet, Marks balance and perp equity"
        />
        <Stat
          label="Perp equity"
          value={money(perpEquity)}
          hint={`${book?.perps.length ?? 0} markets`}
        />
        <Stat
          label="Owed to the pool"
          value={money(debt)}
          hint="Open perp loans"
        />
      </div>

      <Section
        title="Perp positions"
        empty="No perp positions."
        link={["/markets", "Open the desk"]}
        rows={book?.perps.length ?? null}
      >
        {book?.perps.map(({ market, trader }) => (
          <tr
            key={market.symbol}
            className="border-b border-line last:border-0"
          >
            <td className="px-4 py-3">
              <Link
                className="inline-flex items-center gap-2 font-semibold hover:text-gold"
                href={`/markets/${market.symbol}`}
              >
                <AssetMark asset={market} size={22} />
                {market.symbol}
              </Link>
              {trader.gift_id !== null && trader.gift_id !== undefined ? (
                <span className="ml-2 text-xs text-gold">
                  in gift {trader.gift_id}
                </span>
              ) : null}
            </td>
            <td className="px-4 py-3 font-mono">
              {trader.base_lots > 0
                ? "Long"
                : trader.base_lots < 0
                  ? "Short"
                  : "Flat"}{" "}
              {grouped(Math.abs(trader.base_lots))}
            </td>
            <td className="px-4 py-3 font-mono">
              {money(
                BigInt(trader.collateral) +
                  pnlOf(trader, market, markets) -
                  BigInt(trader.debt ?? "0"),
              )}
            </td>
            <td
              className={`px-4 py-3 font-mono ${
                pnlOf(trader, market, markets) > ZERO
                  ? "text-ok"
                  : pnlOf(trader, market, markets) < ZERO
                    ? "text-error"
                    : ""
              }`}
            >
              {signedMoney(pnlOf(trader, market, markets))}
            </td>
            <td className="px-4 py-3 font-mono">{money(trader.debt ?? "0")}</td>
            <td className="px-4 py-3 font-mono">
              {trader.liquidation_quote_per_lot
                ? money(trader.liquidation_quote_per_lot)
                : "None"}
            </td>
          </tr>
        ))}
      </Section>

      <Section
        title="Defined risk"
        empty="No defined-risk options."
        link={["/markets", "Open the desk"]}
        rows={options?.length ?? null}
        head={["Market", "Option", "Paid or locked", "Open profit", "Expiry", ""]}
      >
        {options?.map((position) => {
          const market = markets.find((item) => item.symbol === position.symbol);
          const mark =
            market && market.mark_ticks > 0
              ? BigInt(market.mark_ticks) * BigInt(market.tick_size)
              : 0n;
          const payoff =
            mark > 0n
              ? optionPayoff(
                  position.kind === "call",
                  mark,
                  BigInt(position.strike),
                  BigInt(position.cap),
                  BigInt(position.micro),
                )
              : null;
          const cash = BigInt(position.cash);
          const profit = payoff === null ? null : position.role === "buyer" ? payoff - cash : -payoff;
          return (
            <tr key={position.offerId} className="border-b border-line last:border-0">
              <td className="px-4 py-3">
                <Link
                  className="inline-flex items-center gap-2 font-semibold hover:text-gold"
                  href={`/markets/${position.symbol}`}
                >
                  {market ? <AssetMark asset={market} size={22} /> : null}
                  {position.symbol}
                </Link>
              </td>
              <td className="px-4 py-3 font-mono">
                {position.role === "buyer" ? "Long" : "Short"} {position.kind}{" "}
                {grouped(Number(position.micro) / 1_000_000)}
              </td>
              <td className="px-4 py-3 font-mono">{money(position.cash)}</td>
              <td
                className={`px-4 py-3 font-mono ${
                  profit === null ? "" : profit > ZERO ? "text-ok" : profit < ZERO ? "text-error" : ""
                }`}
              >
                {profit === null ? "—" : signedMoney(profit)}
              </td>
              <td className="px-4 py-3 font-mono">
                {new Date(position.expiry * 1000).toLocaleDateString("en-US", {
                  month: "short",
                  day: "numeric",
                })}
              </td>
              <td className="px-4 py-3 text-ink-muted">No liquidation</td>
            </tr>
          );
        })}
      </Section>

      {account ? <StockHoldings account={account} tick={tick} /> : null}

      <div className="panel flex flex-wrap items-center justify-between gap-4 p-5">
        <div>
          <p className="label-mono">Gifts</p>
          {book ? (
            <p className="mt-1">
              {book.sent.length} sent · {book.received.length} opened by you
            </p>
          ) : (
            <Spinner />
          )}
        </div>
        <Link className="btn-line text-sm" href="/send">
          Send or manage gifts
        </Link>
      </div>
    </div>
  );
}

function StockHoldings({ account, tick }: { account: string; tick: number }) {
  const [rows, setRows] = useState<(StockHolding & { stock?: Stock })[] | null>(null);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const response = await fetch("/api/stocks");
        if (!response.ok) throw new Error("prices");
        const stocks = (await response.json()) as Stock[];
        const held = await holdingsOf(account, stocks.map((stock) => stock.symbol));
        if (!live) return;
        setRows(
          held.map((holding) => ({
            ...holding,
            stock: stocks.find((stock) => stock.symbol === holding.symbol),
          })),
        );
      } catch {
        if (live) setRows([]);
      }
    })();
    return () => {
      live = false;
    };
  }, [account, tick]);

  return (
    <Section
      title="Stocks"
      empty="No stock holdings."
      link={["/stocks", "Open stocks"]}
      rows={rows?.length ?? null}
      head={["Stock", "Shares", "Value"]}
    >
      {rows?.map((holding) => {
        const price = holding.stock ? priceAtoms(holding.stock.price) : 0n;
        const value = price > 0n ? shareCost(holding.units, price) : 0n;
        return (
          <tr key={holding.symbol} className="border-b border-line last:border-0">
            <td className="px-4 py-3">
              <Link
                className="inline-flex items-center gap-2 font-semibold hover:text-gold"
                href={`/stocks/${holding.symbol}`}
              >
                <AssetMark
                  asset={{
                    symbol: holding.symbol,
                    name: holding.stock?.name,
                    logo: holding.stock?.image,
                  }}
                  size={22}
                />
                {holding.symbol}
              </Link>
            </td>
            <td className="px-4 py-3 font-mono">{sharesText(holding.units)}</td>
            <td className="px-4 py-3 font-mono">{value > 0n ? money(value) : "—"}</td>
          </tr>
        );
      })}
    </Section>
  );
}

function Section({
  title,
  empty,
  link,
  rows,
  head = ["Market", "Position", "Equity", "Open profit", "Debt", "Liquidation"],
  children,
}: {
  title: string;
  empty: string;
  link: [string, string];
  rows: number | null;
  head?: string[];
  children: React.ReactNode;
}) {
  return (
    <section className="panel">
      <header className="flex items-center justify-between gap-4 border-b border-line px-4 py-3">
        <h2 className="font-display text-xl font-semibold">{title}</h2>
        <Link className="text-sm text-gold hover:underline" href={link[0]}>
          {link[1]}
        </Link>
      </header>
      {rows === null ? (
        <Spinner />
      ) : rows === 0 ? (
        <p className="p-4 text-sm text-ink-muted">{empty}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[40rem] text-left text-sm">
            <thead className="label-mono border-b border-line">
              <tr>
                {head.map((cell, index) => (
                  <th key={index} className="px-4 py-2 font-normal">
                    {cell}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>{children}</tbody>
          </table>
        </div>
      )}
    </section>
  );
}
