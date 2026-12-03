import type { Book, Market, Trader } from "@/marks/lib/rpc";

export type PhoenixOrder = {
  id: string;
  side: "bid" | "ask";
  lots: number;
  ticks: number;
};

export type PhoenixSnapshot = {
  markets: Market[];
  books: Record<string, Book>;
  rates: Record<string, number>;
  traders: Record<string, Trader & { orders: PhoenixOrder[] }>;
  sizes: Record<string, string>;
};

export type PhoenixStatus = "loading" | "live" | "error";

let status: PhoenixStatus = "loading";
let snapshot: PhoenixSnapshot | null = null;
let problem = "";

export function phoenixStatus() {
  return status;
}

export function phoenixProblem() {
  return problem;
}

export function setPhoenixSnapshot(next: PhoenixSnapshot) {
  snapshot = next;
  status = "live";
  problem = "";
}

export function setPhoenixError(message: string) {
  status = "error";
  problem = message;
}

export function phoenixContractSize(symbol: string) {
  return snapshot?.sizes[symbol];
}

export function phoenixMarket(symbol: string) {
  return snapshot?.markets.find((market) => market.symbol === symbol);
}

export function phoenixBook(symbol: string) {
  return snapshot?.books[symbol];
}

/** Prices and books come from Phoenix. Positions, loans and gifts stay on the Marks desk. */
export function phoenixRead(method: string, args: Record<string, unknown>) {
  if (
    method !== "get_markets" &&
    method !== "get_market" &&
    method !== "get_l2" &&
    method !== "get_funding_rate_bps"
  ) {
    return undefined;
  }
  if (!snapshot) {
    if (method === "get_markets") return [];
    if (method === "get_funding_rate_bps") return 0;
    throw new Error(
      status === "error"
        ? problem
        : "The book is still loading.",
    );
  }
  const symbol = String(args.symbol ?? "");
  switch (method) {
    case "get_markets":
      return snapshot.markets;
    case "get_market": {
      const market = snapshot.markets.find((item) => item.symbol === symbol);
      if (!market) throw new Error(`${symbol} is not on the book.`);
      return market;
    }
    case "get_funding_rate_bps":
      return snapshot.rates[symbol] ?? 0;
    case "get_l2": {
      const book = snapshot.books[symbol] ?? { bids: [], asks: [] };
      const depth = Number(args.depth) || 12;
      return {
        bids: book.bids.slice(0, depth),
        asks: book.asks.slice(0, depth),
      };
    }
    default:
      return undefined;
  }
}
