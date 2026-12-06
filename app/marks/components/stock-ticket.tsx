"use client";

import { useCallback, useEffect, useId, useState } from "react";

import { AssetMark } from "@/marks/components/asset-mark";
import Link from "@/marks/components/link";
import { PageShell } from "@/marks/components/market-board";
import { useToast } from "@/marks/components/toast";
import { Spinner, Stat, Tabs } from "@/marks/components/v2-ui";
import { money } from "@/marks/lib/format";
import { holdingsOf } from "@/marks/lib/ledger";
import { useSession } from "@/marks/lib/session";
import {
  decimalAtoms,
  priceAtoms,
  shareCost,
  sharesText,
  shareUnits,
  type Stock,
} from "@/marks/lib/stocks";
import { useOnTraded } from "@/marks/lib/use-v2";
import { explorerTx } from "@/marks/lib/v2";

const SELL_SHARES = [25, 50, 75, 100] as const;

export function StockTicket({ symbol }: { symbol: string }) {
  const { account, send } = useSession();
  const toast = useToast();
  const [stock, setStock] = useState<Stock | null>(null);
  const [missing, setMissing] = useState(false);
  const [side, setSide] = useState<"buy" | "sell">("buy");
  const [amount, setAmount] = useState("");
  const [units, setUnits] = useState(0n);
  const [locked, setLocked] = useState(0n);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [tick, setTick] = useState(0);
  const amountId = useId();
  const errorId = useId();
  useOnTraded(useCallback(() => setTick((value) => value + 1), []));

  useEffect(() => {
    let live = true;
    setMissing(false);
    setStock(null);
    fetch("/api/stocks")
      .then(async (response) => {
        if (!response.ok) throw new Error("prices");
        return (await response.json()) as Stock[];
      })
      .then((stocks) => {
        if (!live) return;
        const found = stocks.find((item) => item.symbol === symbol);
        setStock(found ?? null);
        setMissing(!found);
      })
      .catch(() => {
        if (live) setMissing(true);
      });
    return () => {
      live = false;
    };
  }, [symbol, tick]);

  useEffect(() => {
    if (!account) {
      setUnits(0n);
      setLocked(0n);
      return;
    }
    let live = true;
    const pull = () =>
      holdingsOf(account, [symbol]).then((rows) => {
        if (!live) return;
        setUnits(rows[0]?.units ?? 0n);
        setLocked(rows[0]?.locked ?? 0n);
      });
    pull();
    const again = window.setTimeout(pull, 1500);
    return () => {
      live = false;
      window.clearTimeout(again);
    };
  }, [account, symbol, tick]);

  const price = stock ? priceAtoms(stock.price) : 0n;
  const free = units > locked ? units - locked : 0n;
  const typed = decimalAtoms(amount);
  const previewUnits = side === "buy" && typed && price ? shareUnits(typed, price) : 0n;
  const previewCost =
    side === "sell" && typed && price ? shareCost(typed, price) : side === "buy" && previewUnits ? shareCost(previewUnits, price) : 0n;

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError("");
    if (!stock || price <= 0n) {
      setError("The stock price is still loading.");
      return;
    }
    if (!typed) {
      setError(side === "buy" ? "Enter a dollar amount." : "Enter a number of shares.");
      return;
    }
    if (side === "buy" && shareUnits(typed, price) === 0n) {
      setError("That amount buys no shares at this price.");
      return;
    }
    if (side === "sell" && typed > free) {
      setError("That is more than the free holding.");
      return;
    }
    setBusy(true);
    try {
      const tx = await send(side === "buy" ? "buy_shares" : "sell_shares", {
        symbol,
        amount: typed.toString(),
        units: typed.toString(),
        quote: price.toString(),
      });
      const filled =
        side === "buy"
          ? `Bought ${symbol} · ${sharesText(shareUnits(typed, price))} shares`
          : `Sold ${symbol} · ${sharesText(typed)} shares`;
      toast.success(filled, { href: explorerTx(tx), label: "View the transaction" });
      setAmount("");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The order did not land.");
    } finally {
      setBusy(false);
    }
  }

  if (!stock && !missing) return <Spinner />;

  return (
    <PageShell>
      <p className="mb-4">
        <Link className="inline-flex items-center gap-2 text-sm text-gold hover:underline" href="/stocks">
          <span aria-hidden="true">←</span>
          Back to stocks
        </Link>
      </p>
      {stock ? (
        <>
          <header className="mb-8 text-center">
            <div className="flex items-center justify-center gap-3">
              <AssetMark asset={{ symbol: stock.symbol, name: stock.name, logo: stock.image }} size={36} />
              <h1 className="display text-[clamp(2.4rem,6vw,4.5rem)]">
                {stock.symbol} <span className="display-italic">{stock.name}</span>
              </h1>
            </div>
          </header>
          <form className="panel mx-auto max-w-md space-y-4 p-5" onSubmit={submit}>
            <Tabs
              label="Buy or sell"
              value={side}
              options={[
                ["buy", "Buy"],
                ["sell", "Sell"],
              ]}
              onChange={(next) => {
                setSide(next);
                setAmount("");
                setError("");
              }}
            />
            {side === "sell" ? (
              <div className="grid grid-cols-4 gap-2">
                {SELL_SHARES.map((share) => {
                  const slice = share === 100 ? free : (free * BigInt(share)) / 100n;
                  return (
                    <button
                      key={share}
                      type="button"
                      className="btn-line min-h-11 px-2 text-sm"
                      disabled={free === 0n || slice === 0n}
                      aria-pressed={typed === slice && slice > 0n}
                      onClick={() => {
                        setAmount(sharesInput(slice));
                        setError("");
                      }}
                    >
                      {share === 100 ? "All" : `${share}%`}
                    </button>
                  );
                })}
              </div>
            ) : null}
            <label className="block" htmlFor={amountId}>
              <span className="label-mono">{side === "buy" ? "Dollars" : "Shares"}</span>
              <input
                id={amountId}
                className="field mt-1 font-mono"
                inputMode="decimal"
                autoComplete="off"
                placeholder={side === "buy" ? "10.00" : "1"}
                value={amount}
                aria-describedby={errorId}
                onChange={(event) => {
                  setAmount(event.target.value);
                  setError("");
                }}
              />
            </label>
            <dl>
              <Stat label="Price" value={usd(stock.price)} />
              <Stat label="Your holding" value={units > 0n ? `${sharesText(units)} ${symbol}` : "None"} />
              <Stat
                label={side === "buy" ? "Shares" : "You receive"}
                value={
                  side === "buy"
                    ? previewUnits > 0n
                      ? sharesText(previewUnits)
                      : "—"
                    : previewCost > 0n
                      ? money(previewCost)
                      : "—"
                }
              />
              <Stat label={side === "buy" ? "Cost" : "Free to sell"} value={side === "buy" ? (previewCost > 0n ? money(previewCost) : "—") : sharesText(free)} />
            </dl>
            <p id={errorId} className="text-xs text-ink-muted" role="status">
              {error ? <span className="text-error">{error}</span> : "The posted price is the fill. A buy needs a price from the last minute."}
            </p>
            <button type="submit" className="btn-gold w-full" disabled={busy}>
              {busy ? "Posting" : side === "buy" ? "Buy shares" : "Sell shares"}
            </button>
          </form>
        </>
      ) : (
        <p className="text-center text-ink-muted" role="status">
          {symbol} is not on the stock board.
        </p>
      )}
    </PageShell>
  );
}

function sharesInput(units: bigint) {
  const whole = units / 1_000_000n;
  const frac = (units % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole.toString();
}

function usd(price: number) {
  return price.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: price >= 1 ? 2 : 4,
    maximumFractionDigits: price >= 1 ? 2 : 4,
  });
}
