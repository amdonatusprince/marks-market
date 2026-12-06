"use client";

import { liquidationDollars } from "@/marks/lib/format";
import { chartBars, continueHistory, foldCandles, isBar, type Candle } from "@/marks/lib/chart-bars";
import { noteMark, phoenixHistory, sessionCandles, type HistoryFrame } from "@/marks/lib/phoenix-candles";
import { useSession } from "@/marks/lib/session";
import { viewClient, type Trader } from "@/marks/lib/rpc-client";
import {
  CandlestickSeries,
  ColorType,
  LineStyle,
  createChart,
  type IChartApi,
  type ISeriesApi,
  type UTCTimestamp,
} from "lightweight-charts";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

/** The chart's candle sizes. 5s is the live print; longer bars fold it, and 1m and 5m open on Phoenix's history. */
export const TIMEFRAMES = [
  { id: "5s", ms: 5_000 },
  { id: "15s", ms: 15_000 },
  { id: "1m", ms: 60_000 },
  { id: "5m", ms: 300_000 },
] as const;
export type TimeframeId = (typeof TIMEFRAMES)[number]["id"];

const token = (name: string, fallback: string) =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;

const priceDecimals = (n: number) =>
  n >= 1000 ? 1 : n >= 10 ? 2 : n >= 1 ? 4 : Math.min(8, Math.max(4, 3 - Math.floor(Math.log10(Math.max(n, 1e-8)))));

function formatPx(n: number) {
  if (!Number.isFinite(n)) return "—";
  if (n >= 1000) return n.toLocaleString("en-US", { maximumFractionDigits: 1 });
  if (n >= 10) return n.toFixed(2);
  if (n >= 1) return n.toFixed(4);
  return n.toPrecision(4);
}

function dollarsOf(atoms: bigint) {
  return Number(atoms) / 1_000_000;
}

type Line = {
  side: "long" | "short";
  entry: number;
  liq: number | null;
  stop: number | null;
  take: number | null;
};

function linesOf(trader: Trader, maintenanceBps: number): Line[] {
  const lots = trader.base_lots;
  const entryAtoms = BigInt(trader.entry_quote_per_lot || "0");
  if (!lots || entryAtoms <= 0n) return [];
  const liq = liquidationDollars(
    BigInt(trader.collateral || "0"),
    lots,
    entryAtoms,
    maintenanceBps,
  );
  return [
    {
      side: lots > 0 ? "long" : "short",
      entry: dollarsOf(entryAtoms),
      liq,
      stop: trader.stop_quote ? dollarsOf(BigInt(trader.stop_quote)) : null,
      take: trader.take_quote ? dollarsOf(BigInt(trader.take_quote)) : null,
    },
  ];
}

export function useDeskCandles(symbol: string, tf: TimeframeId, mark: number | null) {
  const long = tf === "1m" || tf === "5m";
  const [history, setHistory] = useState<Candle[]>([]);
  const [waiting, setWaiting] = useState(long);
  const [session, setSession] = useState<Candle[]>([]);
  const [note, setNote] = useState<string | null>(null);
  const [shown, setShown] = useState(tf);
  if (shown !== tf) {
    setShown(tf);
    setHistory([]);
    setWaiting(long);
    setNote(null);
  }

  useEffect(() => {
    if (!(mark && mark > 0)) return;
    noteMark(symbol, mark);
    setSession(sessionCandles(symbol).map((bar) => ({ ...bar })));
  }, [symbol, mark]);

  useEffect(() => {
    if (!long) {
      setWaiting(false);
      setNote(null);
      return;
    }
    let live = true;
    const load = (first: boolean) => {
      void phoenixHistory(symbol, tf as HistoryFrame)
        .then((rows) => {
          if (!live) return;
          setHistory(rows);
          setNote(null);
          setWaiting(false);
        })
        .catch(() => {
          if (!live) return;
          if (first) setHistory([]);
          setNote("History could not be loaded. This session is on the chart.");
          setWaiting(false);
        });
    };
    setWaiting(true);
    load(true);
    const timer = window.setInterval(() => load(false), 60_000);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [symbol, tf, long]);

  const candles = useMemo(() => {
    const ms = TIMEFRAMES.find((item) => item.id === tf)!.ms;
    const folded = foldCandles(session, ms);
    if (!long) return folded;
    if (waiting) return [];
    return continueHistory(folded, history);
  }, [session, history, tf, long, waiting]);

  const since = useMemo(() => {
    if (long && !note && history.length > 0) return null;
    const first = candles[0];
    if (!first) return note;
    const clock = new Intl.DateTimeFormat("en-GB", {
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).format(first.t);
    return note ?? `This session · since ${clock}`;
  }, [long, note, history.length, candles]);

  return { candles, since, waiting };
}

export function ChartToolbar({
  tf,
  onTf,
  last,
}: {
  tf: TimeframeId;
  onTf: (next: TimeframeId) => void;
  last: Candle | null;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-3 py-2">
      <div role="group" aria-label="Candle size" className="flex flex-wrap gap-1">
        {TIMEFRAMES.map((item) => (
          <button
            key={item.id}
            type="button"
            aria-pressed={tf === item.id}
            className={`inline-flex h-11 min-w-11 items-center justify-center rounded-lg border px-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink ${
              tf === item.id ? "border-ink font-semibold" : "border-line text-ink-muted"
            }`}
            onClick={() => onTf(item.id)}
          >
            {item.id}
          </button>
        ))}
      </div>
      {last ? (
        <p className="font-mono text-xs tabular-nums text-ink-muted" aria-label="The latest candle">
          O {formatPx(last.o)} · H {formatPx(last.h)} · L {formatPx(last.l)} · C{" "}
          <span className={last.c >= last.o ? "text-bid" : "text-ask"}>{formatPx(last.c)}</span>
        </p>
      ) : (
        <p className="font-mono text-xs text-ink-muted">Waiting for a print</p>
      )}
    </div>
  );
}

export function PriceChart({
  symbol,
  candles,
  lines,
  tf,
  label,
  note,
  waiting,
}: {
  symbol: string;
  candles: Candle[];
  lines: Line[];
  tf: TimeframeId;
  label: string;
  note?: string | null;
  waiting: boolean;
}) {
  const box = useRef<HTMLDivElement>(null);
  const chart = useRef<IChartApi | null>(null);
  const series = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const drawn = useRef<Array<ReturnType<ISeriesApi<"Candlestick">["createPriceLine"]>>>([]);

  useEffect(() => {
    const host = box.current;
    if (!host) return;
    host.replaceChildren();
    const created = createChart(host, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: token("--bg", "#0e0809") },
        textColor: token("--ink-muted", "#b9aea4"),
        fontFamily: token("--font-mono", "ui-monospace, monospace"),
        fontSize: 11,
      },
      grid: {
        vertLines: { color: token("--line", "rgba(246,239,230,0.12)") },
        horzLines: { color: token("--line", "rgba(246,239,230,0.12)") },
      },
      rightPriceScale: { borderColor: token("--line", "rgba(246,239,230,0.12)") },
      timeScale: {
        borderColor: token("--line", "rgba(246,239,230,0.12)"),
        timeVisible: true,
        secondsVisible: tf === "5s" || tf === "15s",
        minBarSpacing: 4,
        rightBarStaysOnScroll: true,
      },
      crosshair: {
        mode: 0,
        vertLine: { color: token("--gold", "#f2b13d"), labelBackgroundColor: "#2a1a1d" },
        horzLine: { color: token("--gold", "#f2b13d"), labelBackgroundColor: "#2a1a1d" },
      },
    });
    series.current = created.addSeries(CandlestickSeries, {
      upColor: token("--ok", "#3fb8a6"),
      downColor: token("--error", "#c46a86"),
      borderUpColor: token("--ok", "#3fb8a6"),
      borderDownColor: token("--error", "#c46a86"),
      wickUpColor: token("--ok", "#3fb8a6"),
      wickDownColor: token("--error", "#c46a86"),
    });
    chart.current = created;
    return () => {
      created.remove();
      host.replaceChildren();
      chart.current = null;
      series.current = null;
    };
  }, [tf, symbol]);

  const decimals = useRef<string | null>(null);
  const placed = useRef(false);
  const follow = useRef(true);
  const countRef = useRef(0);
  useEffect(() => {
    const bars = series.current;
    const live = chart.current;
    if (!bars || !live) return;
    const step = tf === "1m" || tf === "5m" ? TIMEFRAMES.find((item) => item.id === tf)!.ms : undefined;
    const data = chartBars(candles, step);
    const last = data.filter(isBar).at(-1)?.close;
    if (last) {
      const precision = priceDecimals(last);
      if (`${tf}:${precision}` !== decimals.current) {
        decimals.current = `${tf}:${precision}`;
        bars.applyOptions({ priceFormat: { type: "price", precision, minMove: 10 ** -precision } });
      }
    }
    const scale = live.timeScale();
    const width = box.current?.clientWidth ?? 0;
    const onScreen = Math.max(24, Math.floor((width || 720) / 9));
    const before = scale.getVisibleLogicalRange();
    const grew = data.length - countRef.current;
    countRef.current = data.length;
    if (placed.current && grew < 5 && before && before.to < data.length - 8) follow.current = false;
    bars.setData(
      data.map((row) =>
        isBar(row)
          ? { ...row, time: row.time as UTCTimestamp }
          : { time: row.time as UTCTimestamp },
      ),
    );
    if (!data.length || !follow.current || !width) return;
    const count = data.length;
    const barsOnly = data.filter(isBar);
    const first = barsOnly[Math.max(0, barsOnly.length - onScreen)];
    const lastBar = barsOnly[barsOnly.length - 1];
    const fit = count + 6 <= onScreen;
    requestAnimationFrame(() => {
      const current = chart.current;
      if (!current || !follow.current || !first || !lastBar) return;
      const next = current.timeScale();
      next.applyOptions({ barSpacing: 9, rightOffset: 6, fixLeftEdge: false });
      const prices = current.priceScale("right");
      prices.applyOptions({ autoScale: true, scaleMargins: { top: 0.08, bottom: 0.2 } });
      if (fit) next.fitContent();
      else {
        next.setVisibleRange({
          from: first.time as UTCTimestamp,
          to: (lastBar.time + 60) as UTCTimestamp,
        });
      }
      prices.applyOptions({ autoScale: false });
      prices.applyOptions({ autoScale: true });
      placed.current = true;
    });
  }, [candles, tf, symbol]);

  useEffect(() => {
    const bars = series.current;
    if (!bars) return;
    for (const line of drawn.current) bars.removePriceLine(line);
    drawn.current = [];
    const add = (price: number, color: string, lineStyle: LineStyle, title: string) => {
      drawn.current.push(
        bars.createPriceLine({ price, color, lineWidth: 1, lineStyle, axisLabelVisible: true, title }),
      );
    };
    for (const line of lines) {
      add(line.entry, token("--gold", "#f2b13d"), LineStyle.Solid, line.side === "long" ? "LONG" : "SHORT");
      if (line.liq) add(line.liq, token("--pending", "#8fa3b8"), LineStyle.LargeDashed, "LIQ");
      if (line.stop) add(line.stop, token("--error", "#c46a86"), LineStyle.Dashed, "SL");
      if (line.take) add(line.take, token("--ok", "#3fb8a6"), LineStyle.Dashed, "TP");
    }
  }, [lines, tf, symbol]);

  return (
    <div className="relative size-full">
      <div ref={box} role="img" aria-label={label} className="h-full min-h-[240px] w-full" />
      {waiting || candles.length === 0 ? (
        <div className="absolute inset-0 grid place-items-center bg-bg" role="status">
          <span className="marks-spin" aria-hidden />
          <span className="sr-only">Loading</span>
        </div>
      ) : note ? (
        <span className="label-mono pointer-events-none absolute top-2 left-3">{note}</span>
      ) : null}
    </div>
  );
}

const CHART_KEY = "marks-market.chartHeight";
const CHART_MIN = 240;
const CHART_MAX = 900;
const CHART_DEFAULT = 420;
const clampHeight = (n: number) => Math.round(Math.min(CHART_MAX, Math.max(CHART_MIN, n)));

export type ChartHeight = { height: number; set: (n: number) => void };

let heightFallback = CHART_DEFAULT;
const heightListeners = new Set<() => void>();
const onHeight = (fn: () => void) => {
  heightListeners.add(fn);
  return () => void heightListeners.delete(fn);
};
const savedHeight = () => {
  try {
    const value = Number(localStorage.getItem(CHART_KEY));
    return value ? clampHeight(value) : heightFallback;
  } catch {
    return heightFallback;
  }
};
const saveHeight = (n: number) => {
  heightFallback = clampHeight(n);
  try {
    localStorage.setItem(CHART_KEY, String(heightFallback));
  } catch {
    /* The height lasts until the page closes. */
  }
  heightListeners.forEach((fn) => fn());
};

export function useChartHeight(): ChartHeight {
  const height = useSyncExternalStore(onHeight, savedHeight, () => CHART_DEFAULT);
  return { height, set: saveHeight };
}

export function ChartHandle({ h }: { h: ChartHeight }) {
  const drag = useRef<{ y: number; from: number } | null>(null);
  return (
    <div
      role="separator"
      aria-orientation="horizontal"
      aria-label="Chart height. Drag, or use the arrow keys."
      aria-valuemin={CHART_MIN}
      aria-valuemax={CHART_MAX}
      aria-valuenow={h.height}
      tabIndex={0}
      className="flex h-11 cursor-row-resize touch-none items-center justify-center border-t border-line focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink"
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { y: event.clientY, from: h.height };
      }}
      onPointerMove={(event) => {
        if (drag.current) h.set(drag.current.from + event.clientY - drag.current.y);
      }}
      onPointerUp={() => {
        drag.current = null;
      }}
      onPointerCancel={() => {
        drag.current = null;
      }}
      onDoubleClick={() => h.set(CHART_DEFAULT)}
      onKeyDown={(event) => {
        if (event.key === "ArrowDown") h.set(h.height + 40);
        else if (event.key === "ArrowUp") h.set(h.height - 40);
        else return;
        event.preventDefault();
      }}
    >
      <span aria-hidden className="h-1 w-10 rounded-full bg-ink-muted" />
    </div>
  );
}

/** The desk chart: Phoenix candles, this session's prints, and the open position's entry and liquidation. */
export function DeskChart({
  symbol,
  mark,
  maintenanceBps,
  onReady,
}: {
  symbol: string;
  mark: number | null;
  maintenanceBps: number;
  /** The first candles have arrived, or the history read has finished. */
  onReady?: () => void;
}) {
  const { account, network } = useSession();
  const height = useChartHeight();
  const [tf, setTf] = useState<TimeframeId>("1m");
  const { candles, since, waiting } = useDeskCandles(symbol, tf, mark);
  const [lines, setLines] = useState<Line[]>([]);
  const told = useRef(false);

  useEffect(() => {
    if (told.current || waiting || !onReady) return;
    if (candles.length === 0 && !since) return;
    told.current = true;
    onReady();
  }, [waiting, candles.length, since, onReady]);

  useEffect(() => {
    if (!account) {
      setLines([]);
      return;
    }
    let live = true;
    const read = () => {
      void viewClient<Trader>(network, "get_trader", { symbol, account_id: account })
        .then((trader) => {
          if (live) setLines(linesOf(trader, maintenanceBps));
        })
        .catch(() => {
          if (live) setLines([]);
        });
    };
    read();
    window.addEventListener("marks-traded", read);
    return () => {
      live = false;
      window.removeEventListener("marks-traded", read);
    };
  }, [account, network, symbol, maintenanceBps]);

  return (
    <section className="overflow-hidden rounded-lg border border-line bg-bg" aria-label={`${symbol} chart`}>
      <ChartToolbar tf={tf} onTf={setTf} last={candles.at(-1) ?? null} />
      <div className="overflow-hidden" style={{ height: height.height }}>
        <PriceChart
          key={`${symbol}-${tf}`}
          symbol={symbol}
          candles={candles}
          lines={lines}
          tf={tf}
          label={`${symbol} price chart`}
          note={since}
          waiting={waiting}
        />
      </div>
      <ChartHandle h={height} />
    </section>
  );
}
