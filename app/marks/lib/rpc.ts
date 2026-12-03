import { mockCall } from "@/marks/lib/mock-chain";
import { contractFor, type Network } from "@/marks/lib/network";

export type Market = {
  symbol: string;
  /** Display name from the price publisher, when it sends one. */
  name?: string;
  /** Logo URL from the price publisher. Only https assets on its CDN. */
  logo?: string;
  /** Brand color from the price publisher, as #RRGGBB. */
  color?: string;
  category: string;
  tick_size: string;
  initial_margin_bps: number;
  maintenance_margin_bps: number;
  max_funding_bps: number;
  mark_ticks: number;
  /** Best bid, in the same ticks as the mark. Absent until the book arrives. */
  bid_ticks?: number;
  /** Best ask, in the same ticks as the mark. Absent until the book arrives. */
  ask_ticks?: number;
  index_ticks: number;
  insurance: string;
  open_interest_lots: number;
  volume_quote: string;
  funding_index: string;
  funding_interval_ns: string;
  bad_debt: string;
  asset_id: string;
  mark_updated_ns: string;
};

export type Level = { ticks: number; lots: number };

export type Book = { bids: Level[]; asks: Level[] };

export type Trader = {
  collateral: string;
  base_lots: number;
  free_collateral: string;
  unallocated: string;
  open_bid_lots: number;
  open_ask_lots: number;
  liquidation_quote_per_lot?: string | null;
  entry_quote_per_lot?: string;
  equity?: string;
  unrealized_pnl?: string;
  debt?: string;
  borrow_limit?: string;
  gift_id?: number | null;
  stop_quote?: string | null;
  take_quote?: string | null;
  orders?: { id: string; side: "bid" | "ask"; lots: number; ticks: number }[];
};

export function contractId(network: Network = "testnet") {
  return contractFor(network);
}

export async function view<T>(
  _network: Network,
  method: string,
  args: object,
): Promise<T> {
  return mockCall<T>(method, args);
}

export async function viewAccount<T>(
  _network: Network,
  _account: string,
  method: string,
  args: object,
): Promise<T> {
  return mockCall<T>(method, args);
}
