"use client";

import { useWallet } from "@solana/wallet-adapter-react";
import { useCallback, useEffect, useState } from "react";

import { PageHead, PageShell } from "@/marks/components/market-board";
import { money } from "@/marks/lib/format";
import { FAUCET_AMOUNT, faucetMessage } from "@/marks/lib/faucet";
import { useSession } from "@/marks/lib/session";
import { isUserRejection } from "@/marks/lib/solana";
import { viewToken } from "@/marks/lib/v2";

function toHex(bytes: Uint8Array) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function waitLabel(at: number) {
  const minutes = Math.max(1, Math.ceil((at - Date.now()) / 60_000));
  return minutes === 1 ? "1 minute" : `${minutes} minutes`;
}

export function FaucetScreen() {
  const { account, network, ready, signIn } = useSession();
  const { signMessage } = useWallet();
  const [balance, setBalance] = useState<string | null>(null);
  const [nextClaimAt, setNextClaimAt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [error, setError] = useState("");

  const refresh = useCallback(() => {
    if (!account) {
      setBalance(null);
      return;
    }
    void viewToken<string>(network, "ft_balance_of", { account_id: account })
      .then(setBalance)
      .catch(() => setBalance("0"));
    void fetch(`/api/faucet?account=${account}`)
      .then((response) => response.json())
      .then((body: { nextClaimAt?: number }) => setNextClaimAt(body.nextClaimAt ?? 0))
      .catch(() => undefined);
  }, [account, network]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const waiting = nextClaimAt > Date.now();

  const claim = async () => {
    if (!account || !signMessage) {
void signIn("solana");
      return;
    }
    setBusy(true);
    setError("");
    setNote("");
    try {
      const issuedAt = Date.now();
      const signature = await signMessage(faucetMessage(account, issuedAt));
      const response = await fetch("/api/faucet", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          account,
          issuedAt,
          signature: toHex(signature),
        }),
      });
      const body = (await response.json()) as {
        error?: string;
        nextClaimAt?: number;
      };
      if (!response.ok) {
        if (body.nextClaimAt) setNextClaimAt(body.nextClaimAt);
        throw new Error(body.error || "The faucet could not mint.");
      }
      setNote(`${money(FAUCET_AMOUNT)} is in your wallet.`);
      if (body.nextClaimAt) setNextClaimAt(body.nextClaimAt);
      refresh();
    } catch (caught) {
      if (!isUserRejection(caught)) {
        setError(caught instanceof Error ? caught.message : "The faucet could not mint.");
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <PageShell>
      <div className="mx-auto w-full max-w-xl text-center">
      <PageHead
        center
        label="Devnet"
        title="Test USDC"
        italic="for your wallet."
        lede="Claim 2,000 test USDC. It lands in your wallet, then you deposit it into Marks. One claim each hour."
      />
      <form
        className="panel mx-auto w-full space-y-5 p-6 text-center"
        onSubmit={(event) => {
          event.preventDefault();
          void claim();
        }}
      >
        <div>
          <p className="label-mono">In your wallet</p>
          <p className="mt-2 font-mono text-3xl">
            {account && balance !== null ? money(balance) : "—"}
          </p>
        </div>
        {account && ready ? (
          <button
            type="submit"
            className="btn-gold min-h-11 px-4 text-sm disabled:opacity-60"
            disabled={busy || waiting}
          >
            {busy ? "Claiming" : waiting ? `Again in ${waitLabel(nextClaimAt)}` : "Claim 2,000 USDC"}
          </button>
        ) : (
          <button type="button" className="btn-gold min-h-11 px-4 text-sm" onClick={() => void signIn("solana")}>
            Sign in
          </button>
        )}
        <p className="text-sm text-ink-muted" role="status">
          {error ? <span className="text-gold">{error}</span> : note || "This USDC exists for testing on devnet."}
        </p>
      </form>
      </div>
    </PageShell>
  );
}
