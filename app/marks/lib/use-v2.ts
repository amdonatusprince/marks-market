import { useSession } from "@/marks/lib/session";
import type { Network } from "@/marks/lib/network";
import type { Trader } from "@/marks/lib/rpc";
import { reason, viewMarks, viewToken } from "@/marks/lib/v2";
import { useCallback, useEffect, useRef, useState } from "react";

/** Re-read after an agent write or a page button, including the delayed chain reads. */
export function useOnTraded(onTraded: () => void) {
  const saved = useRef(onTraded);
  saved.current = onTraded;
  useEffect(() => {
    const run = () => saved.current();
    window.addEventListener("marks-traded", run);
    return () => window.removeEventListener("marks-traded", run);
  }, []);
}

let firstSymbol: Promise<string> | null = null;

/** The Marks balance is shared by every market, so any listed symbol reads it. */
async function anySymbol(network: Network) {
  firstSymbol ??= viewMarks<{ symbol: string }[]>(network, "get_markets").then(
    (markets) => markets[0]?.symbol ?? "",
  );
  return firstSymbol;
}

export async function marksBalance(network: Network, account: string) {
  const symbol = await anySymbol(network);
  if (!symbol) return "0";
  const trader = await viewMarks<Trader>(network, "get_trader", {
    symbol,
    account_id: account,
  });
  return trader.unallocated;
}

export type Wallet = {
  /** USDC in the wallet, outside Marks. */
  usdc: string;
  /** mUSDC inside Marks, ready to trade, gift or repay. */
  balance: string;
};

const EMPTY: Wallet = { usdc: "0", balance: "0" };

/** Balances for the signed-in account. `refresh` reads them again after a transaction. */
export function useWallet() {
  const { account, network } = useSession();
  const [wallet, setWallet] = useState<Wallet>(EMPTY);
  const [loading, setLoading] = useState(false);
  const [tick, setTick] = useState(0);
  const shown = useRef(false);
  const refresh = useCallback(() => setTick((value) => value + 1), []);
  useOnTraded(refresh);

  useEffect(() => {
    if (!account) {
      shown.current = false;
      setWallet(EMPTY);
      setLoading(false);
      return;
    }
    let cancelled = false;
    if (!shown.current) setLoading(true);
    void Promise.all([
      viewToken<string>(network, "ft_balance_of", {
        account_id: account,
      }).catch(() => null),
      marksBalance(network, account).catch(() => null),
    ])
      .then(([usdc, balance]) => {
        if (cancelled) return;
        setWallet((current) => ({
          usdc: usdc ?? current.usdc,
          balance: balance ?? current.balance,
        }));
      })
      .finally(() => {
        if (cancelled) return;
        shown.current = true;
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [account, network, tick]);

  return { wallet, loading, refresh };
}

/** The time after the first client render, and null before it, so server and client markup match. */
export function useClock() {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

/** A send wrapper that tracks busy state, the last hash and the contract's reason on failure. */
export function useAction() {
  const [busy, setBusy] = useState("");
  const [hash, setHash] = useState("");
  const [error, setErrorState] = useState("");
  const [pulse, setPulse] = useState(0);
  const setError = useCallback((text: string) => {
    setErrorState(text);
    setPulse((n) => n + 1);
  }, []);
  const run = useCallback(
    async (label: string, action: () => Promise<string>) => {
      setBusy(label);
      setErrorState("");
      setHash("");
      try {
        const next = await action();
        setHash(next);
        return next;
      } catch (caught) {
        setError(reason(caught));
        return null;
      } finally {
        setBusy("");
      }
    },
    [setError],
  );
  return { busy, hash, error, pulse, run, setError };
}
