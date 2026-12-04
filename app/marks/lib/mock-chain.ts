// Phoenix supplies the live book. This store keeps the position, the loan and the gift.
import { liquidationDollars, microOf } from "@/marks/lib/format";
import { phoenixBook, phoenixMarket, phoenixRead } from "@/marks/lib/phoenix-book";
import type { Book, Market, Trader } from "@/marks/lib/rpc";
import type {
  Gift,
  GiftAsset,
  OptionBook,
  OptionPosition,
  Pool,
  Series,
  Share,
  ShareLoan,
} from "@/marks/lib/v2";

const TICK = "10000";
const UNIT = 1_000_000n;
const DAY_MS = 86_400_000;
/** A new seat starts empty. USDC arrives through a deposit. */
const BANKROLL = 0n;

type Seed = {
  symbol: string;
  asset: string;
  category: string;
  cents: number;
  margin: number;
  maintenance: number;
  oi: number;
  volume: bigint;
  funding: number;
};

const SEEDS: Seed[] = [
  ["BTC-PERP", "btc", "crypto", 9_750_000, 1000, 500, 12840, 842_000_000_000n, 8],
  ["ETH-PERP", "eth", "crypto", 352_000, 1000, 500, 24110, 410_000_000_000n, 5],
  ["SOL-PERP", "sol", "crypto", 18_400, 1000, 500, 88020, 190_000_000_000n, -3],
  ["NEAR-PERP", "near", "crypto", 520, 1000, 500, 140200, 42_000_000_000n, 2],
  ["BNB-PERP", "bnb", "crypto", 64_200, 1000, 500, 9100, 88_000_000_000n, 4],
  ["GOLD-PERP", "xau", "commodity", 265_000, 2000, 1000, 4200, 61_000_000_000n, 1],
  ["OIL-PERP", "oil", "commodity", 7_850, 2000, 1000, 15600, 33_000_000_000n, -2],
  ["NVDA-PERP", "nvda", "stock", 14_250, 2000, 1000, 22100, 120_000_000_000n, 6],
  ["AAPL-PERP", "aapl", "stock", 23_180, 2000, 1000, 18400, 76_000_000_000n, 1],
  ["TSLA-PERP", "tsla", "stock", 34_860, 2000, 1000, 30200, 154_000_000_000n, 12],
  ["MSFT-PERP", "msft", "stock", 42_740, 2000, 1000, 9800, 54_000_000_000n, 3],
  ["AMZN-PERP", "amzn", "stock", 19_760, 2000, 1000, 11200, 48_000_000_000n, -1],
].map(
  ([symbol, asset, category, cents, margin, maintenance, oi, volume, funding]) => ({
    symbol: String(symbol),
    asset: String(asset),
    category: String(category),
    cents: Number(cents),
    margin: Number(margin),
    maintenance: Number(maintenance),
    oi: Number(oi),
    volume: BigInt(volume),
    funding: Number(funding),
  }),
);

const SHARE_NAMES: Record<string, string> = {
  nvda: "Nvidia",
  aapl: "Apple",
  tsla: "Tesla",
  msft: "Microsoft",
  amzn: "Amazon",
  xau: "Gold",
  oil: "Oil",
};

const shares: Share[] = ["nvda", "aapl", "tsla", "msft", "amzn", "xau", "oil"].map(
  (asset) => {
    const seed = SEEDS.find((item) => item.asset === asset);
    return {
      asset_id: asset,
      name: SHARE_NAMES[asset] ?? asset,
      price: String((seed?.cents ?? 0) * 10_000),
      updated_ns: Date.now() * 1_000_000,
      stale_after_ns: 3_600_000_000_000,
      supply: "0",
      pending: "0",
    };
  },
);

const series: Series[] = [
  {
    id: "nvda-2026-03-120-180",
    asset_id: "nvda",
    strike: "120000000",
    cap: "180000000",
    expiry_ns: "1773964800000000000",
    settle_price: null,
    open_interest: 420,
    volume: "18000000000",
    last_premium: "14500000",
    best_bid: "14000000",
    best_ask: "15200000",
  },
  {
    id: "aapl-2026-03-200-260",
    asset_id: "aapl",
    strike: "200000000",
    cap: "260000000",
    expiry_ns: "1773964800000000000",
    settle_price: null,
    open_interest: 260,
    volume: "9000000000",
    last_premium: "18200000",
    best_bid: "17600000",
    best_ask: "18900000",
  },
  {
    id: "tsla-2026-03-300-400",
    asset_id: "tsla",
    strike: "300000000",
    cap: "400000000",
    expiry_ns: "1773964800000000000",
    settle_price: null,
    open_interest: 510,
    volume: "24000000000",
    last_premium: "27500000",
    best_bid: "26800000",
    best_ask: "28400000",
  },
];

const pool: Pool = {
  cash: "0",
  lent: "0",
  fees: "0",
  bad_debt: "0",
};

const refreshed = new Map<string, string>();
let openedNs = String(Date.now() * 1_000_000);

type Pos = {
  collateral: bigint;
  baseLots: number;
  entry: bigint;
  openBid: number;
  openAsk: number;
  debt: bigint;
  giftId: number | null;
  stop: bigint | null;
  take: bigint | null;
  orders: { id: number; side: "bid" | "ask"; lots: number }[];
};

type AccountBook = {
  usdc: bigint;
  unallocated: bigint;
  positions: Map<string, Pos>;
  holdings: Map<string, bigint>;
  loans: Map<string, { units: bigint; debt: bigint }>;
  options: Map<string, OptionPosition>;
};

const accounts = new Map<string, AccountBook>();
const gifts: Gift[] = [];
let giftSeq = 1;
let orderSeq = 1;

/** Stock marks follow the matching Phoenix perp once that book is live. */
export function applyLiveSharePrices() {
  for (const share of shares) {
    const market = phoenixMarket(`${share.asset_id.toUpperCase()}-PERP`);
    if (!market || market.mark_ticks <= 0) continue;
    share.price = (BigInt(market.mark_ticks) * BigInt(market.tick_size)).toString();
    share.updated_ns = Date.now() * 1_000_000;
  }
}

export function listedCents(assetId: string) {
  return SEEDS.find((seed) => seed.asset === assetId)?.cents ?? 0;
}

export function mockHash() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function mockCall<T>(method: string, args: object = {}): T {
  return read(method, args as Record<string, unknown>) as T;
}

export function mockApply(
  account: string,
  method: string,
  args: Record<string, unknown>,
) {
  if (!account) throw new Error("Sign in to continue.");
  write(account, method, args);
}

function read(method: string, args: Record<string, unknown>) {
  const live = phoenixRead(method, args);
  if (live !== undefined) return live;
  switch (method) {
    case "get_markets":
      return SEEDS.map(toMarket);
    case "get_market": {
      const market = SEEDS.find((seed) => seed.symbol === String(args.symbol));
      if (!market) throw new Error(`${String(args.symbol)} is not listed.`);
      return toMarket(market);
    }
    case "get_funding_rate_bps":
      return SEEDS.find((seed) => seed.symbol === String(args.symbol))?.funding ?? 0;
    case "get_l2":
      return bookOf(String(args.symbol), Number(args.depth) || 12);
    case "get_trader": {
      const account = String(args.account_id ?? "");
      if (account) accountOf(account);
      return trader(account, String(args.symbol ?? ""));
    }
    case "get_shares":
      return shares;
    case "get_share": {
      const share = shares.find((item) => item.asset_id === String(args.asset_id));
      if (!share) throw new Error(`${String(args.asset_id)} is not listed.`);
      return { ...share, updated_ns: Date.now() * 1_000_000 };
    }
    case "get_series_list":
      return series;
    case "get_series": {
      const found = series.find((item) => item.id === String(args.series_id));
      if (!found) throw new Error("That call is not listed.");
      return found;
    }
    case "get_option_book":
      return optionBook(String(args.series_id ?? ""));
    case "get_option_position":
      return (
        accounts.get(String(args.account_id ?? ""))?.options.get(String(args.series_id ?? "")) ?? {
          long: 0,
          short: 0,
        }
      );
    case "get_pool":
      return pool;
    case "get_holdings":
      return [...(accounts.get(String(args.account_id ?? ""))?.holdings.entries() ?? [])].map(
        ([asset, units]) => [asset, units.toString()] as [string, string],
      );
    case "get_share_loans":
      return [...(accounts.get(String(args.account_id ?? ""))?.loans.entries() ?? [])].map(
        ([asset, loan]) =>
          [asset, { units: loan.units.toString(), debt: loan.debt.toString() } satisfies ShareLoan] as [
            string,
            ShareLoan,
          ],
      );
    case "get_gifts_sent":
      return gifts.filter((gift) => gift.sender === String(args.account_id ?? ""));
    case "get_gifts_received":
      return gifts.filter((gift) => gift.recipient === String(args.account_id ?? ""));
    case "get_gift":
      return gifts.find((gift) => gift.id === Number(args.gift_id)) ?? null;
    case "ft_balance_of":
      return (accounts.get(String(args.account_id ?? ""))?.usdc ?? 0n).toString();
    case "get_history":
      return history(String(args.asset_id ?? ""));
    default:
      throw new Error(`${method} is not available yet.`);
  }
}

function write(account: string, method: string, args: Record<string, unknown>) {
  const book = accountOf(account);
  switch (method) {
    case "ft_transfer_call": {
      const amount = big(args.amount);
      if (book.usdc < amount) throw new Error("The wallet balance is short.");
      book.usdc -= amount;
      book.unallocated += amount;
      return;
    }
    case "withdraw": {
      const amount = big(args.amount);
      take(book, amount);
      book.usdc += amount;
      return;
    }
    case "commit": {
      const amount = big(args.amount);
      take(book, amount);
      position(book, String(args.symbol)).collateral += amount;
      return;
    }
    case "place_order":
      placeOrder(book, args);
      return;
    case "cancel_order":
      cancelOrder(book, args);
      return;
    case "refresh_mark":
      refreshed.set(String(args.symbol), String(Date.now() * 1_000_000));
      return;
    case "refresh_share":
      return;
    case "buy_shares":
      buyShares(book, args);
      return;
    case "sell_shares":
      sellShares(book, args);
      return;
    case "borrow":
      borrow(book, args, false);
      return;
    case "repay":
      borrow(book, args, true);
      return;
    case "borrow_against":
      borrowShares(book, args);
      return;
    case "repay_share_loan":
      repayShares(book, args);
      return;
    case "place_option":
      placeOption(book, args);
      return;
    case "settle_series":
      settleSeries(String(args.series_id));
      return;
    case "claim_settlement":
      claimSettlement(book, String(args.series_id));
      return;
    case "create_gift":
      createGift(book, account, args);
      return;
    case "claim_gift":
      claimGift(account, args);
      return;
    case "cancel_gift":
      voidGift(account, Number(args.gift_id), "voided");
      return;
    case "refund_gift":
      voidGift(account, Number(args.gift_id), "refunded");
      return;
    default:
      return;
  }
}

function toMarket(seed: Seed): Market {
  return {
    symbol: seed.symbol,
    category: seed.category,
    tick_size: TICK,
    initial_margin_bps: seed.margin,
    maintenance_margin_bps: seed.maintenance,
    max_funding_bps: 100,
    mark_ticks: seed.cents,
    index_ticks: seed.cents,
    insurance: "25000000000",
    open_interest_lots: seed.oi,
    volume_quote: seed.volume.toString(),
    funding_index: "0",
    funding_interval_ns: "3600000000000",
    bad_debt: "0",
    asset_id: seed.asset,
    mark_updated_ns: refreshed.get(seed.symbol) ?? openedNs,
  };
}

function bookOf(symbol: string, depth: number): Book {
  const seed = SEEDS.find((item) => item.symbol === symbol);
  if (!seed) throw new Error(`${symbol} is not listed.`);
  const step = Math.max(1, Math.round(seed.cents * 0.0002));
  const levels = Math.max(1, Math.min(depth, 12));
  const bids = [];
  const asks = [];
  for (let index = 1; index <= levels; index += 1) {
    bids.push({ ticks: seed.cents - step * index, lots: 8 + index * 3 });
    asks.push({ ticks: seed.cents + step * index, lots: 6 + index * 2 });
  }
  return { bids, asks };
}

function history(assetId: string) {
  const cents = listedCents(assetId);
  if (!cents) return [];
  const now = Date.now();
  return Array.from({ length: 24 }, (_, index) => ({
    timestamp_ms: now - (23 - index) * 900_000,
    multiplier: String(cents * 10_000),
    decimals: 6,
  }));
}

function optionBook(id: string): OptionBook {
  const found = series.find((item) => item.id === id);
  if (!found) return { bids: [], asks: [] };
  return {
    bids: found.best_bid
      ? [
          { premium: found.best_bid, lots: 12 },
          { premium: (BigInt(found.best_bid) - 500_000n).toString(), lots: 8 },
        ]
      : [],
    asks: found.best_ask ? [{ premium: found.best_ask, lots: 9 }] : [],
  };
}

function trader(account: string, symbol: string): Trader {
  const book = accounts.get(account);
  const pos = book?.positions.get(symbol);
  if (book && pos) settleStops(book, symbol, pos);
  const markQuote = markQuoteOf(symbol);
  const entry = pos?.entry ?? 0n;
  const lots = pos?.baseLots ?? 0;
  const pnl = ((markQuote - entry) * microOf(lots)) / UNIT;
  const collateral = pos?.collateral ?? 0n;
  const debt = pos?.debt ?? 0n;
  const equity = collateral + pnl - debt;
  const live = phoenixMarket(symbol);
  const seed = SEEDS.find((item) => item.symbol === symbol);
  const maintenance = live?.maintenance_margin_bps ?? seed?.maintenance ?? 50;
  const liq =
    lots === 0 ? null : liquidationDollars(collateral, lots, entry, maintenance);
  return {
    collateral: collateral.toString(),
    base_lots: lots,
    free_collateral: (equity > 0n ? equity : 0n).toString(),
    unallocated: (book?.unallocated ?? 0n).toString(),
    open_bid_lots: pos?.openBid ?? 0,
    open_ask_lots: pos?.openAsk ?? 0,
    liquidation_quote_per_lot: liq
      ? BigInt(Math.round(liq * 1_000_000)).toString()
      : null,
    entry_quote_per_lot: entry.toString(),
    equity: equity.toString(),
    unrealized_pnl: pnl.toString(),
    debt: debt.toString(),
    borrow_limit: (equity > 0n ? equity / 2n : 0n).toString(),
    gift_id: pos?.giftId ?? null,
    stop_quote: pos?.stop ? pos.stop.toString() : null,
    take_quote: pos?.take ? pos.take.toString() : null,
    orders: (pos?.orders ?? []).map((order) => ({
      id: String(order.id),
      side: order.side,
      lots: order.lots,
      ticks: 0,
    })),
  };
}

function accountOf(account: string): AccountBook {
  const existing = accounts.get(account);
  if (existing) return existing;
  const created: AccountBook = {
    usdc: 0n,
    unallocated: BANKROLL,
    positions: new Map(),
    holdings: new Map(),
    loans: new Map(),
    options: new Map(),
  };
  accounts.set(account, created);
  return created;
}

function position(book: AccountBook, symbol: string): Pos {
  const existing = book.positions.get(symbol);
  if (existing) return existing;
  const created: Pos = {
    collateral: 0n,
    baseLots: 0,
    entry: 0n,
    openBid: 0,
    openAsk: 0,
    debt: 0n,
    giftId: null,
    stop: null,
    take: null,
    orders: [],
  };
  book.positions.set(symbol, created);
  return created;
}

function take(book: AccountBook, amount: bigint) {
  if (amount < 0n) throw new Error("Enter an amount.");
  if (book.unallocated < amount) {
    throw new Error("The Marks balance is short.");
  }
  book.unallocated -= amount;
}

function quoteOf(symbol: string, ticks: number) {
  const live = phoenixMarket(symbol);
  const tick = BigInt(live?.tick_size || TICK);
  return BigInt(Math.max(0, ticks)) * tick;
}

function markQuoteOf(symbol: string) {
  const live = phoenixMarket(symbol);
  if (live && live.mark_ticks > 0) return quoteOf(symbol, live.mark_ticks);
  const seed = SEEDS.find((item) => item.symbol === symbol);
  return BigInt(seed?.cents ?? 0) * BigInt(TICK);
}

function placeOrder(book: AccountBook, args: Record<string, unknown>) {
  const symbol = String(args.symbol ?? "");
  const live = phoenixMarket(symbol);
  const seed = SEEDS.find((item) => item.symbol === symbol);
  if (!live && !seed) throw new Error(`${symbol} is not listed.`);
  const side = args.side === "ask" ? "ask" : "bid";
  const lots = num(args.lots);
  if (lots <= 0) throw new Error("Enter a size.");
  const pos = position(book, symbol);
  if (pos.giftId != null) throw new Error(`${symbol} is locked in a gift.`);
  const ticks = num(args.ticks);
  const ladder = phoenixBook(symbol);
  const mark = live?.mark_ticks || seed?.cents || ticks;
  const ask = ladder?.asks[0]?.ticks || mark;
  const bid = ladder?.bids[0]?.ticks || mark;
  const takes = side === "bid" ? ticks >= ask || ticks >= mark : ticks <= bid || ticks <= mark;
  if (args.kind === "post_only" && takes) {
    throw new Error("Post only rests on the book. Set a price that does not cross.");
  }
  if (args.kind === "immediate_or_cancel" || takes) {
    const fillTicks = side === "bid" ? ask : bid;
    const quote = quoteOf(symbol, fillTicks || ticks);
    fill(pos, side, lots, quote);
    if (seed) {
      seed.oi += lots;
      seed.volume += (quote * microOf(lots)) / UNIT;
    }
    protect(pos, num(args.stop), num(args.take));
    return;
  }
  if (side === "bid") pos.openBid += lots;
  else pos.openAsk += lots;
  pos.orders.push({ id: orderSeq, side, lots });
  orderSeq += 1;
}

function fill(pos: Pos, side: "bid" | "ask", lots: number, quote: bigint) {
  const signed = side === "bid" ? lots : -lots;
  const previous = pos.baseLots;
  const same =
    previous === 0 || Math.sign(previous) === Math.sign(signed);
  if (same) {
    const prevMicro = microOf(Math.abs(previous));
    const addMicro = microOf(lots);
    const nextMicro = prevMicro + addMicro;
    pos.entry =
      nextMicro === 0n
        ? quote
        : (pos.entry * prevMicro + quote * addMicro) / nextMicro;
  } else {
    const closed = Math.min(Math.abs(previous), lots);
    const direction = previous > 0 ? 1n : -1n;
    pos.collateral += ((quote - pos.entry) * microOf(closed) * direction) / UNIT;
    const next = previous + signed;
    if (Math.abs(next) < 1e-8) {
      pos.entry = 0n;
      pos.baseLots = 0;
      pos.stop = null;
      pos.take = null;
      return;
    }
    if (Math.sign(next) !== Math.sign(previous)) pos.entry = quote;
  }
  pos.baseLots = previous + signed;
}

/** A dollar loss or gain, measured from the entry, becomes the price that closes the position. */
function protect(pos: Pos, stopDollars: number, takeDollars: number) {
  if (pos.baseLots === 0 || pos.entry <= 0n) {
    pos.stop = null;
    pos.take = null;
    return;
  }
  const notional = (microOf(Math.abs(pos.baseLots)) * pos.entry) / UNIT;
  const level = (dollars: number, loss: boolean) => {
    if (!(dollars > 0) || notional <= 0n) return null;
    const delta = (pos.entry * BigInt(Math.round(dollars * 1_000_000))) / notional;
    const long = pos.baseLots > 0;
    const next = loss
      ? long
        ? pos.entry - delta
        : pos.entry + delta
      : long
        ? pos.entry + delta
        : pos.entry - delta;
    return next > 0n ? next : null;
  };
  pos.stop = level(stopDollars, true);
  pos.take = level(takeDollars, false);
}

/** Close at the stop or the take once the mark has traded through it. */
function settleStops(book: AccountBook, symbol: string, pos: Pos) {
  if (pos.baseLots === 0 || pos.giftId != null) return;
  const mark = markQuoteOf(symbol);
  if (mark <= 0n) return;
  const long = pos.baseLots > 0;
  const stopHit = pos.stop != null && (long ? mark <= pos.stop : mark >= pos.stop);
  const takeHit = pos.take != null && (long ? mark >= pos.take : mark <= pos.take);
  const quote = stopHit ? pos.stop : takeHit ? pos.take : null;
  if (quote == null) return;
  fill(pos, long ? "ask" : "bid", Math.abs(pos.baseLots), quote);
  pos.stop = null;
  pos.take = null;
  if (pos.baseLots === 0 && pos.debt === 0n) {
    book.unallocated += pos.collateral;
    pos.collateral = 0n;
  }
}

function cancelOrder(book: AccountBook, args: Record<string, unknown>) {
  const symbol = String(args.symbol ?? "");
  const pos = position(book, symbol);
  if (pos.giftId != null) throw new Error(`${symbol} is locked in a gift.`);
  const id = num(args.order_id);
  const order = pos.orders.find((item) => item.id === id);
  if (!order) throw new Error("That order is not open.");
  if (order.side === "bid") pos.openBid = Math.max(0, pos.openBid - order.lots);
  else pos.openAsk = Math.max(0, pos.openAsk - order.lots);
  pos.orders = pos.orders.filter((item) => item.id !== id);
}

function buyShares(book: AccountBook, args: Record<string, unknown>) {
  const asset = String(args.asset_id ?? "");
  const share = shares.find((item) => item.asset_id === asset);
  if (!share || BigInt(share.price) <= 0n) throw new Error("No live price for that share.");
  const amount = big(args.amount);
  const price = BigInt(share.price);
  const units = (amount * UNIT) / price;
  if (units <= 0n) throw new Error("That amount is too small for one unit.");
  take(book, amount);
  book.holdings.set(asset, (book.holdings.get(asset) ?? 0n) + units);
  share.supply = (BigInt(share.supply) + units).toString();
}

function sellShares(book: AccountBook, args: Record<string, unknown>) {
  const asset = String(args.asset_id ?? "");
  const share = shares.find((item) => item.asset_id === asset);
  if (!share) throw new Error("That share is not listed.");
  const units = big(args.units);
  const held = book.holdings.get(asset) ?? 0n;
  if (units <= 0n || held < units) throw new Error("You do not hold that many shares.");
  const credit = (units * BigInt(share.price)) / UNIT;
  const charge = fee(credit);
  book.holdings.set(asset, held - units);
  book.unallocated += credit - charge;
  share.supply = (BigInt(share.supply) - units).toString();
  pool.fees = (BigInt(pool.fees) + charge).toString();
}

function borrow(book: AccountBook, args: Record<string, unknown>, repay: boolean) {
  const amount = big(args.amount);
  if (amount <= 0n) throw new Error("Enter an amount.");
  const symbol = String(args.symbol ?? "");
  const pos = position(book, symbol);
  if (!repay && pos.giftId != null) throw new Error(`${symbol} is locked in a gift.`);
  if (repay) {
    if (amount > pos.debt) throw new Error("That is more than the loan.");
    take(book, amount);
    pos.debt -= amount;
    pool.cash = (BigInt(pool.cash) + amount).toString();
    pool.lent = (BigInt(pool.lent) - amount).toString();
    return;
  }
  const markQuote = markQuoteOf(symbol);
  const pnl = ((markQuote - pos.entry) * microOf(pos.baseLots)) / UNIT;
  const equity = pos.collateral + pnl - pos.debt;
  const charge = fee(amount);
  if (equity <= 0n || amount + charge > equity / 2n) {
    throw new Error("That is more than this position can borrow.");
  }
  pos.debt += amount + charge;
  book.unallocated += amount;
  pool.cash = (BigInt(pool.cash) - amount).toString();
  pool.lent = (BigInt(pool.lent) + amount + charge).toString();
  pool.fees = (BigInt(pool.fees) + charge).toString();
}

function borrowShares(book: AccountBook, args: Record<string, unknown>) {
  const asset = String(args.asset_id ?? "");
  const units = big(args.units);
  const amount = big(args.amount);
  const held = book.holdings.get(asset) ?? 0n;
  if (units <= 0n || held < units) throw new Error("You do not hold that many shares.");
  const charge = fee(amount);
  book.holdings.set(asset, held - units);
  const loan = book.loans.get(asset) ?? { units: 0n, debt: 0n };
  loan.units += units;
  loan.debt += amount + charge;
  book.loans.set(asset, loan);
  book.unallocated += amount;
  pool.fees = (BigInt(pool.fees) + charge).toString();
}

function repayShares(book: AccountBook, args: Record<string, unknown>) {
  const asset = String(args.asset_id ?? "");
  const amount = big(args.amount);
  const loan = book.loans.get(asset);
  if (!loan || amount <= 0n || amount > loan.debt) throw new Error("That is more than the loan.");
  take(book, amount);
  loan.debt -= amount;
  if (loan.debt === 0n) {
    book.holdings.set(asset, (book.holdings.get(asset) ?? 0n) + loan.units);
    book.loans.delete(asset);
  }
}

function placeOption(book: AccountBook, args: Record<string, unknown>) {
  const id = String(args.series_id ?? "");
  const found = series.find((item) => item.id === id);
  if (!found || found.settle_price) throw new Error("That call is not open.");
  const lots = num(args.lots);
  const premium = big(args.premium);
  if (lots <= 0 || premium <= 0n) throw new Error("Enter a premium and a size.");
  const position = book.options.get(id) ?? { long: 0, short: 0 };
  if (args.side === "ask") {
    position.short += lots;
    book.unallocated += premium * BigInt(lots);
    found.best_ask = premium.toString();
  } else {
    take(book, premium * BigInt(lots));
    position.long += lots;
    found.best_bid = premium.toString();
  }
  found.last_premium = premium.toString();
  found.open_interest += lots;
  book.options.set(id, position);
}

function settleSeries(id: string) {
  const found = series.find((item) => item.id === id);
  if (!found) throw new Error("That call is not listed.");
  if (found.settle_price) return;
  const share = shares.find((item) => item.asset_id === found.asset_id);
  found.settle_price = share?.price ?? "0";
}

function claimSettlement(book: AccountBook, id: string) {
  const found = series.find((item) => item.id === id);
  const held = book.options.get(id);
  if (!found?.settle_price || !held || held.long <= 0) {
    throw new Error("Nothing to claim on that call.");
  }
  const settle = BigInt(found.settle_price);
  const strike = BigInt(found.strike);
  const cap = BigInt(found.cap);
  const intrinsic = settle > strike ? (settle > cap ? cap : settle) - strike : 0n;
  book.unallocated += intrinsic * BigInt(held.long);
  held.long = 0;
}

function createGift(book: AccountBook, account: string, args: Record<string, unknown>) {
  const asset = args.asset as GiftAsset;
  const days = num(args.expiry_days) || 7;
  const id = giftSeq;
  giftSeq += 1;
  let value = 0n;
  if (!asset || asset.kind === "usdc") {
    const usdc = asset && asset.kind === "usdc" ? asset : { kind: "usdc" as const, amount: "0" };
    value = big(usdc.amount);
    take(book, value + fee(value));
  } else if (asset.kind === "shares") {
    const units = big(asset.units);
    const held = book.holdings.get(asset.asset_id) ?? 0n;
    if (held < units) throw new Error("You do not hold those shares.");
    book.holdings.set(asset.asset_id, held - units);
    const share = shares.find((item) => item.asset_id === asset.asset_id);
    value = (units * big(share?.price)) / UNIT;
    take(book, fee(value));
  } else {
    const pos = position(book, asset.symbol);
    if (pos.baseLots === 0) throw new Error(`You have no open position on ${asset.symbol} to gift.`);
    if (pos.giftId != null) throw new Error(`${asset.symbol} is already locked in a gift.`);
    const equity = big(trader(account, asset.symbol).equity);
    value = equity > 0n ? equity : 0n;
    if (value > 0n) take(book, fee(value));
    pos.giftId = id;
  }
  const now = Date.now();
  gifts.push({
    id,
    sender: account,
    claim_key: String(args.claim_key ?? ""),
    asset,
    fee: fee(value).toString(),
    created_ns: now * 1_000_000,
    expiry_ns: (now + days * DAY_MS) * 1_000_000,
    note: String(args.note ?? ""),
    status: "open",
    recipient: null,
    closed_ns: 0,
  });
}

function claimGift(account: string, args: Record<string, unknown>) {
  const gift = gifts.find((item) => item.id === num(args.gift_id));
  if (!gift || gift.status !== "open") throw new Error("This gift is not open.");
  const recipient = String(args.recipient || account);
  const dest = accountOf(recipient);
  if (gift.asset.kind === "usdc") dest.unallocated += big(gift.asset.amount);
  else if (gift.asset.kind === "shares") {
    dest.holdings.set(
      gift.asset.asset_id,
      (dest.holdings.get(gift.asset.asset_id) ?? 0n) + big(gift.asset.units),
    );
  } else {
    const source = accounts.get(gift.sender);
    const pos = source?.positions.get(gift.asset.symbol);
    if (pos) {
      const next = position(dest, gift.asset.symbol);
      next.baseLots += pos.baseLots;
      next.entry = pos.entry;
      next.collateral += pos.collateral;
      next.debt += pos.debt;
      next.stop = pos.stop;
      next.take = pos.take;
      pos.baseLots = 0;
      pos.entry = 0n;
      pos.collateral = 0n;
      pos.debt = 0n;
      pos.stop = null;
      pos.take = null;
      pos.giftId = null;
    }
  }
  gift.status = "claimed";
  gift.recipient = recipient;
  gift.closed_ns = Date.now() * 1_000_000;
}

function voidGift(account: string, id: number, status: "voided" | "refunded") {
  const gift = gifts.find((item) => item.id === id && item.sender === account);
  if (!gift || gift.status !== "open") throw new Error("This gift is not open.");
  const book = accountOf(account);
  if (gift.asset.kind === "usdc") book.unallocated += big(gift.asset.amount);
  else if (gift.asset.kind === "shares") {
    book.holdings.set(
      gift.asset.asset_id,
      (book.holdings.get(gift.asset.asset_id) ?? 0n) + big(gift.asset.units),
    );
  } else {
    const pos = book.positions.get(gift.asset.symbol);
    if (pos && pos.giftId === id) pos.giftId = null;
  }
  gift.status = status;
  gift.closed_ns = Date.now() * 1_000_000;
}

function fee(amount: bigint) {
  return (amount * 100n + 9_999n) / 10_000n;
}

function big(value: unknown) {
  try {
    return BigInt(String(value ?? "0"));
  } catch {
    return 0n;
  }
}

function num(value: unknown) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}
