import { notifyOnce, useToast } from "@/marks/components/toast";
import { atomsFromDollars, money } from "@/marks/lib/format";
import { useSession } from "@/marks/lib/session";
import type { Wallet } from "@/marks/lib/use-v2";
import { explorerTx } from "@/marks/lib/v2";
import { useEffect, useRef, useState } from "react";

/** Previous and next for a short list. Hidden when everything fits on one page. */
export function Pager({
  page,
  pages,
  onPage,
  label,
}: {
  page: number;
  pages: number;
  onPage: (page: number) => void;
  label: string;
}) {
  if (pages <= 1) return null;
  return (
    <nav
      className="flex items-center justify-between gap-3 pt-3"
      aria-label={label}
    >
      <button
        type="button"
        className="btn-line text-sm"
        disabled={page <= 0}
        onClick={() => onPage(page - 1)}
      >
        Previous
      </button>
      <p className="text-sm text-ink-muted tabular-nums">
        {page + 1} of {pages}
      </p>
      <button
        type="button"
        className="btn-line text-sm"
        disabled={page >= pages - 1}
        onClick={() => onPage(page + 1)}
      >
        Next
      </button>
    </nav>
  );
}

/** Page wait, centered on the screen. The label is for screen readers only. */
export function Spinner() {
  return (
    <div
      className="pointer-events-none fixed inset-0 z-30 flex items-center justify-center"
      role="status"
    >
      <span className="marks-spin" aria-hidden />
      <span className="sr-only">Loading</span>
    </div>
  );
}

/** Wallet mUSDC and the Marks balance. */
export function BalanceStrip({
  wallet,
  loading,
}: {
  wallet: Wallet;
  loading: boolean;
}) {
  const { account, openDialog } = useSession();
  if (!account) {
    return (
      <div className="panel flex flex-wrap items-center justify-between gap-3 p-4">
        <p className="text-sm text-ink-muted">
          Sign in with a Solana wallet to trade, borrow and send gifts.
        </p>
        <button type="button" className="btn-gold text-sm" onClick={openDialog}>
          Sign in
        </button>
      </div>
    );
  }
  return (
    <div
      className="panel grid gap-4 p-4 sm:grid-cols-2 sm:items-center"
    >
      <Stat
        label="In your wallet"
        value={loading ? "…" : money(wallet.usdc)}
        hint="USDC in your wallet, outside Marks"
      />
      <Stat
        label="Marks balance"
        value={loading ? "…" : money(wallet.balance)}
        hint="Ready to trade, repay or gift"
      />
      <CashMove />
    </div>
  );
}

function CashMove() {
  const { send } = useSession();
  const [amount, setAmount] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  async function move(method: "ft_transfer_call" | "withdraw") {
    const atoms = atomsFromDollars(amount);
    if (!atoms || atoms <= BigInt(0)) {
      setError("Enter a USDC amount, such as 25.");
      return;
    }
    setBusy(method === "withdraw" ? "withdraw" : "deposit");
    setError("");
    try {
      await send(method, { amount: atoms.toString() });
      setAmount("");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The transaction failed.");
    } finally {
      setBusy("");
    }
  }

  return (
    <form
      className="grid gap-2 sm:col-span-2"
      onSubmit={(event) => {
        event.preventDefault();
        void move("ft_transfer_call");
      }}
    >
      <label className="label-mono" htmlFor="marks-cash">
        Move USDC
      </label>
      <div className="flex flex-wrap gap-2">
        <input
          id="marks-cash"
          className="field min-w-0 flex-1 font-mono"
          inputMode="decimal"
          autoComplete="off"
          placeholder="25"
          value={amount}
          onChange={(event) => setAmount(event.target.value)}
        />
        <button type="submit" className="btn-gold text-sm disabled:opacity-60" disabled={busy !== ""}>
          {busy === "deposit" ? "Depositing" : "Deposit"}
        </button>
        <button
          type="button"
          className="btn-line text-sm disabled:opacity-60"
          disabled={busy !== ""}
          onClick={() => void move("withdraw")}
        >
          {busy === "withdraw" ? "Withdrawing" : "Withdraw"}
        </button>
      </div>
      {error ? (
        <p className="text-sm text-gold">{error}</p>
      ) : (
        <p className="text-xs text-ink-muted">
          Deposit locks USDC in the Marks program. Withdraw sends it back to your wallet.
        </p>
      )}
    </form>
  );
}

export function Stat({
  label,
  value,
  hint,
}: {
  label: string;
  value: string;
  hint?: string;
}) {
  return (
    <div className="min-w-0">
      <p className="label-mono">{label}</p>
      <p className="mt-1 truncate font-mono text-lg">{value}</p>
      {hint ? <p className="text-xs text-ink-muted">{hint}</p> : null}
    </div>
  );
}

/** Sends the last action's outcome to the toast stack. Renders nothing on the card. */
export function TxNote({
  hash,
  error,
  done,
  pulse = 0,
}: {
  hash: string;
  error: string;
  done?: string;
  pulse?: number;
}) {
  const toast = useToast();
  const seen = useRef("");
  useEffect(() => {
    if (!error && !hash) {
      seen.current = "";
      return;
    }
    const key = `${pulse}|${error}|${hash}|${done ?? ""}`;
    if (key === seen.current) return;
    seen.current = key;
    if (!notifyOnce(key)) return;
    if (error) toast.error(error);
    else
      toast.success(done ?? "Done.", {
        href: explorerTx(hash),
        label: "View the transaction",
      });
  }, [hash, error, done, pulse, toast]);
  return null;
}

export function Row({
  label,
  value,
  strong,
}: {
  label: string;
  value: string;
  strong?: boolean;
}) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-1.5 text-sm">
      <dt className="text-ink-muted">{label}</dt>
      <dd className={`text-right font-mono ${strong ? "text-gold" : ""}`}>
        {value}
      </dd>
    </div>
  );
}

export function Tabs<T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: readonly (readonly [T, string])[];
  onChange: (next: T) => void;
  label: string;
}) {
  return (
    <div
      role="tablist"
      aria-label={label}
      className="flex gap-1 rounded-lg border border-line p-1"
    >
      {options.map(([id, text]) => (
        <button
          key={id}
          type="button"
          role="tab"
          aria-selected={value === id}
          onClick={() => onChange(id)}
          className={`min-h-10 flex-1 whitespace-nowrap rounded-md px-3 text-sm font-semibold transition-colors ${
            value === id ? "bg-gold text-bg" : "text-ink-muted hover:text-ink"
          }`}
        >
          {text}
        </button>
      ))}
    </div>
  );
}
