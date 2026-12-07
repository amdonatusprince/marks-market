"use client";

import { useEffect, useState } from "react";

import { AccountLink } from "@/marks/components/account-link";
import { MarketBoard } from "@/marks/components/market-board";
import type { CertificateProps } from "@/marks/components/marks/Certificate";
import { Hero, type TickerEntry } from "@/marks/components/marks/Hero";
import "@/marks/components/marks/sections.css";
import { price } from "@/marks/lib/format";
import { phoenixStatus } from "@/marks/lib/phoenix-book";
import { mockCall } from "@/marks/lib/mock-chain";
import type { Market } from "@/marks/lib/rpc";
import type { Stock } from "@/marks/lib/stocks";

const STEPS = [
  {
    label: "Trade",
    heading: "Perps, options, and stocks",
    body: "Trade the live mark, pay once for a call or a put, or buy a stock at its posted price.",
    math: (
      <>
        call payout <b>min(max(S − K, 0), C − K)</b>
      </>
    ),
  },
  {
    label: "Borrow",
    heading: "Spend without selling",
    body: "Borrow USDC against an open perp or a stock holding.",
    math: (
      <>
        limit <b>collateral + ½ profit − debt − margin</b>, fee <b>1%</b>
      </>
    ),
  },
  {
    label: "Gift",
    heading: "Send it as a link",
    body: "USDC, a whole position, or shares. Your friend claims the link.",
    math: (
      <>
        fee <b>1%</b>, revoke it any time in the <b>1 to 90 days</b> it stays
        open
      </>
    ),
  },
] as const;

function readHome() {
  return { markets: mockCall<Market[]>("get_markets", {}) };
}

function stockPrice(value: number) {
  return value.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: value >= 1 ? 2 : 4,
    maximumFractionDigits: value >= 1 ? 2 : 4,
  });
}

export default function Home() {
  const [data, setData] = useState(readHome);
  const [stocks, setStocks] = useState<Stock[]>([]);

  useEffect(() => {
    const pull = () => setData(readHome());
    window.addEventListener("marks-prices", pull);
    return () => window.removeEventListener("marks-prices", pull);
  }, []);

  useEffect(() => {
    let live = true;
    fetch("/api/stocks")
      .then(async (response) => (response.ok ? ((await response.json()) as Stock[]) : []))
      .then((rows) => {
        if (live && Array.isArray(rows)) setStocks(rows.slice(0, 8));
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);

  const { markets } = data;
  const ticker: TickerEntry[] = [
    ...stocks.map((stock) => ({
      name: stock.symbol,
      price: stockPrice(stock.price),
      logo: stock.image,
    })),
    ...markets
      .filter((market) => market.mark_ticks > 0)
      .map((market) => ({
        name: market.name || market.symbol.replace("-PERP", ""),
        price: price(market.mark_ticks, market.tick_size),
        logo: market.logo,
        color: market.color,
      })),
  ];
  const btc = markets.find(
    (market) => market.symbol === "BTC-PERP" && market.mark_ticks > 0,
  );
  const gift: CertificateProps = {
    verb: "GIFTED",
    figure: "A LINK",
    holding: "USDC, A POSITION, OR SHARES",
    worth: "CLAIMED FROM THE LINK",
    note: ["FEE", "1 PERCENT"],
  };
  const certificates: CertificateProps[] = [
    {
      verb: "IS LONG",
      figure: "10×",
      holding: "BTC-PERP, SETTLED IN USDC",
      worth: btc ? `MARK ${price(btc.mark_ticks, btc.tick_size)} A CONTRACT` : null,
      note: ["OPENED", "IN ONE CLICK"],
    },
    {
      verb: "BOUGHT",
      figure: "NVDA",
      holding: "ONE SHARE ON THE LEDGER",
      worth: "AT THE POSTED PRICE",
      note: ["HELD", "ON MARKS"],
    },
    {
      verb: "BORROWED",
      figure: "$500",
      holding: "USDC AGAINST AN OPEN POSITION",
      worth: "WITHOUT SELLING IT",
      note: ["FEE", "1 PERCENT"],
    },
    gift,
  ];

  return (
    <>
      <Hero ticker={ticker} certificates={certificates} />

      <section className="sec text-center" id="how" aria-labelledby="how-title">
        <p className="sec-label">How it works</p>
        <h2 className="sec-title" id="how-title">
          One balance, <span className="sec-title-italic">three moves.</span>
        </h2>
        <p className="sec-lede mx-auto">One USDC balance. Every fee is 1 percent.</p>
        <ol className="how-strip">
          {STEPS.map((step, index) => (
            <li className="how-frame" key={step.label}>
              <p className="how-number">{String(index + 1).padStart(2, "0")}</p>
              <p className="sec-label how-label">{step.label}</p>
              <h3 className="how-heading">{step.heading}</h3>
              <p className="how-body">{step.body}</p>
              <p className="how-math">{step.math}</p>
            </li>
          ))}
        </ol>
      </section>

      <section className="sec" aria-labelledby="board-title">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="sec-label">The desk</p>
            <h2 className="sec-title" id="board-title">
              Every book, <span className="sec-title-italic">live.</span>
            </h2>
          </div>
          <span className="flex flex-wrap gap-2">
            <AccountLink className="btn-line" href="/markets">
              Open the desk
            </AccountLink>
            <AccountLink className="btn-line" href="/stocks">
              Stocks
            </AccountLink>
          </span>
        </div>
        <div className="market-board-reveal mt-10">
          {markets.length > 0 ? (
            <MarketBoard markets={markets} />
          ) : (
            <p className="text-ink-muted">
              {phoenixStatus() === "loading"
                ? "Reading the book."
                : "The book could not be read right now."}
            </p>
          )}
        </div>
      </section>
    </>
  );
}
