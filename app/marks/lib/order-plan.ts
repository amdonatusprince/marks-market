import { marginShortfall } from "./cover";
import { money } from "./format";

export const ORACLE_FEE = "20000000000000000000000";
export const HEAVY_GAS = "300000000000000";
export const PLACE_GAS = "100000000000000";
/** Inside the contract's one-hour window, so a trade refreshes before the chain rejects it. */
export const STALE_AFTER_NS = BigInt("3000000000000");

export type Side = "bid" | "ask";
export type OrderKind = "limit" | "post_only" | "immediate_or_cancel";

export type PlanCall = {
  methodName: string;
  args: Record<string, unknown>;
  gas?: string;
  deposit?: string;
};

export type PlanMarket = {
  symbol: string;
  tick_size: string;
  mark_ticks: number;
  mark_updated_ns: string;
  initial_margin_bps: number;
};

export type PlanTrader = {
  collateral: string;
  unallocated: string;
  base_lots: number;
  open_bid_lots: number;
  open_ask_lots: number;
  entry_quote_per_lot?: string;
  debt?: string;
};

export type OrderIntent = {
  symbol: string;
  side: Side;
  kind: OrderKind;
  ticks: bigint;
  /** Position size in contracts. A fraction is a fraction of one contract. */
  contracts: number;
  leverage: number;
  /** Loss, in dollars, that closes the position. Zero leaves the stop off. */
  stop?: number;
  /** Gain, in dollars, that closes the position. Zero leaves the take off. */
  take?: number;
  /** Close part of the open position. The size cannot exceed it, and no new margin is taken. */
  reduce?: boolean;
};

export function nowNs() {
  return BigInt(Date.now()) * BigInt(1_000_000);
}

export function markAgeNs(market: PlanMarket, now = nowNs()) {
  return now - BigInt(market.mark_updated_ns || "0");
}

export function needsRefresh(market: PlanMarket, now = nowNs()) {
  return market.mark_ticks <= 0 || markAgeNs(market, now) > STALE_AFTER_NS;
}

export function refreshCall(symbol: string): PlanCall {
  return {
    methodName: "refresh_mark",
    args: { symbol },
    deposit: ORACLE_FEE,
    gas: HEAVY_GAS,
  };
}

/** The margin this order needs from the Marks balance, and the calls that place it. */
export function orderCalls(
  intent: OrderIntent,
  market: PlanMarket,
  trader: PlanTrader,
) {
  const tick = BigInt(market.tick_size);
  const markQuote = BigInt(market.mark_ticks) * tick;
  const orderQuote = intent.ticks * tick;
  if (!(intent.contracts > 0) || orderQuote <= BigInt(0)) {
    throw new Error("Enter an amount.");
  }
  const leverage = Math.max(1, Math.round(intent.leverage));
  const micro = BigInt(Math.round(intent.contracts * 1_000_000));
  const notional = (micro * orderQuote) / BigInt(1_000_000);
  const asked = notional / BigInt(leverage);
  const perMicro = (quote: bigint) => quote / BigInt(1_000_000);
  const gap = marginShortfall({
    collateral: BigInt(trader.collateral || "0"),
    debt: BigInt(trader.debt || "0"),
    baseLots: BigInt(Math.round((trader.base_lots || 0) * 1_000_000)),
    entryQuote: perMicro(BigInt(trader.entry_quote_per_lot || "0")),
    openBidLots: BigInt(Math.round((trader.open_bid_lots || 0) * 1_000_000)),
    openAskLots: BigInt(Math.round((trader.open_ask_lots || 0) * 1_000_000)),
    side: intent.side,
    lots: micro,
    orderQuote: perMicro(orderQuote),
    markQuote: perMicro(markQuote),
    initialBps: market.initial_margin_bps,
  });
  const position = BigInt(Math.round((trader.base_lots || 0) * 1_000_000));
  const reducing =
    (intent.side === "ask" && position > 0n && micro <= position) ||
    (intent.side === "bid" && position < 0n && micro <= -position);
  const balance = BigInt(trader.unallocated || "0");
  const order: PlanCall = {
    methodName: "place_order",
    args: {
      symbol: intent.symbol,
      side: intent.side,
      kind: "immediate_or_cancel",
      ticks: Number(intent.ticks),
      lots: intent.contracts,
      leverage,
      stop: intent.stop ?? 0,
      take: intent.take ?? 0,
      reduce: Boolean(intent.reduce),
    },
    gas: PLACE_GAS,
  };
  if (intent.reduce) {
    if (!reducing) throw new Error("That is more than the open position.");
    return { need: 0n, balance, calls: [order] };
  }
  const need = asked > gap ? asked : gap;
  if (need > balance) {
    throw new Error(
      `This order needs ${money(need)} of margin and your Marks balance has ${money(balance)}.`,
    );
  }
  const calls: PlanCall[] =
    need === BigInt(0)
      ? [order]
      : [
          {
            methodName: "commit",
            args: { symbol: intent.symbol, amount: need.toString() },
          },
          order,
        ];
  return { need, balance, calls };
}
