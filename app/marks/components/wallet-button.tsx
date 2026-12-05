"use client";

import { useWallet } from "@solana/wallet-adapter-react";
import { useWalletModal } from "@solana/wallet-adapter-react-ui";
import { useEffect, useId, useRef, useState } from "react";

import {
  explorerAddressUrl,
  truncateAddress,
} from "@/marks/lib/phoenix";
import { isUserRejection } from "@/marks/lib/solana";

export function WalletButton() {
  const { setVisible } = useWalletModal();
  const {
    publicKey,
    connected,
    connecting,
    disconnect,
    connect,
    wallet,
  } = useWallet();
  const [ready, setReady] = useState(false);
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [note, setNote] = useState("");
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const address = publicKey?.toBase58() ?? null;

  useEffect(() => setReady(true), []);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      trigger.current?.focus();
    };
    const onPointer = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (menu.current?.contains(target) || trigger.current?.contains(target))
        return;
      setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer);
    };
  }, [open]);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1500);
    return () => window.clearTimeout(timer);
  }, [copied]);

  if (!ready) {
    return (
      <span
        className="inline-block h-11 w-36 rounded-lg bg-bg-raised"
        aria-hidden="true"
      />
    );
  }

  if (!connected || !address) {
    const selected = wallet != null;
    return (
      <div className="wallet-menu">
        <button
          type="button"
          className="btn-gold min-h-11 px-4 py-2 text-sm"
          aria-busy={connecting || undefined}
          disabled={connecting}
          onClick={() => {
            setNote("");
            if (!selected) {
              setVisible(true);
              return;
            }
            void connect().catch((error: unknown) => {
              if (isUserRejection(error)) return;
              const message =
                error instanceof Error ? error.message : "Could not connect.";
              setNote(
                /lock/i.test(message)
                  ? "Unlock your wallet, then try again."
                  : message,
              );
            });
          }}
        >
          {connecting
            ? "Connecting…"
            : selected
              ? `Connect ${wallet.adapter.name}`
              : "Connect wallet"}
        </button>
        {note ? (
          <p className="wallet-note" role="status">
            {note}
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <div className="wallet-menu">
      <button
        ref={trigger}
        type="button"
        className="btn-line wallet-trigger min-h-11 gap-2 px-3 py-2 font-mono text-xs tabular-nums"
        aria-expanded={open}
        aria-controls={menuId}
        aria-haspopup="menu"
        onClick={() => setOpen((current) => !current)}
      >
        <span className="wallet-dot" aria-hidden="true" />
        {truncateAddress(address)}
      </button>
      {open ? (
        <div
          ref={menu}
          id={menuId}
          role="menu"
          aria-label="Wallet"
          className="wallet-sheet"
        >
          <p className="wallet-address" title={address}>
            {address}
          </p>
          <button
            type="button"
            role="menuitem"
            className="wallet-item"
            onClick={() => {
              void navigator.clipboard.writeText(address).then(() => {
                setCopied(true);
              });
            }}
          >
            {copied ? "Copied" : "Copy address"}
          </button>
          <a
            role="menuitem"
            className="wallet-item"
            href={explorerAddressUrl(address)}
            target="_blank"
            rel="noreferrer"
          >
            View on explorer
          </a>
          <button
            type="button"
            role="menuitem"
            className="wallet-item"
            onClick={() => {
              setOpen(false);
              setVisible(true);
            }}
          >
            Change wallet
          </button>
          <button
            type="button"
            role="menuitem"
            className="wallet-item"
            onClick={() => {
              setOpen(false);
              void disconnect();
            }}
          >
            Disconnect
          </button>
        </div>
      ) : null}
      {note ? (
        <p className="wallet-note" role="status">
          {note}
        </p>
      ) : null}
    </div>
  );
}
