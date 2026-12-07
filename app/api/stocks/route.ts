import type { Stock } from "@/marks/lib/stocks";

export const dynamic = "force-dynamic";

const REST = "https://pro-api.coingecko.com/api/v3/rwas/markets";
const FRESH_MS = 30_000;

type Row = {
  symbol?: string;
  name?: string;
  image?: string;
  tokenized_market_data?: {
    current_price?: number;
    total_volume?: number;
    price_change_percentage_24h?: number;
  };
};

let cache: { at: number; stocks: Stock[] } | null = null;

function stockOf(row: Row): Stock | null {
  const price = row.tokenized_market_data?.current_price;
  const symbol = String(row.symbol ?? "")
    .trim()
    .toUpperCase();
  const image = String(row.image ?? "");
  if (!symbol || symbol.length > 31 || !(price && price > 0)) return null;
  if (!/^[\x21-\x7e]+$/.test(symbol)) return null;
  return {
    symbol,
    name: String(row.name ?? symbol).trim() || symbol,
    image: image.startsWith("https://") ? image : "",
    price,
    volume: Number(row.tokenized_market_data?.total_volume ?? 0) || 0,
    change: Number(row.tokenized_market_data?.price_change_percentage_24h ?? 0) || 0,
    spread: null,
  };
}

type Ticker = {
  base?: string;
  bid_ask_spread_percentage?: number;
  converted_volume?: { usd?: number };
  is_stale?: boolean;
};

/** Bid-ask width in percent, keyed by the stock symbol such as NVDA. */
async function spreads(key: string) {
  const widths = new Map<string, { percent: number; volume: number }>();
  for (let page = 1; page <= 4; page += 1) {
    const url = new URL("https://pro-api.coingecko.com/api/v3/exchanges/ondo_global_markets/tickers");
    url.searchParams.set("depth", "true");
    url.searchParams.set("page", String(page));
    const response = await fetch(url, {
      headers: { "x-cg-pro-api-key": key, accept: "application/json" },
      cache: "no-store",
    });
    if (!response.ok) break;
    const body = (await response.json()) as { tickers?: Ticker[] };
    const tickers = body.tickers ?? [];
    for (const ticker of tickers) {
      const base = String(ticker.base ?? "").toUpperCase();
      if (!base.endsWith("ON") || ticker.is_stale) continue;
      const percent = Number(ticker.bid_ask_spread_percentage);
      const volume = Number(ticker.converted_volume?.usd ?? 0);
      if (!Number.isFinite(percent) || percent < 0) continue;
      const symbol = base.slice(0, -2);
      const current = widths.get(symbol);
      if (!current || volume > current.volume) widths.set(symbol, { percent, volume });
    }
    if (tickers.length < 100) break;
  }
  return widths;
}

async function catalog(key: string) {
  const stocks = new Map<string, Stock>();
  for (let page = 1; page <= 8; page += 1) {
    const url = new URL(REST);
    url.searchParams.set("asset_type", "stock");
    url.searchParams.set("per_page", "250");
    url.searchParams.set("page", String(page));
    const response = await fetch(url, {
      headers: { "x-cg-pro-api-key": key, accept: "application/json" },
      cache: "no-store",
    });
    if (!response.ok) throw new Error("catalog");
    const rows = (await response.json()) as Row[];
    if (!Array.isArray(rows) || rows.length === 0) break;
    for (const row of rows) {
      const stock = stockOf(row);
      if (!stock) continue;
      const current = stocks.get(stock.symbol);
      if (!current || stock.volume > current.volume) stocks.set(stock.symbol, stock);
    }
    if (rows.length < 250) break;
  }
  const widths = await spreads(key).catch(() => new Map<string, { percent: number; volume: number }>());
  for (const stock of stocks.values()) {
    const width = widths.get(stock.symbol);
    stock.spread = width ? (stock.price * width.percent) / 100 : null;
  }
  return [...stocks.values()].sort((left, right) => right.volume - left.volume || left.symbol.localeCompare(right.symbol));
}

export async function GET() {
  const key = process.env.COINGECKO_API_KEY;
  if (!key) {
    return Response.json({ error: "Stock prices are not configured." }, { status: 500 });
  }
  if (cache && Date.now() - cache.at < FRESH_MS) {
    return Response.json(cache.stocks);
  }
  try {
    const stocks = await catalog(key);
    cache = { at: Date.now(), stocks };
    return Response.json(stocks);
  } catch {
    if (cache) return Response.json(cache.stocks);
    return Response.json({ error: "Stock prices could not be read." }, { status: 502 });
  }
}
