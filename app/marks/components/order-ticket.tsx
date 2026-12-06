import { DefinedTicket } from "@/marks/components/defined-risk";
import { useToast } from "@/marks/components/toast";
import {
  TICKET_FILL,
  takePendingFill,
  type TicketFill,
} from "@/marks/lib/agent-events";
import { notifyTraded } from "@/marks/lib/desk-live";
import { atomsFromDollars, money } from "@/marks/lib/format";
import { placeOrder } from "@/marks/lib/place-order";
import { viewClient, type Trader } from "@/marks/lib/rpc-client";
import { useSession } from "@/marks/lib/session";
import { explorerTx } from "@/marks/lib/v2";
import { useEffect, useId, useState } from "react";

const SHARES = [0.25, 0.5, 0.75, 1] as const;

export function OrderTicket({
  symbol,
  markTicks,
  tickSize,
  side,
  maintenanceBps,
  initialBps,
  onSide,
}: {
  symbol: string;
  markTicks: number;
  tickSize: string;
  side: "bid" | "ask";
  maintenanceBps: number;
  initialBps: number;
  onSide: (side: "bid" | "ask") => void;
}) {
  const { account, network, openDialog, send, sendMany } = useSession();
  const toast = useToast();
  const [amount, setAmount] = useState("1000");
  const [stop, setStop] = useState("");
  const [take, setTake] = useState("");
  const [leverage, setLeverage] = useState(() =>
    Math.min(5, maxLeverage(initialBps)),
  );
  const [balance, setBalance] = useState<bigint | null>(null);
  const [mode, setMode] = useState<"perp" | "defined">("perp");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const amountId = useId();
  const errorId = useId();
  const long = side === "bid";
  const cap = maxLeverage(initialBps);
  const lev = Math.min(Math.max(1, leverage), cap);
  const mark =
    markTicks > 0
      ? Number(BigInt(markTicks) * BigInt(tickSize)) / 1_000_000
      : 0;
  const valueAtoms = atomsFromDollars(amount);
  const value = valueAtoms === null ? 0 : Number(valueAtoms) / 1_000_000;
  const contracts = mark > 0 && value > 0 ? value / mark : 0;
  const marginAtoms =
    valueAtoms && lev > 0 ? valueAtoms / BigInt(lev) : BigInt(0);
  const mm = maintenanceBps / 10_000;
  const liq =
    mark > 0 && value > 0
      ? long
        ? mark * (1 - 1 / lev + mm)
        : mark * (1 + 1 / lev - mm)
      : null;
  const unit = symbol.replace(/-PERP$/, "");
  const spendable = balance === null ? null : Number(balance) / 1_000_000;
  const maxValue = spendable === null ? null : Math.max(0, spendable * lev);
  const over =
    balance !== null && marginAtoms > balance
      ? `That margin is above your Marks balance of ${money(balance)}.`
      : "";
  const room = riskRoom(value, lev, mm);
  const stopDollars = dollarsOf(stop);
  const takeDollars = dollarsOf(take);
  const stopPrice = triggerPrice(mark, value, stopDollars, long, "stop");
  const takePrice = triggerPrice(mark, value, takeDollars, long, "take");

  useEffect(() => {
    setLeverage((current) => Math.min(Math.max(1, current), cap));
  }, [cap]);

  useEffect(() => {
    if (!account) {
      setBalance(null);
      return;
    }
    let stopped = false;
    const pull = () => {
      void viewClient<Trader>(network, "get_trader", {
        symbol,
        account_id: account,
      })
        .then((trader) => {
          if (!stopped) setBalance(BigInt(trader.unallocated || "0"));
        })
        .catch(() => {
          if (!stopped) setBalance(null);
        });
    };
    pull();
    window.addEventListener("marks-traded", pull);
    return () => {
      stopped = true;
      window.removeEventListener("marks-traded", pull);
    };
  }, [account, network, symbol]);

  useEffect(() => {
    const apply = (next: TicketFill) => {
      takePendingFill(symbol);
      onSide(next.side);
      if (next.amount) setAmount(next.amount);
      setError("");
    };
    const waiting = takePendingFill(symbol);
    if (waiting) apply(waiting);
    const fill = (event: Event) => {
      const next = (event as CustomEvent<TicketFill>).detail;
      if (next.symbol === symbol) apply(next);
    };
    window.addEventListener(TICKET_FILL, fill);
    return () => window.removeEventListener(TICKET_FILL, fill);
  }, [symbol, onSide]);

  return (
    <section
      className="rounded-lg border border-border bg-card p-4"
      aria-label="Order ticket"
    >
      <div className="mb-4 grid grid-cols-2 gap-2 rounded-md bg-muted p-1" role="group" aria-label="Ticket">
        {(
          [
            ["perp", "Perp"],
            ["defined", "Defined risk"],
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            type="button"
            className={`h-11 rounded-md text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold ${mode === value ? "bg-card text-foreground" : "text-ink-muted"}`}
            aria-pressed={mode === value}
            onClick={() => setMode(value)}
          >
            {label}
          </button>
        ))}
      </div>
      {mode === "defined" ? (
        <DefinedTicket symbol={symbol} markTicks={markTicks} tickSize={tickSize} />
      ) : null}
      {mode === "perp" ? (
      <>
      <fieldset>
        <legend className="sr-only">Side</legend>
        <div className="grid grid-cols-2 gap-2 rounded-md bg-muted p-1">
          <button
            type="button"
            className={`h-11 rounded-md text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold ${long ? "bg-bid text-bid-foreground" : "text-ink-muted"}`}
            aria-pressed={long}
            onClick={() => onSide("bid")}
          >
            Long
          </button>
          <button
            type="button"
            className={`h-11 rounded-md text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold ${long ? "text-ink-muted" : "bg-ask text-ask-foreground"}`}
            aria-pressed={!long}
            onClick={() => onSide("ask")}
          >
            Short
          </button>
        </div>
      </fieldset>
      <form
        className="mt-4 space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          const next = atomsFromDollars(amount);
          const nextValue = next === null ? 0 : Number(next) / 1_000_000;
          if (!mark || markTicks <= 0) {
            setError("The price is still loading.");
            return;
          }
          if (next === null || nextValue < 1 || contracts <= 0) {
            setError("Enter an amount of at least $1.");
            document.getElementById(amountId)?.focus();
            return;
          }
          if (balance !== null && next / BigInt(lev) > balance) {
            setError(
              `That margin is above your Marks balance of ${money(balance)}.`,
            );
            document.getElementById(amountId)?.focus();
            return;
          }
          const bounds = riskRoom(nextValue, lev, mm);
          const nextStop = dollarsOf(stop);
          const nextTake = dollarsOf(take);
          if (stop.trim() && nextStop === null) {
            setError("Enter the stop as a dollar loss, or leave it blank.");
            document.getElementById(`${amountId}-stop`)?.focus();
            return;
          }
          if (take.trim() && nextTake === null) {
            setError("Enter the take profit as a dollar gain, or leave it blank.");
            document.getElementById(`${amountId}-take`)?.focus();
            return;
          }
          if (nextStop && nextStop > bounds.stop) {
            setError(
              bounds.stop >= 1
                ? `A stop can be at most ${usd(bounds.stop)}, before liquidation.`
                : "This leverage leaves no room for a stop before liquidation.",
            );
            document.getElementById(`${amountId}-stop`)?.focus();
            return;
          }
          if (nextTake && nextTake > bounds.take) {
            setError(`A take profit can be at most ${usd(bounds.take)}.`);
            document.getElementById(`${amountId}-take`)?.focus();
            return;
          }
          if (!account) {
            openDialog();
            return;
          }
          setError("");
          setBusy(true);
          void placeOrder({
            account,
            network,
            intent: {
              symbol,
              side,
              kind: "immediate_or_cancel",
              ticks: BigInt(markTicks),
              contracts: nextValue / mark,
              leverage: lev,
              stop: nextStop ?? 0,
              take: nextTake ?? 0,
            },
            send,
            sendMany,
            onRefresh: () =>
              toast.info(
                "This price is over an hour old. Approve the refresh, then approve the order.",
              ),
          })
            .then(({ tx }) => {
              notifyTraded();
              const filled = `${long ? "Long" : "Short"} ${symbol} · ${usd(nextValue)} at ${lev}×`;
              if (tx) {
                toast.success(filled, {
                  href: explorerTx(tx),
                  label: "View the transaction",
                });
              } else toast.success(filled);
            })
            .catch((caught) =>
              toast.error(
                caught instanceof Error ? caught.message : "The order failed",
              ),
            )
            .finally(() => setBusy(false));
        }}
      >
        <div>
          <div className="mb-2 flex items-baseline justify-between gap-3">
            <label htmlFor={amountId} className="label-mono">
              Amount
            </label>
            <span className="font-mono text-xs text-ink-muted">
              {maxValue === null
                ? "Market order"
                : `Max ${usd(Math.floor(maxValue))}`}
            </span>
          </div>
          <input
            id={amountId}
            className="field font-mono"
            inputMode="decimal"
            autoComplete="off"
            spellCheck={false}
            placeholder="1000"
            value={amount}
            aria-invalid={error || over ? true : undefined}
            aria-describedby={errorId}
            onChange={(event) => {
              setAmount(event.target.value);
              if (error) setError("");
            }}
          />
          <p id={errorId} className="mt-2 text-xs text-ink-muted" role="status">
            {error || over ? (
              <span className="text-error">{error || over}</span>
            ) : contracts > 0 ? (
              `About ${qty(contracts)} ${unit}. Margin ${money(marginAtoms)}.`
            ) : (
              "The dollar size of the position."
            )}
          </p>
          <div className="mt-2 grid grid-cols-4 gap-2">
            {SHARES.map((share) => (
              <button
                key={share}
                type="button"
                className="btn-line min-h-11 px-2 text-sm"
                disabled={!maxValue || maxValue < 1}
                aria-pressed={
                  maxValue !== null &&
                  maxValue >= 1 &&
                  Math.abs(value - maxValue * share) < 0.5
                }
                onClick={() => {
                  if (!maxValue) return;
                  setAmount(String(Math.floor(maxValue * share)));
                  setError("");
                }}
              >
                {share === 1 ? "Max" : `${share * 100}%`}
              </button>
            ))}
          </div>
        </div>
        <div>
          <div className="mb-1 flex items-baseline justify-between gap-3">
            <label htmlFor={`${amountId}-lev`} className="label-mono">
              Leverage
            </label>
            <span className="font-mono text-xs text-ink-muted">
              1–{cap}×
            </span>
          </div>
          <div className="flex items-center gap-3">
            <input
              id={`${amountId}-lev`}
              className="lev-range"
              type="range"
              min={1}
              max={cap}
              step={1}
              value={lev}
              aria-valuemin={1}
              aria-valuemax={cap}
              aria-valuenow={lev}
              aria-valuetext={`${lev} times`}
              onChange={(event) => setLeverage(Number(event.target.value))}
            />
            <output className="w-12 text-right font-mono text-sm" htmlFor={`${amountId}-lev`}>
              {lev}×
            </output>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <RiskField
            id={`${amountId}-stop`}
            label="Stop loss"
            value={stop}
            onChange={setStop}
            hint={
              stopPrice
                ? `At ${usdCents(stopPrice)}`
                : room.stop >= 1
                  ? `Off · max ${usd(room.stop)}`
                  : "Off"
            }
          />
          <RiskField
            id={`${amountId}-take`}
            label="Take profit"
            value={take}
            onChange={setTake}
            hint={
              takePrice
                ? `At ${usdCents(takePrice)}`
                : room.take >= 1
                  ? `Off · max ${usd(room.take)}`
                  : "Off"
            }
          />
        </div>
        <button
          type="submit"
          disabled={busy || Boolean(over)}
          aria-busy={busy}
          className={`h-11 w-full rounded-md text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold disabled:opacity-50 ${long ? "bg-bid text-bid-foreground" : "bg-ask text-ask-foreground"}`}
        >
          {busy
            ? "Submitting"
            : account
              ? `${long ? "Long" : "Short"}${value >= 1 ? ` ${usd(value)}` : ""} · ${lev}×`
              : "Sign in"}
        </button>
        <dl className="grid grid-cols-3 gap-3 text-sm">
          <div>
            <dt className="label-mono">Margin</dt>
            <dd className="mt-1 font-mono">{money(marginAtoms)}</dd>
          </div>
          <div>
            <dt className="label-mono">Size</dt>
            <dd className="mt-1 font-mono">
              {contracts > 0 ? qty(contracts) : "—"}
            </dd>
          </div>
          <div>
            <dt className="label-mono">Liq. price</dt>
            <dd className="mt-1 font-mono">
              {liq && liq > 0 ? usdCents(liq) : "—"}
            </dd>
          </div>
        </dl>
      </form>
      </>
      ) : null}
    </section>
  );
}

function RiskField({
  id,
  label,
  value,
  onChange,
  hint,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  hint: string;
}) {
  return (
    <div>
      <label htmlFor={id} className="label-mono mb-2 block">
        {label}
      </label>
      <input
        id={id}
        className="field font-mono"
        inputMode="decimal"
        autoComplete="off"
        spellCheck={false}
        placeholder="Off"
        value={value}
        aria-describedby={`${id}-hint`}
        onChange={(event) => onChange(event.target.value)}
      />
      <p id={`${id}-hint`} className="mt-2 text-xs text-ink-muted">
        {hint}
      </p>
    </div>
  );
}

function dollarsOf(text: string) {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  const atoms = atomsFromDollars(trimmed);
  if (atoms === null) return null;
  if (atoms <= BigInt(0)) return 0;
  return Number(atoms) / 1_000_000;
}

function riskRoom(value: number, leverage: number, maintenance: number) {
  if (!(value > 0) || !(leverage > 0)) return { stop: 0, take: 0 };
  const beforeLiq = value * (1 / leverage - maintenance) * 0.98;
  return {
    stop: Math.max(0, Math.floor(Math.min(beforeLiq, value * 0.5))),
    take: Math.max(0, Math.floor(Math.min((value / leverage) * 2, value * 2))),
  };
}

function triggerPrice(
  mark: number,
  value: number,
  dollars: number | null,
  long: boolean,
  kind: "stop" | "take",
) {
  if (!mark || !value || !dollars || dollars <= 0) return null;
  const move = dollars / value;
  if (kind === "stop") return long ? mark * (1 - move) : mark * (1 + move);
  return long ? mark * (1 + move) : mark * (1 - move);
}

function maxLeverage(initialBps: number) {
  if (initialBps <= 0) return 1;
  return Math.max(1, Math.min(100, Math.floor(10_000 / initialBps)));
}

function qty(value: number) {
  if (value >= 100) return value.toFixed(1);
  if (value >= 1) return value.toFixed(3);
  return value.toFixed(4);
}

function usd(value: number) {
  return `$${Math.round(value).toLocaleString("en-US")}`;
}

function usdCents(value: number) {
  return `$${value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
