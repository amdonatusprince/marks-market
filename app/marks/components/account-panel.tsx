import { DefinedBoard } from "@/marks/components/defined-risk";
import { useNotify, useToast } from "@/marks/components/toast";
import { Spinner } from "@/marks/components/v2-ui";
import { grouped, money, positionPnl, signedMoney } from "@/marks/lib/format";
import Link from "@/marks/components/link";
import { cancelOrder } from "@/marks/lib/desk-writes";
import { notifyTraded } from "@/marks/lib/desk-live";
import { closePosition } from "@/marks/lib/place-order";
import { explorerTx } from "@/marks/lib/v2";
import { useSession, type ContractCall } from "@/marks/lib/session";
import type { Network } from "@/marks/lib/network";
import { viewClient, type Trader } from "@/marks/lib/rpc-client";
import { useEffect, useId, useState } from "react";

const control =
  "h-11 w-full rounded-md border border-border bg-background px-3 font-mono focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card";

export function AccountPanel({
  symbol,
  markTicks,
  tickSize,
}: {
  symbol: string;
  markTicks: number;
  tickSize: string;
}) {
  const { account, network, openDialog, send, sendMany } = useSession();
  const [tab, setTab] = useState<"position" | "orders" | "options">("position");
  const [trader, setTrader] = useState<Trader | null>(null);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  useNotify(error);

  useEffect(() => {
    const refresh = () => setRevision((value) => value + 1);
    window.addEventListener("marks-traded", refresh);
    return () => window.removeEventListener("marks-traded", refresh);
  }, []);

  useEffect(() => {
    if (!account) {
      setTrader(null);
      setError("");
      return;
    }
    setError("");
    let cancelled = false;
    void viewClient<Trader>(network, "get_trader", {
      symbol,
      account_id: account,
    })
      .then((next) => {
        if (!cancelled) {
          setTrader(next);
          setError("");
        }
      })
      .catch((caught) => {
        if (!cancelled)
          setError(
            caught instanceof Error
              ? caught.message
              : "Could not read the account",
          );
      });
    return () => {
      cancelled = true;
    };
  }, [account, network, symbol, revision]);

  return (
    <section className="shrink-0 rounded-lg border border-border bg-card">
      <div
        className="flex gap-1 border-b border-border px-2"
        role="tablist"
        aria-label="Account"
      >
        {(
          [
            ["position", "Position"],
            ["orders", "Orders"],
            ["options", "Options"],
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            type="button"
            role="tab"
            aria-selected={tab === value}
            className={`h-11 px-3 text-sm focus-visible:ring-2 focus-visible:ring-ring ${tab === value ? "border-b-2 border-primary font-medium" : "text-muted-foreground"}`}
            onClick={() => setTab(value)}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="p-4">
        {!account ? (
          <button
            type="button"
            className="text-sm text-primary underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-ring"
            onClick={openDialog}
          >
            Sign in to view open positions
          </button>
        ) : tab === "position" ? (
          <Position
            trader={trader}
            error={error}
            symbol={symbol}
            markTicks={markTicks}
            tickSize={tickSize}
          />
        ) : tab === "options" ? (
          <DefinedBoard symbol={symbol} markTicks={markTicks} tickSize={tickSize} />
        ) : (
          <Orders
            trader={trader}
            symbol={symbol}
            account={account}
            network={network}
            send={send}
            sendMany={sendMany}
            markTicks={markTicks}
            tickSize={tickSize}
          />
        )}
      </div>
    </section>
  );
}

function Position({
  trader,
  error,
  symbol,
  markTicks,
  tickSize,
}: {
  trader: Trader | null;
  error: string;
  symbol: string;
  markTicks: number;
  tickSize: string;
}) {
  if (error)
    return (
      <p className="text-sm text-ink-muted">
        The position could not be loaded.
      </p>
    );
  if (!trader) return <Spinner />;
  const side =
    trader.base_lots > 0 ? "Long" : trader.base_lots < 0 ? "Short" : "Flat";
  return (
    <div className="space-y-4">
      <dl className="grid grid-cols-2 gap-3 text-sm">
        <Stat
          label="Position"
          value={`${side} ${grouped(Math.abs(trader.base_lots))}`}
        />
        <Stat label="Collateral" value={money(trader.collateral)} />
        <Stat label="Free" value={money(trader.free_collateral)} />
        <Stat label="Marks balance" value={money(trader.unallocated)} />
        <Stat
          label="Entry"
          value={
            trader.base_lots !== 0 && trader.entry_quote_per_lot
              ? money(trader.entry_quote_per_lot)
              : "None"
          }
        />
        <Stat label="Debt" value={money(trader.debt ?? "0")} />
        <Profit lots={trader.base_lots} entry={trader.entry_quote_per_lot} markTicks={markTicks} tickSize={tickSize} />
        <Stat
          label="Liquidation"
          value={
            trader.liquidation_quote_per_lot
              ? money(trader.liquidation_quote_per_lot)
              : "None"
          }
        />
        {trader.base_lots !== 0 ? (
          <>
            <Stat
              label="Stop"
              value={trader.stop_quote ? money(trader.stop_quote) : "Off"}
            />
            <Stat
              label="Take profit"
              value={trader.take_quote ? money(trader.take_quote) : "Off"}
            />
          </>
        ) : null}
      </dl>
      {trader.base_lots !== 0 && trader.liquidation_quote_per_lot ? (
        <p className="text-xs text-muted-foreground">
          The position closes if the price reaches{" "}
          {money(trader.liquidation_quote_per_lot)}.
        </p>
      ) : null}
      {trader.gift_id !== null && trader.gift_id !== undefined ? (
        <p className="text-xs text-gold">
          This position is held for gift {trader.gift_id} until it is claimed or
          refunded.
        </p>
      ) : null}
      <Link
        className="btn-line w-full text-sm"
        href={`/borrow?symbol=${symbol}`}
      >
        Borrow against this position, up to {money(trader.borrow_limit ?? "0")}
      </Link>
    </div>
  );
}

const CLOSE_PRESETS = [10, 50, 100] as const;

function Orders({
  trader,
  symbol,
  account,
  network,
  send,
  sendMany,
  markTicks,
  tickSize,
}: {
  trader: Trader | null;
  symbol: string;
  account: string;
  network: Network;
  send: (method: string, args: object) => Promise<string>;
  sendMany: (calls: ContractCall[]) => Promise<string>;
  markTicks: number;
  tickSize: string;
}) {
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const [share, setShare] = useState("");
  const shareId = useId();
  if (!trader) return <Spinner />;
  const resting = trader.orders ?? [];
  if (resting.length === 0 && trader.base_lots === 0) {
    return (
      <p className="text-sm text-ink-muted" role="status">
        No open orders.
      </p>
    );
  }
  const side = trader.base_lots > 0 ? "Long" : "Short";
  const gifted = trader.gift_id !== null && trader.gift_id !== undefined;
  const close = (percent: number, key: string) => {
    if (!account || busy) return;
    if (!(percent > 0) || percent > 100) {
      toast.error("Enter a share from 1 to 100.");
      return;
    }
    setBusy(key);
    void closePosition({
      account,
      network,
      symbol,
      fraction: percent / 100,
      send,
      sendMany,
      onRefresh: () =>
        toast.info("This price is over an hour old. Approve the refresh, then approve the close."),
    })
      .then(({ tx, contracts }) => {
        notifyTraded();
        const title = `Closed ${percent}% · ${side.toLowerCase()} ${grouped(contracts)} ${symbol}`;
        if (tx) {
          toast.success(title, { href: explorerTx(tx), label: "View the transaction" });
        } else toast.success(title);
      })
      .catch((caught) =>
        toast.error(caught instanceof Error ? caught.message : "The close failed"),
      )
      .finally(() => setBusy(null));
  };
  return (
    <div className="space-y-3">
      {trader.base_lots !== 0 ? (
        <div className="space-y-3">
          <p className="text-sm" role="status">
            <span className="font-mono">
              {side} {grouped(Math.abs(trader.base_lots))}
            </span>
            {trader.entry_quote_per_lot
              ? ` filled at ${money(trader.entry_quote_per_lot)}`
              : " filled"}
            {` on ${symbol}. `}
            <ProfitText
              lots={trader.base_lots}
              entry={trader.entry_quote_per_lot}
              markTicks={markTicks}
              tickSize={tickSize}
            />
          </p>
          {gifted ? (
            <p className="text-xs text-gold">
              This position is held for gift {trader.gift_id} until it is claimed or refunded.
            </p>
          ) : (
            <div className="space-y-2">
              <p className="text-xs uppercase tracking-wide text-muted-foreground">Close</p>
              <div className="grid grid-cols-3 gap-2">
                {CLOSE_PRESETS.map((percent) => (
                  <button
                    key={percent}
                    type="button"
                    className="btn-line min-h-11 px-2 text-sm"
                    disabled={busy !== null}
                    aria-label={`Close ${percent}% of ${symbol}`}
                    onClick={() => close(percent, String(percent))}
                  >
                    {busy === String(percent) ? "Closing" : `${percent}%`}
                  </button>
                ))}
              </div>
              <form
                className="flex gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  const percent = Number(share);
                  if (!Number.isFinite(percent)) {
                    toast.error("Enter a share from 1 to 100.");
                    return;
                  }
                  close(percent, "custom");
                }}
              >
                <label className="sr-only" htmlFor={shareId}>
                  Share of the position to close
                </label>
                <input
                  id={shareId}
                  className={control}
                  inputMode="decimal"
                  autoComplete="off"
                  placeholder="25"
                  aria-label="Share of the position to close, in percent"
                  value={share}
                  disabled={busy !== null}
                  onChange={(event) => setShare(event.target.value)}
                />
                <button
                  type="submit"
                  className="btn-line min-h-11 shrink-0 px-4 text-sm"
                  disabled={busy !== null || share.trim() === ""}
                  aria-label={`Close ${share || "a custom share"} percent of ${symbol}`}
                >
                  {busy === "custom" ? "Closing" : "Close"}
                </button>
              </form>
            </div>
          )}
        </div>
      ) : null}
      {resting.length === 0 ? null : (
        <ul className="space-y-2">
          {resting.map((order) => (
            <li key={order.id} className="flex items-center justify-between gap-3 text-sm">
              <span className="font-mono">
                {order.side === "bid" ? "Long" : "Short"} {grouped(order.lots)}
              </span>
              <button
                type="button"
                className="btn-line min-h-11 px-3 text-sm"
                disabled={busy !== null}
                onClick={() => {
                  setBusy(order.id);
                  void cancelOrder(send, symbol, order.id)
                    .then(() => toast.success("Cancelled."))
                    .catch((caught) =>
                      toast.error(caught instanceof Error ? caught.message : "Cancel failed"),
                    )
                    .finally(() => setBusy(null));
                }}
              >
                Cancel
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Profit({
  lots,
  entry,
  markTicks,
  tickSize,
}: {
  lots: number;
  entry?: string;
  markTicks: number;
  tickSize: string;
}) {
  const pnl = positionPnl(lots, entry, markTicks, tickSize);
  if (pnl === null) return <Stat label="Open profit" value="None" />;
  return (
    <div>
      <dt className="text-xs uppercase tracking-wide text-muted-foreground">Open profit</dt>
      <dd className={`mt-1 font-mono ${pnl > 0n ? "text-ok" : pnl < 0n ? "text-error" : ""}`}>
        {signedMoney(pnl)}
      </dd>
    </div>
  );
}

function ProfitText({
  lots,
  entry,
  markTicks,
  tickSize,
}: {
  lots: number;
  entry?: string;
  markTicks: number;
  tickSize: string;
}) {
  const pnl = positionPnl(lots, entry, markTicks, tickSize);
  if (pnl === null) return null;
  return (
    <span className={`font-mono ${pnl > 0n ? "text-ok" : pnl < 0n ? "text-error" : ""}`}>
      {signedMoney(pnl)}
    </span>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs uppercase tracking-wide text-muted-foreground">
        {label}
      </dt>
      <dd className="mt-1 font-mono">{value}</dd>
    </div>
  );
}
