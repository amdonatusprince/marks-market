"use client";

import { useToast } from "@/marks/components/toast";
import { Stat } from "@/marks/components/v2-ui";
import { atomsFromDollars, grouped, money, signedMoney } from "@/marks/lib/format";
import { readDefined, type DefinedOffer, type DefinedPosition } from "@/marks/lib/ledger";
import {
  optionBreakEven,
  optionLeverage,
  optionNotional,
  optionPayoff,
  optionWidth,
} from "@/marks/lib/option-math";
import { useSession } from "@/marks/lib/session";
import { explorerTx } from "@/marks/lib/v2";
import { useEffect, useId, useState } from "react";

const DAYS = [1, 7, 30, 90] as const;

function dollarsText(atoms: bigint) {
  const whole = atoms / 1_000_000n;
  const frac = (atoms % 1_000_000n).toString().padStart(6, "0").slice(0, 2);
  return `${whole}.${frac}`;
}

function contractsOf(text: string) {
  const value = Number(text);
  if (!Number.isFinite(value) || value <= 0) return null;
  const micro = BigInt(Math.round(value * 1_000_000));
  return micro > 0n ? micro : null;
}

function when(seconds: number) {
  return new Date(seconds * 1000).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export function DefinedTicket({
  symbol,
  markTicks,
  tickSize,
}: {
  symbol: string;
  markTicks: number;
  tickSize: string;
}) {
  const { account, openDialog, send } = useSession();
  const toast = useToast();
  const [kind, setKind] = useState<"call" | "put">("call");
  const [side, setSide] = useState<"buy" | "write">("buy");
  const [strike, setStrike] = useState("");
  const [cap, setCap] = useState("");
  const [contracts, setContracts] = useState("1");
  const [premium, setPremium] = useState("");
  const [days, setDays] = useState<(typeof DAYS)[number]>(7);
  const [seeded, setSeeded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const strikeId = useId();
  const capId = useId();
  const sizeId = useId();
  const premiumId = useId();
  const errorId = useId();
  const markAtoms = markTicks > 0 ? BigInt(markTicks) * BigInt(tickSize || "0") : 0n;
  const call = kind === "call";
  const strikeAtoms = atomsFromDollars(strike);
  const capAtoms = atomsFromDollars(cap);
  const premiumAtoms = atomsFromDollars(premium);
  const micro = contractsOf(contracts);
  const width =
    strikeAtoms !== null && capAtoms !== null ? optionWidth(call, strikeAtoms, capAtoms) : null;
  const premiumOk =
    premiumAtoms !== null && width !== null && premiumAtoms > 0n && premiumAtoms <= width;
  const pay =
    premiumOk && premiumAtoms && micro ? optionNotional(premiumAtoms, micro) : null;
  const lock = width && micro ? optionNotional(width, micro) : null;
  const due = side === "buy" ? pay : lock;
  const leverage = width && premiumAtoms && premiumOk ? optionLeverage(width, premiumAtoms) : null;
  const even =
    strikeAtoms && premiumAtoms && premiumOk
      ? optionBreakEven(call, strikeAtoms, premiumAtoms)
      : null;

  useEffect(() => {
    if (seeded || markAtoms <= 0n) return;
    setStrike(dollarsText(markAtoms));
    setCap(dollarsText((markAtoms * 11n) / 10n));
    setPremium(dollarsText(markAtoms / 100n > 1_000_000n ? markAtoms / 100n : 1_000_000n));
    setSeeded(true);
  }, [seeded, markAtoms]);

  function pickKind(next: "call" | "put") {
    setKind(next);
    setError("");
    if (!strikeAtoms || strikeAtoms <= 0n) return;
    setCap(dollarsText(next === "call" ? (strikeAtoms * 11n) / 10n : (strikeAtoms * 9n) / 10n));
  }

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (markAtoms <= 0n) {
          setError("The price is still loading.");
          return;
        }
        if (!strikeAtoms || !capAtoms || !width) {
          setError(call ? "The cap has to be above the strike." : "The cap has to be below the strike.");
          document.getElementById(capId)?.focus();
          return;
        }
        if (!premiumAtoms || !premiumOk || !pay || !lock || !micro) {
          setError(`Enter a premium from $0.01 to ${money(width)} per contract, and a size.`);
          document.getElementById(premiumId)?.focus();
          return;
        }
        if (!account) {
          openDialog();
          return;
        }
        setError("");
        setBusy(true);
        const summary =
          side === "buy"
            ? `Bid ${money(pay)} for ${contracts} ${call ? "call" : "put"}${contracts === "1" ? "" : "s"}`
            : `Offered to write ${contracts} ${call ? "call" : "put"}${contracts === "1" ? "" : "s"}, locking ${money(lock)}`;
        void send("ledger_offer", {
          symbol,
          kind,
          side,
          strike: strikeAtoms.toString(),
          cap: capAtoms.toString(),
          expiry_days: days,
          micro: micro.toString(),
          premium: premiumAtoms.toString(),
        })
          .then((tx) => {
            toast.success(summary, { href: explorerTx(tx), label: "View the transaction" });
          })
          .catch((caught) => {
            const message = caught instanceof Error ? caught.message : "The offer failed";
            setError(message);
            toast.error(message);
          })
          .finally(() => setBusy(false));
      }}
    >
      <div className="grid grid-cols-2 gap-2 rounded-md bg-muted p-1">
        {(
          [
            ["call", "Call"],
            ["put", "Put"],
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            type="button"
            className={`h-11 rounded-md text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold ${kind === value ? "bg-card text-foreground" : "text-ink-muted"}`}
            aria-pressed={kind === value}
            onClick={() => pickKind(value)}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="grid grid-cols-2 gap-2 rounded-md bg-muted p-1">
        {(
          [
            ["buy", "Buy"],
            ["write", "Write"],
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            type="button"
            className={`h-11 rounded-md text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold ${side === value ? (value === "buy" ? "bg-bid text-bid-foreground" : "bg-ask text-ask-foreground") : "text-ink-muted"}`}
            aria-pressed={side === value}
            onClick={() => {
              setSide(value);
              setError("");
            }}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="grid grid-cols-2 gap-3">
        <label className="block" htmlFor={strikeId}>
          <span className="label-mono">Strike</span>
          <input
            id={strikeId}
            className="field mt-1 font-mono"
            inputMode="decimal"
            autoComplete="off"
            value={strike}
            onChange={(event) => {
              setStrike(event.target.value);
              setError("");
            }}
          />
        </label>
        <label className="block" htmlFor={capId}>
          <span className="label-mono">{call ? "Cap" : "Floor"}</span>
          <input
            id={capId}
            className="field mt-1 font-mono"
            inputMode="decimal"
            autoComplete="off"
            value={cap}
            aria-invalid={error ? true : undefined}
            aria-describedby={errorId}
            onChange={(event) => {
              setCap(event.target.value);
              setError("");
            }}
          />
        </label>
      </div>
      <label className="block" htmlFor={sizeId}>
        <span className="label-mono">Contracts</span>
        <input
          id={sizeId}
          className="field mt-1 font-mono"
          inputMode="decimal"
          autoComplete="off"
          value={contracts}
          onChange={(event) => {
            setContracts(event.target.value);
            setError("");
          }}
        />
      </label>
      <label className="block" htmlFor={premiumId}>
        <span className="label-mono">Premium per contract</span>
        <input
          id={premiumId}
          className="field mt-1 font-mono"
          inputMode="decimal"
          autoComplete="off"
          placeholder="1.00"
          value={premium}
          onChange={(event) => {
            setPremium(event.target.value);
            setError("");
          }}
        />
      </label>
      <div>
        <p className="label-mono mb-2">Expiry</p>
        <div className="grid grid-cols-4 gap-2" role="group" aria-label="Expiry">
          {DAYS.map((option) => (
            <button
              key={option}
              type="button"
              className="btn-line min-h-11 px-2 text-sm"
              aria-pressed={days === option}
              onClick={() => setDays(option)}
            >
              {option}d
            </button>
          ))}
        </div>
      </div>
      <dl className="grid grid-cols-2 gap-3 text-sm">
        <Stat label={side === "buy" ? "You pay now" : "You lock now"} value={due ? money(due) : "—"} />
        <Stat
          label="Most you can lose"
          value={side === "buy" ? (pay ? money(pay) : "—") : pay && lock ? money(lock - pay) : "—"}
        />
        <Stat
          label="Most you can make"
          value={side === "buy" ? (pay && lock ? money(lock - pay) : "—") : pay ? money(pay) : "—"}
        />
        <Stat label="Break-even" value={even ? money(even) : "—"} />
      </dl>
      <p id={errorId} className="text-xs text-ink-muted" role="status">
        {error ? (
          <span className="text-error">{error}</span>
        ) : leverage ? (
          `${leverage.toFixed(1)}× against the premium. Pay once. The most a buyer can lose is the premium, and there is no liquidation.`
        ) : (
          "Pay once, pick the expiry, and the premium is the whole risk."
        )}
      </p>
      <button type="submit" className="btn-gold w-full" disabled={busy}>
        {busy ? "Posting" : !account ? "Sign in to post" : side === "buy" ? "Post a bid" : "Post an offer to write"}
      </button>
    </form>
  );
}

export function DefinedBoard({
  symbol,
  markTicks,
  tickSize,
}: {
  symbol: string;
  markTicks: number;
  tickSize: string;
}) {
  const { account, send } = useSession();
  const toast = useToast();
  const [offers, setOffers] = useState<DefinedOffer[] | null>(null);
  const [positions, setPositions] = useState<DefinedPosition[] | null>(null);
  const [busy, setBusy] = useState("");
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  const markAtoms = markTicks > 0 ? BigInt(markTicks) * BigInt(tickSize || "0") : 0n;

  useEffect(() => {
    if (!account) {
      setOffers(null);
      setPositions(null);
      return;
    }
    let cancelled = false;
    const pull = () => {
      void readDefined(account).then((next) => {
        if (cancelled) return;
        setOffers(next.offers.filter((offer) => offer.symbol === symbol));
        setPositions(next.positions.filter((position) => position.symbol === symbol));
        setNow(Math.floor(Date.now() / 1000));
      });
    };
    pull();
    window.addEventListener("marks-traded", pull);
    return () => {
      cancelled = true;
      window.removeEventListener("marks-traded", pull);
    };
  }, [account, symbol]);

  function run(id: string, method: string, args: object, done: string) {
    setBusy(id + method);
    void send(method, args)
      .then((tx) => toast.success(done, { href: explorerTx(tx), label: "View the transaction" }))
      .catch((caught) => toast.error(caught instanceof Error ? caught.message : "The option failed"))
      .finally(() => setBusy(""));
  }

  if (!account) return null;
  if (!offers || !positions) return <p className="text-sm text-ink-muted">Loading options.</p>;

  return (
    <div className="space-y-4">
      {positions.length === 0 ? (
        <p className="text-sm text-ink-muted">No defined-risk position on {symbol}.</p>
      ) : (
        positions.map((position) => {
          const call = position.kind === "call";
          const payoff =
            markAtoms > 0n
              ? optionPayoff(call, markAtoms, BigInt(position.strike), BigInt(position.cap), BigInt(position.micro))
              : null;
          const cash = BigInt(position.cash);
          const receipt = payoff === null ? null : position.role === "buyer" ? payoff : cash - payoff;
          const profit = payoff === null || position.role !== "buyer" ? null : payoff - cash;
          const expired = now >= position.expiry;
          return (
            <article key={position.offerId} className="space-y-3 rounded-md border border-border p-3">
              <p className="text-sm">
                {position.role === "buyer" ? "Long" : "Short"} {position.kind}{" "}
                {grouped(Number(position.micro) / 1_000_000)} · strike {money(position.strike)} to{" "}
                {money(position.cap)}
              </p>
              <dl className="grid grid-cols-2 gap-3 text-sm">
                <Stat
                  label={position.role === "buyer" ? "Premium paid" : "Width locked"}
                  value={money(position.cash)}
                />
                <Stat
                  label={position.role === "buyer" ? "Open profit" : "Returned if settled now"}
                  value={
                    position.role === "buyer"
                      ? profit === null
                        ? "—"
                        : signedMoney(profit)
                      : receipt === null
                        ? "—"
                        : money(receipt)
                  }
                />
              </dl>
              <p className="text-xs text-ink-muted">
                {expired ? "Ready to settle." : `Settles after ${when(position.expiry)}.`} The most you could lose was paid at the open.
              </p>
              <button
                type="button"
                className="btn-gold w-full"
                disabled={!expired || busy !== ""}
                onClick={() =>
                  run(position.offerId, "ledger_settle_option", {
                    offer_id: position.offerId,
                    symbol: position.symbol,
                    ticks: markTicks,
                  }, "Option settled")
                }
              >
                {busy === position.offerId + "ledger_settle_option" ? "Settling" : "Settle"}
              </button>
            </article>
          );
        })
      )}
      <div className="space-y-2">
        <h3 className="label-mono">Open offers</h3>
        {offers.length === 0 ? (
          <p className="text-sm text-ink-muted">No offers on this market.</p>
        ) : (
          offers.map((offer) => {
            const mine = offer.maker === account;
            const action = mine ? "ledger_cancel_offer" : "ledger_take";
            return (
              <div key={offer.id} className="flex items-center justify-between gap-3 text-sm">
                <p>
                  {offer.side === "buy" ? "Bid" : "Write"} {offer.kind} {grouped(Number(offer.micro) / 1_000_000)} at{" "}
                  {money(offer.premium)} · {mine ? "yours" : "open"}
                </p>
                <button
                  type="button"
                  className="btn-line min-h-11 px-3 text-sm"
                  disabled={busy !== ""}
                  onClick={() =>
                    run(
                      offer.id,
                      action,
                      { offer_id: offer.id },
                      mine ? "Offer cancelled" : "Offer taken",
                    )
                  }
                >
                  {busy === offer.id + action ? "Sending" : mine ? "Cancel" : "Take"}
                </button>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
