/** One print the chart can fold. Times are unix milliseconds. */
export type Candle = {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
};

/** Longer bars are the shorter ones folded together, oldest first. */
export function foldCandles(candles: Candle[], ms: number): Candle[] {
  if (ms <= 5_000 || candles.length < 2) return candles;
  const sorted = candles.every((bar, index) => index === 0 || bar.t >= candles[index - 1]!.t)
    ? candles
    : [...candles].sort((a, b) => a.t - b.t);
  const out: Candle[] = [];
  for (const bar of sorted) {
    const t = Math.floor(bar.t / ms) * ms;
    const last = out[out.length - 1];
    if (last && last.t === t) {
      last.h = Math.max(last.h, bar.h);
      last.l = Math.min(last.l, bar.l);
      last.c = bar.c;
      last.v += bar.v;
    } else {
      out.push({ ...bar, t });
    }
  }
  return out;
}

/**
 * Phoenix's recorded bars, with this session's prints laid on the open bar and any newer
 * bars after it. The recorded open stays, so a print that arrives mid-bar does not replace it.
 */
export function continueHistory(session: Candle[], history: Candle[]): Candle[] {
  if (history.length === 0) return session;
  if (session.length === 0) return history;
  const last = history[history.length - 1]!;
  const open = { ...last };
  for (const bar of session) {
    if (bar.t !== last.t) continue;
    open.h = Math.max(open.h, bar.h);
    open.l = Math.min(open.l, bar.l);
    open.c = bar.c;
    open.v += bar.v;
  }
  return [...history.slice(0, -1), open, ...session.filter((bar) => bar.t > last.t)];
}

type Bar = { time: number; open: number; high: number; low: number; close: number };
/** A time with no bar. The chart leaves that place empty. */
type Gap = { time: number };
/** At most this many empty places in one hole. A longer hole is drawn this wide. */
const MAX_GAP = 240;

/**
 * One bar per step, oldest first, high above low. With `stepMs`, a stretch with no
 * bars is filled with empty places so the chart shows the hole.
 */
export function chartBars(candles: Candle[], stepMs?: number): Array<Bar | Gap> {
  const rows: Bar[] = [];
  for (const bar of candles) {
    if (![bar.t, bar.o, bar.h, bar.l, bar.c].every((n) => Number.isFinite(n))) continue;
    const time = Math.floor(bar.t / 1000);
    const high = Math.max(bar.o, bar.h, bar.l, bar.c);
    const low = Math.min(bar.o, bar.h, bar.l, bar.c);
    const prev = rows[rows.length - 1];
    if (prev && prev.time === time) {
      prev.high = Math.max(prev.high, high);
      prev.low = Math.min(prev.low, low);
      prev.close = bar.c;
    } else if (!prev || time > prev.time) {
      rows.push({ time, open: bar.o, high, low, close: bar.c });
    }
  }
  const step = stepMs ? Math.round(stepMs / 1000) : 0;
  if (step <= 0) return rows;
  const out: Array<Bar | Gap> = [];
  for (const row of rows) {
    const prev = out[out.length - 1];
    if (prev) {
      const missing = Math.round((row.time - prev.time) / step) - 1;
      for (let i = 1; i <= Math.min(missing, MAX_GAP); i += 1) {
        out.push({ time: prev.time + i * step });
      }
    }
    out.push(row);
  }
  return out;
}

export function isBar(row: Bar | Gap): row is Bar {
  return "close" in row;
}
