import type { Candle } from "@/marks/lib/chart-bars";

const REST = "https://perp-api.phoenix.trade";
const FIVE_SECONDS = 5_000;
const HOUR = 720;

/** How far back each recorded timeframe opens. */
const SPAN = { "1m": 6 * 3_600_000, "5m": 48 * 3_600_000 } as const;
export type HistoryFrame = keyof typeof SPAN;

type PhoenixCandle = {
  time?: number;
  open?: number;
  high?: number;
  low?: number;
  close?: number;
  markOpen?: number;
  markHigh?: number;
  markLow?: number;
  markClose?: number;
  volume?: number;
};

const round = (value: number) => Math.round(value * 1e8) / 1e8;

function positive(value: unknown) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : null;
}

function toCandle(row: PhoenixCandle): Candle | null {
  const open = positive(row.markOpen) ?? positive(row.open);
  const high = positive(row.markHigh) ?? positive(row.high);
  const low = positive(row.markLow) ?? positive(row.low);
  const close = positive(row.markClose) ?? positive(row.close);
  const time = Number(row.time);
  if (!open || !high || !low || !close || !Number.isFinite(time)) return null;
  return {
    t: time,
    o: round(open),
    h: round(Math.max(open, high, low, close)),
    l: round(Math.min(open, high, low, close)),
    c: round(close),
    v: Number(row.volume) || 0,
  };
}

function venue(symbol: string) {
  return symbol.replace(/-PERP$/, "").toUpperCase();
}

/** Phoenix's recorded mark candles for this market, oldest first. */
export async function phoenixHistory(symbol: string, frame: HistoryFrame, signal?: AbortSignal): Promise<Candle[]> {
  const end = Date.now();
  const start = end - SPAN[frame];
  const url = `${REST}/v1/candles/${encodeURIComponent(venue(symbol))}?timeframe=${frame}&startTime=${start}&endTime=${end}`;
  const response = await fetch(url, { signal, cache: "no-store" });
  if (!response.ok) throw new Error("Candles could not be loaded");
  const body = (await response.json()) as PhoenixCandle[];
  if (!Array.isArray(body)) throw new Error("Candles could not be loaded");
  return body
    .map(toCandle)
    .filter((bar): bar is Candle => bar !== null)
    .sort((a, b) => a.t - b.t);
}

const session = new Map<string, Candle[]>();

/** Fold the live mark into this market's 5-second bars. The chart keeps the last hour. */
export function noteMark(symbol: string, price: number, at = Date.now()) {
  if (!(price > 0)) return;
  const bucket = Math.floor(at / FIVE_SECONDS) * FIVE_SECONDS;
  const rows = session.get(symbol) ?? [];
  const last = rows[rows.length - 1];
  if (!last || bucket > last.t) {
    rows.push({ t: bucket, o: price, h: price, l: price, c: price, v: 0 });
    if (rows.length > HOUR) rows.splice(0, rows.length - HOUR);
  } else if (bucket === last.t) {
    last.h = Math.max(last.h, price);
    last.l = Math.min(last.l, price);
    last.c = price;
  }
  session.set(symbol, rows);
}

export function sessionCandles(symbol: string): Candle[] {
  return session.get(symbol) ?? [];
}
