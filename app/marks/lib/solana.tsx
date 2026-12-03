"use client";

import {
  WalletReadyState,
  type WalletAdapter,
} from "@solana/wallet-adapter-base";
import {
  ConnectionProvider,
  useWallet,
  WalletProvider,
} from "@solana/wallet-adapter-react";
import { WalletModalProvider } from "@solana/wallet-adapter-react-ui";
import {
  BitgetWalletAdapter,
  CoinbaseWalletAdapter,
  LedgerWalletAdapter,
  NightlyWalletAdapter,
  PhantomWalletAdapter,
  TrustWalletAdapter,
} from "@solana/wallet-adapter-wallets";
import { useEffect, useMemo, type ReactNode } from "react";

import {
  DevKeyWalletAdapter,
  DevKeyWalletName,
} from "@/marks/lib/dev-key-wallet";
import { rpcEndpoint } from "@/marks/lib/phoenix";

const RPC_CONFIG = {
  commitment: "confirmed" as const,
  disableRetryOnRateLimit: true,
};

/**
 * These adapters stay in the connect list even when this browser has no
 * extension. Wallet Standard still adds any wallet the browser already has,
 * including Solflare. Solflare's own adapter is omitted because, without the
 * extension, it covers the page with an install frame.
 * Torus and other email logins are left out.
 */
export function SolanaProvider({ children }: { children: ReactNode }) {
  const wallets = useMemo(() => {
    const installed: WalletAdapter[] = [
      new PhantomWalletAdapter(),
      new CoinbaseWalletAdapter(),
      new TrustWalletAdapter(),
      new BitgetWalletAdapter(),
      new NightlyWalletAdapter(),
      new LedgerWalletAdapter(),
    ];
    // The upload option is for local testing. Production builds leave it out.
    if (process.env.NODE_ENV !== "production") {
      installed.unshift(new DevKeyWalletAdapter());
    }
    return installed;
  }, []);

  return (
    <ConnectionProvider endpoint={rpcEndpoint()} config={RPC_CONFIG}>
      <WalletProvider
        wallets={wallets}
        autoConnect={async (adapter) =>
          adapter.readyState === WalletReadyState.Installed
        }
        localStorageKey="marks-market-wallet"
        onError={(error) => {
          if (isUserRejection(error)) return;
          console.error(error);
        }}
      >
        <WalletModalProvider>
          {process.env.NODE_ENV !== "production" ? <UseDesktopKey /> : null}
          {children}
        </WalletModalProvider>
      </WalletProvider>
    </ConnectionProvider>
  );
}

/** In local development, every visit signs in with the desktop keypair. */
function UseDesktopKey() {
  const { wallet, select } = useWallet();
  useEffect(() => {
    if (wallet?.adapter.name === DevKeyWalletName) return;
    select(DevKeyWalletName);
  }, [wallet, select]);
  return null;
}

export function isUserRejection(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return /reject|cancel|closed|declined|user denied/i.test(message);
}
