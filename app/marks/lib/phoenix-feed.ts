import { applyLiveSharePrices } from "@/marks/lib/mock-chain";
import { setPhoenixError, setPhoenixSnapshot, type PhoenixSnapshot } from "@/marks/lib/phoenix-book";
import type { Book, Market } from "@/marks/lib/rpc";

const REST = "https://perp-api.phoenix.trade";
const SOCKET = "wss://perp-api.phoenix.trade/v1/ws";
const TICK = "10000";
const PER_SOCKET = 20;

type Listed = {
  symbol: string;
  marketStatus?: string;
  metadata?: {
    assetClass?: string;
    name?: string;
    logoUri?: string;
    displayColor?: string;
  };
  leverageTiers?: { maxLeverage?: number }[];
};

function logoOf(value: string | undefined) {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.hostname !== "phoenixcdn.trade") return undefined;
    return url.toString();
  } catch {
    return undefined;
  }
}

function colorOf(value: string | undefined) {
  return value && /^#[0-9a-fA-F]{6}$/.test(value) ? value : undefined;
}

const listed = new Map<string, Market>();
const books = new Map<string, Book>();
const rates = new Map<string, number>();
const watched = new Set(["SOL", "BTC", "ETH", "NVDA", "AAPL"]);
const sockets = new Map<string, WebSocket>();
let started = false;
let connected = false;
let dirty = false;

function deskSymbol(symbol: string) {
  return symbol.endsWith("-PERP") ? symbol : `${symbol}-PERP`;
}

function venueSymbol(symbol: string) {
  return symbol.replace(/-PERP$/, "").toUpperCase();
}

function ticksOf(price: number) {
  if (!Number.isFinite(price) || price <= 0) return 0;
  return Math.round(price * 100);
}

function marginOf(item: Listed) {
  const leverage = Math.max(1, ...(item.leverageTiers ?? []).map((tier) => tier.maxLeverage || 0));
  const initial = Math.max(1, Math.round(10_000 / leverage));
  return { initial, maintenance: Math.max(1, Math.round(initial / 2)) };
}

function shell(item: Listed): Market {
  const { initial, maintenance } = marginOf(item);
  const className = item.metadata?.assetClass || "crypto";
  return {
    symbol: deskSymbol(item.symbol),
    name: item.metadata?.name?.trim() || undefined,
    logo: logoOf(item.metadata?.logoUri),
    color: colorOf(item.metadata?.displayColor),
    category: className === "equity" ? "equity" : className,
    tick_size: TICK,
    initial_margin_bps: initial,
    maintenance_margin_bps: maintenance,
    max_funding_bps: 100,
    mark_ticks: 0,
    index_ticks: 0,
    insurance: "0",
    open_interest_lots: 0,
    volume_quote: "0",
    funding_index: "0",
    funding_interval_ns: "3600000000000",
    bad_debt: "0",
    asset_id: item.symbol.toLowerCase(),
    mark_updated_ns: "0",
  };
}

function levels(rows: unknown) {
  if (!Array.isArray(rows)) return [];
  return rows.slice(0, 12).map((row) => {
    const price = Number(Array.isArray(row) ? row[0] : 0);
    const size = Number(Array.isArray(row) ? row[1] : 0);
    return { ticks: ticksOf(price), lots: Math.max(1, Math.round(size)) };
  });
}

function publish() {
  const markets = [...listed.values()].filter((market) => market.mark_ticks > 0);
  if (markets.length === 0) return;
  const snapshot: PhoenixSnapshot = {
    markets,
    books: Object.fromEntries(books),
    rates: Object.fromEntries([...rates].map(([symbol, rate]) => [deskSymbol(symbol), rate])),
    traders: {},
    sizes: Object.fromEntries(markets.map((market) => [market.symbol, `1 ${venueSymbol(market.symbol)}`])),
  };
  setPhoenixSnapshot(snapshot);
  applyLiveSharePrices();
  if (typeof window !== "undefined") window.dispatchEvent(new Event("marks-prices"));
}

function onFrame(raw: string) {
  let message: Record<string, unknown>;
  try {
    message = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return;
  }
  const venue = String(message.symbol ?? "");
  if (!venue || !listed.has(venue)) return;
  if (message.channel === "market" && typeof message.markPx === "number") {
    const current = listed.get(venue);
    if (!current) return;
    const mark = ticksOf(message.markPx);
    const index = ticksOf(typeof message.oraclePx === "number" ? message.oraclePx : message.markPx);
    listed.set(venue, {
      ...current,
      mark_ticks: mark,
      index_ticks: index || mark,
      open_interest_lots: Math.round(Number(message.openInterest) || 0),
      volume_quote: String(Math.round((Number(message.dayNtlVlm) || 0) * 1_000_000)),
      mark_updated_ns: String(Date.now() * 1_000_000),
    });
    rates.set(venue, Math.round((Number(message.funding) || 0) * 10_000));
    dirty = true;
    return;
  }
  if (message.channel === "orderbook" && message.orderbook && typeof message.orderbook === "object") {
    const book = message.orderbook as { bids?: unknown; asks?: unknown };
    const current = listed.get(venue);
    const bid = topPrice(book.bids);
    const ask = topPrice(book.asks);
    if (current && bid > 0 && ask >= bid) {
      listed.set(venue, { ...current, bid_ticks: ticksOf(bid), ask_ticks: ticksOf(ask) });
    }
    if (watched.has(venue)) {
      books.set(deskSymbol(venue), { bids: levels(book.bids), asks: levels(book.asks) });
    }
    dirty = true;
  }
}

function topPrice(rows: unknown) {
  if (!Array.isArray(rows) || !Array.isArray(rows[0])) return 0;
  const price = Number(rows[0][0]);
  return Number.isFinite(price) && price > 0 ? price : 0;
}

function send(socket: WebSocket, channel: string, symbol: string) {
  if (socket.readyState !== WebSocket.OPEN) return;
  socket.send(JSON.stringify({ type: "subscribe", subscription: { channel, symbol } }));
}

function openGroup(symbols: string[]) {
  let socket: WebSocket | null = null;
  let stopped = false;
  let retries = 0;
  const connect = () => {
    if (stopped) return;
    socket = new WebSocket(SOCKET);
    socket.onopen = () => {
      retries = 0;
      if (!socket) return;
      for (const symbol of symbols) {
        sockets.set(symbol, socket);
        send(socket, "market", symbol);
        send(socket, "orderbook", symbol);
      }
    };
    socket.onmessage = (event) => onFrame(String(event.data));
    socket.onclose = () => {
      if (stopped) return;
      retries += 1;
      window.setTimeout(connect, Math.min(15_000, 1000 * 2 ** Math.min(4, retries)));
    };
  };
  connect();
}

/** Ask Phoenix for this market's book. The desk calls this when a market is opened. */
export function watchPhoenix(symbol: string) {
  const venue = venueSymbol(symbol);
  if (!venue) return;
  const known = watched.has(venue);
  watched.add(venue);
  if (known) return;
  const socket = sockets.get(venue);
  if (socket) send(socket, "orderbook", venue);
}

function applyListing(row: Listed) {
  const fresh = shell(row);
  const current = listed.get(row.symbol);
  if (!current) {
    listed.set(row.symbol, fresh);
    return;
  }
  listed.set(row.symbol, {
    ...fresh,
    mark_ticks: current.mark_ticks,
    bid_ticks: current.bid_ticks,
    ask_ticks: current.ask_ticks,
    index_ticks: current.index_ticks,
    open_interest_lots: current.open_interest_lots,
    volume_quote: current.volume_quote === "0" ? fresh.volume_quote : current.volume_quote,
    mark_updated_ns: current.mark_updated_ns,
  });
}

/** Phoenix's live markets, marks and books. Positions stay on the Marks desk. */
export function startPhoenixFeed() {
  if (typeof window === "undefined") return;
  if (!started) {
    started = true;
    window.setInterval(() => {
      if (!dirty) return;
      dirty = false;
      publish();
    }, 1000);
  }
  void fetch(`${REST}/v1/view/exchange/markets`)
    .then((response) => {
      if (!response.ok) throw new Error(`Markets returned ${response.status}`);
      return response.json() as Promise<Listed[]>;
    })
    .then((rows) => {
      const active = rows.filter((row) => row.marketStatus === "active" && row.symbol);
      for (const row of active) applyListing(row);
      publish();
      if (connected) return;
      connected = true;
      for (let index = 0; index < active.length; index += PER_SOCKET) {
        openGroup(active.slice(index, index + PER_SOCKET).map((row) => row.symbol));
      }
      window.setTimeout(() => {
        if ([...listed.values()].some((market) => market.mark_ticks > 0)) return;
        setPhoenixError("The book could not be read.");
        window.dispatchEvent(new Event("marks-prices"));
      }, 8000);
    })
    .catch((error: unknown) => {
      if ([...listed.values()].some((market) => market.mark_ticks > 0)) return;
      started = false;
      setPhoenixError(error instanceof Error ? error.message : "The book could not be read.");
      window.dispatchEvent(new Event("marks-prices"));
    });
}
