import {
  BalanceStrip,
  Row,
  Stat,
  Spinner,
  Tabs,
  TxNote,
} from "@/marks/components/v2-ui";
import {
  atomsFromDollars,
  grouped,
  liquidationDollars,
  money,
} from "@/marks/lib/format";
import { borrowOnPosition } from "@/marks/lib/desk-writes";
import { holdingsOf, loansOf, type StockHolding, type StockLoan } from "@/marks/lib/ledger";
import { borrowRoom, priceAtoms, sharesText, type Stock } from "@/marks/lib/stocks";
import { useSession } from "@/marks/lib/session";
import { AssetMark } from "@/marks/components/asset-mark";
import type { Market, Trader } from "@/marks/lib/rpc";
import {
  useAction,
  useOnTraded,
  useWallet,
} from "@/marks/lib/use-v2";
import { UNIT, fee, viewMarks, type Pool } from "@/marks/lib/v2";
import Link from "@/marks/components/link";
import { useRouter } from "@/marks/lib/navigation";
import { useCallback, useEffect, useId, useRef, useState } from "react";

const ZERO = BigInt(0);
const BPS = BigInt(10_000);

function PoolSupply({ onDone }: { onDone: () => void }) {
  const { send } = useSession();
  const [amount, setAmount] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <form
      className="grid gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        const atoms = atomsFromDollars(amount);
        if (!atoms || atoms <= ZERO) {
          setError("Enter the USDC to supply, such as 50.");
          return;
        }
        setBusy(true);
        setError("");
        void send("supply", { amount: atoms.toString() })
          .then(() => {
            setAmount("");
            onDone();
          })
          .catch((caught: unknown) =>
            setError(caught instanceof Error ? caught.message : "The pool did not take the USDC."),
          )
          .finally(() => setBusy(false));
      }}
    >
      <label className="label-mono" htmlFor="pool-supply">
        Supply USDC
      </label>
      <input
        id="pool-supply"
        className="field font-mono"
        inputMode="decimal"
        autoComplete="off"
        placeholder="50"
        value={amount}
        onChange={(event) => setAmount(event.target.value)}
      />
      <button type="submit" className="btn-line text-sm disabled:opacity-60" disabled={busy}>
        {busy ? "Supplying" : "Supply"}
      </button>
      {error ? <p className="text-sm text-gold">{error}</p> : null}
    </form>
  );
}

export function BorrowDesk({
  markets,
  pool,
  initialSymbol,
}: {
  markets: Market[];
  pool: Pool;
  initialSymbol?: string | undefined;
}) {
  const { wallet, loading, refresh } = useWallet();
  const router = useRouter();
  const [book, setBook] = useState<"perps" | "stocks">("perps");
  const after = () => {
    refresh();
    router.refresh();
  };
  return (
    <div className="space-y-6">
      <BalanceStrip wallet={wallet} loading={loading} />
      <div className="grid gap-6 lg:grid-cols-[18rem_minmax(0,1fr)]">
        <aside className="panel h-fit space-y-4 p-5">
          <p className="label-mono">The lending pool</p>
          <Stat label="Available to lend" value={money(pool.cash)} />
          <Stat label="Out on loan" value={money(pool.lent)} />
          <Stat label="Fees earned" value={money(pool.fees)} />
          <p className="text-xs text-ink-muted">
            Supply USDC from your Marks balance. A loan draws that cash and
            adds 1 percent to the debt. The borrowed USDC lands back in your
            Marks balance.
          </p>
          <PoolSupply onDone={after} />
        </aside>
        <section className="space-y-5">
          <Tabs
            label="What secures the loan"
            value={book}
            onChange={setBook}
            options={[
              ["perps", "Perps"],
              ["stocks", "Stocks"],
            ]}
          />
          {book === "perps" ? (
            <PerpLoans
              markets={markets}
              initial={initialSymbol}
              balance={wallet.balance}
              onDone={after}
            />
          ) : (
            <StockLoans balance={wallet.balance} onDone={after} />
          )}
        </section>
      </div>
    </div>
  );
}

type Held = { market: Market; trader: Trader };

function StockLoans({ balance, onDone }: { balance: string; onDone: () => void }) {
  const { account, send, openDialog } = useSession();
  const [rows, setRows] = useState<(StockHolding & { stock?: Stock; loan?: StockLoan })[] | null>(null);
  const [picked, setPicked] = useState("");
  const [tick, setTick] = useState(0);
  useOnTraded(useCallback(() => setTick((value) => value + 1), []));

  useEffect(() => {
    if (!account) return;
    let live = true;
    (async () => {
      try {
        const response = await fetch("/api/stocks");
        if (!response.ok) throw new Error("prices");
        const stocks = (await response.json()) as Stock[];
        const symbols = stocks.map((stock) => stock.symbol);
        const [held, loans] = await Promise.all([holdingsOf(account, symbols), loansOf(account, symbols)]);
        if (!live) return;
        const open = held.map((holding) => ({
          ...holding,
          stock: stocks.find((stock) => stock.symbol === holding.symbol),
          loan: loans.find((loan) => loan.symbol === holding.symbol),
        }));
        setRows(open);
        setPicked((current) => (open.some((row) => row.symbol === current) ? current : (open[0]?.symbol ?? "")));
      } catch {
        if (live) setRows([]);
      }
    })();
    return () => {
      live = false;
    };
  }, [account, tick]);

  if (!account) {
    return (
      <div className="panel p-5">
        <button type="button" className="btn-gold" onClick={openDialog}>
          Sign in to see your stocks
        </button>
      </div>
    );
  }
  if (!rows) return <Spinner />;
  if (rows.length === 0) {
    return (
      <div className="panel space-y-3 p-5">
        <p>You have no stock holding to borrow against.</p>
        <Link href="/stocks" className="btn-line text-sm">
          Buy a stock
        </Link>
      </div>
    );
  }
  const row = rows.find((item) => item.symbol === picked) ?? rows[0];
  if (!row) return null;
  return (
    <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <ul className="grid h-fit gap-2" aria-label="Your stocks">
        {rows.map((item) => (
          <li key={item.symbol}>
            <button
              type="button"
              aria-pressed={item.symbol === row.symbol}
              onClick={() => setPicked(item.symbol)}
              className={`panel w-full p-4 text-left ${item.symbol === row.symbol ? "border-gold" : "hover:border-ink-muted"}`}
            >
              <span className="flex items-center justify-between gap-3">
                <span className="inline-flex items-center gap-2 font-semibold">
                  <AssetMark
                    asset={{ symbol: item.symbol, name: item.stock?.name, logo: item.stock?.image }}
                    size={22}
                  />
                  {item.symbol}
                </span>
                <span className="font-mono">{sharesText(item.units)}</span>
              </span>
              <span className="mt-1 block text-xs text-ink-muted">Debt {money(item.loan?.debt ?? ZERO)}</span>
            </button>
          </li>
        ))}
      </ul>
      <StockLoanTicket
        key={row.symbol}
        row={row}
        balance={balance}
        onDone={() => {
          setTick((value) => value + 1);
          onDone();
        }}
      />
    </div>
  );
}

function StockLoanTicket({
  row,
  balance,
  onDone,
}: {
  row: StockHolding & { stock?: Stock; loan?: StockLoan };
  balance: string;
  onDone: () => void;
}) {
  const { send } = useSession();
  const [amount, setAmount] = useState("");
  const [repay, setRepay] = useState(false);
  const { busy, hash, error, pulse, run, setError } = useAction();
  const id = useId();
  const debt = row.loan?.debt ?? ZERO;
  const price = row.stock ? priceAtoms(row.stock.price) : ZERO;
  const free = row.units > row.locked ? row.units - row.locked : ZERO;
  const collateralUnits = free + (row.loan?.units ?? ZERO);
  const value = price > ZERO ? (collateralUnits * price) / BigInt(1_000_000) : ZERO;
  const limit = borrowRoom(value, debt);
  const atoms = atomsFromDollars(amount) ?? ZERO;
  const charge = fee(atoms);

  return (
    <form
      className="panel h-fit space-y-4 p-5"
      onSubmit={(event) => {
        event.preventDefault();
        if (!row.stock || price === ZERO) return setError("The stock price is still loading.");
        if (atoms === ZERO) return setError("Enter an amount in USDC.");
        if (!repay && atoms > limit) return setError(`The most you can borrow on ${row.symbol} is ${money(limit)}.`);
        if (repay && atoms > BigInt(balance)) return setError("Your Marks balance is short.");
        if (repay && atoms > debt) return setError("That is more than the loan.");
        void run(repay ? "repay" : "borrow", () =>
          send(repay ? "repay_shares" : "borrow_shares", {
            symbol: row.symbol,
            amount: atoms.toString(),
            quote: price.toString(),
          }),
        ).then((done) => {
          if (done !== null) {
            setAmount("");
            onDone();
          }
        });
      }}
    >
      <Tabs
        label="Loan action"
        value={repay ? "repay" : "borrow"}
        onChange={(value) => setRepay(value === "repay")}
        options={[
          ["borrow", "Borrow"],
          ["repay", "Repay"],
        ]}
      />
      <div>
        <div className="flex items-baseline justify-between">
          <label htmlFor={id} className="label-mono">
            {repay ? "Repay USDC" : "Borrow USDC"}
          </label>
          <button
            type="button"
            className="text-xs text-gold underline-offset-4 hover:underline"
            onClick={() => setAmount((Number(repay ? debt : limit) / 1e6).toFixed(2))}
          >
            {repay ? `All ${money(debt)}` : `Max ${money(limit)}`}
          </button>
        </div>
        <input
          id={id}
          className="field mt-1 font-mono"
          inputMode="decimal"
          autoComplete="off"
          placeholder="1.00"
          value={amount}
          onChange={(event) => setAmount(event.target.value)}
        />
      </div>
      <dl className="rounded-lg border border-line px-3 py-2">
        <Row label="Free shares" value={sharesText(free)} />
        {!repay ? <Row label="Fee, 1 percent" value={money(charge)} /> : null}
        <Row label="Debt now" value={money(debt)} />
        <Row label="Can borrow" value={money(limit)} strong />
        <Row label="Price" value={row.stock ? money(price) : "—"} />
      </dl>
      <p className="text-xs text-ink-muted">
        The loan locks enough shares that the debt stays within half their posted value. Repaying
        unlocks those shares in proportion.
      </p>
      <button type="submit" className="btn-gold w-full" disabled={Boolean(busy)}>
        {busy ? "Sending" : repay ? `Repay ${money(atoms)}` : `Borrow ${money(atoms)}`}
      </button>
      <TxNote hash={hash} error={error} pulse={pulse} done={repay ? "Repaid." : "Borrowed. The USDC is in your Marks balance."} />
    </form>
  );
}

function PerpLoans({
  markets,
  initial,
  balance,
  onDone,
}: {
  markets: Market[];
  initial?: string | undefined;
  balance: string;
  onDone: () => void;
}) {
  const { account, network, openDialog } = useSession();
  const [held, setHeld] = useState<Held[] | null>(null);
  const [picked, setPicked] = useState(initial ?? "");
  const [tick, setTick] = useState(0);
  useOnTraded(useCallback(() => setTick((value) => value + 1), []));
  const marketsRef = useRef(markets);
  marketsRef.current = markets;
  const marketKey = markets.map((market) => market.symbol).join("\n");

  useEffect(() => {
    if (!account) return;
    const markets = marketsRef.current;
    let cancelled = false;
    void Promise.all(
      markets.map((market) =>
        viewMarks<Trader>(network, "get_trader", {
          symbol: market.symbol,
          account_id: account,
        })
          .then((trader) => ({ market, trader }))
          .catch(() => null),
      ),
    ).then((rows) => {
      if (cancelled) return;
      const open = rows.filter(
        (row): row is Held =>
          row !== null &&
          (row.trader.base_lots !== 0 || BigInt(row.trader.debt ?? "0") > ZERO),
      );
      setHeld(open);
      setPicked((current) =>
        open.some((row) => row.market.symbol === current)
          ? current
          : (open[0]?.market.symbol ?? ""),
      );
    });
    return () => {
      cancelled = true;
    };
  }, [account, network, tick, marketKey]);

  if (!account) {
    return (
      <div className="panel p-5">
        <button type="button" className="btn-gold" onClick={openDialog}>
          Sign in to see your positions
        </button>
      </div>
    );
  }
  if (!held) return <Spinner />;
  if (held.length === 0) {
    return (
      <div className="panel space-y-3 p-5">
        <p>You have no open perp position to borrow against.</p>
        <Link href="/markets" className="btn-line text-sm">
          Open a position
        </Link>
      </div>
    );
  }
  const row = held.find((item) => item.market.symbol === picked) ?? held[0];
  if (!row) return null;
  return (
    <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <ul className="grid h-fit gap-2" aria-label="Your positions">
        {held.map(({ market, trader }) => (
          <li key={market.symbol}>
            <button
              type="button"
              aria-pressed={market.symbol === row.market.symbol}
              onClick={() => setPicked(market.symbol)}
              className={`panel w-full p-4 text-left ${market.symbol === row.market.symbol ? "border-gold" : "hover:border-ink-muted"}`}
            >
              <span className="flex justify-between gap-3">
                <span className="inline-flex items-center gap-2 font-semibold">
                  <AssetMark asset={market} size={22} />
                  {market.symbol}
                </span>
                <span className="font-mono">
                  {trader.base_lots > 0
                    ? "Long"
                    : trader.base_lots < 0
                      ? "Short"
                      : "Flat"}{" "}
                  {grouped(Math.abs(trader.base_lots))}
                </span>
              </span>
              <span className="mt-1 flex justify-between gap-3 text-xs text-ink-muted">
                <span>Debt {money(trader.debt ?? "0")}</span>
                <span>Can borrow {money(trader.borrow_limit ?? "0")}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
      <PerpLoanTicket
        key={row.market.symbol}
        row={row}
        balance={balance}
        onDone={() => {
          setTick((value) => value + 1);
          onDone();
        }}
      />
    </div>
  );
}

function PerpLoanTicket({
  row,
  balance,
  onDone,
}: {
  row: Held;
  balance: string;
  onDone: () => void;
}) {
  const { send } = useSession();
  const { market, trader } = row;
  const [amount, setAmount] = useState("");
  const [repay, setRepay] = useState(false);
  const { busy, hash, error, pulse, run, setError } = useAction();
  const id = useId();
  const debt = BigInt(trader.debt ?? "0");
  const limit = BigInt(trader.borrow_limit ?? "0");
  const atoms = atomsFromDollars(amount) ?? ZERO;
  const charge = fee(atoms);
  const after = repay
    ? debt > atoms
      ? debt - atoms
      : ZERO
    : debt + atoms + charge;
  const liquidation = (owed: bigint) => {
    const px = liquidationDollars(
      BigInt(trader.collateral) - owed,
      trader.base_lots,
      BigInt(trader.entry_quote_per_lot ?? "0"),
      market.maintenance_margin_bps,
    );
    return px ? BigInt(Math.round(px * 1_000_000)) : null;
  };
  const now = liquidation(debt);
  const next = liquidation(after);
  const frozen = trader.gift_id !== null && trader.gift_id !== undefined;

  return (
    <form
      className="panel h-fit space-y-4 p-5"
      onSubmit={(event) => {
        event.preventDefault();
        if (atoms === ZERO) return setError("Enter an amount in USDC.");
        if (!repay && atoms > limit) {
          return setError(
            `The most you can borrow on ${market.symbol} is ${money(limit)}.`,
          );
        }
        if (repay && atoms > BigInt(balance)) {
          return setError(
            "Your Marks balance is short.",
          );
        }
        void run(repay ? "repay" : "borrow", () =>
          borrowOnPosition(
            send,
            repay ? "repay" : "borrow",
            market.symbol,
            atoms,
          ),
        ).then((done) => {
          if (done !== null) {
            setAmount("");
            onDone();
          }
        });
      }}
    >
      <Tabs
        label="Loan action"
        value={repay ? "repay" : "borrow"}
        onChange={(value) => setRepay(value === "repay")}
        options={[
          ["borrow", "Borrow"],
          ["repay", "Repay"],
        ]}
      />
      {frozen ? (
        <p className="text-sm text-gold">
          This position is held for gift {trader.gift_id}. Borrowing opens again
          once it is claimed or refunded.
        </p>
      ) : null}
      <div>
        <div className="flex items-baseline justify-between">
          <label htmlFor={id} className="label-mono">
            {repay ? "Repay USDC" : "Borrow USDC"}
          </label>
          <button
            type="button"
            className="text-xs text-gold underline-offset-4 hover:underline"
            onClick={() =>
              setAmount((Number(repay ? debt : limit) / 1e6).toFixed(2))
            }
          >
            {repay ? `All ${money(debt)}` : `Max ${money(limit)}`}
          </button>
        </div>
        <input
          id={id}
          className="field mt-1 font-mono"
          inputMode="decimal"
          autoComplete="off"
          placeholder="100"
          value={amount}
          onChange={(event) => setAmount(event.target.value)}
        />
      </div>
      <dl className="rounded-lg border border-line px-3 py-2">
        {!repay ? <Row label="Fee, 1 percent" value={money(charge)} /> : null}
        <Row label="Debt now" value={money(debt)} />
        <Row label="Debt after" value={money(after)} strong />
        <Row label="Liquidation now" value={now ? money(now) : "None"} />
        <Row
          label="Liquidation after"
          value={next ? money(next) : "None"}
          strong
        />
        <Row
          label="Mark"
          value={money(BigInt(market.mark_ticks) * BigInt(market.tick_size))}
        />
      </dl>
      <p className="text-xs text-ink-muted">
        The limit is your collateral plus half of any open profit, less losses,
        debt and the 10 percent initial margin. If the price reaches the
        liquidation level, the debt is repaid from collateral before anything
        else.
      </p>
      <button
        type="submit"
        className="btn-gold w-full"
        disabled={Boolean(busy) || (frozen && !repay)}
      >
        {busy
          ? "Sending"
          : repay
            ? `Repay ${money(atoms)}`
            : `Borrow ${money(atoms)}`}
      </button>
      <TxNote
        hash={hash}
        error={error}
        pulse={pulse}
        done={
          repay ? "Repaid." : "Borrowed. The USDC is in your Marks balance."
        }
      />
    </form>
  );
}
