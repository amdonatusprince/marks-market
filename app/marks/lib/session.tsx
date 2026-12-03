"use client";

import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { useWalletModal } from "@solana/wallet-adapter-react-ui";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

import { notifyTraded } from "@/marks/lib/desk-live";
import { isLedgerWrite, sendLedger } from "@/marks/lib/ledger";
import { mockHash } from "@/marks/lib/mock-chain";
import { isPhoenixWrite, tradeOnPhoenix } from "@/marks/lib/phoenix-engine";
import { isUserRejection } from "@/marks/lib/solana";
import { usePathname, useRouter } from "@/marks/lib/navigation";
import type { Network } from "@/marks/lib/network";
import { HEAVY_GAS, ORACLE_FEE } from "@/marks/lib/order-plan";

export { HEAVY_GAS, ORACLE_FEE };

export const ONE_YOCTO = "1";

export type ContractCall = {
  methodName: string;
  args: Record<string, unknown>;
  gas?: string;
  deposit?: string;
};

export type SendOptions = {
  receiverId?: string;
  gas?: string;
  deposit?: string;
};

type Choice = "passkey" | "evm" | "solana" | "stellar" | "ton" | "tron";

type SessionState = {
  network: Network;
  account: string | null;
  ready: boolean;
  pending: boolean;
  dialogOpen: boolean;
  error: string;
  setNetwork: (network: Network) => Promise<void>;
  openDialog: () => void;
  closeDialog: () => void;
  signIn: (choice: Choice) => Promise<void>;
  signOut: () => Promise<void>;
  send: (methodName: string, args: object, options?: SendOptions) => Promise<string>;
  sendMany: (calls: ContractCall[]) => Promise<string>;
};

const SessionContext = createContext<SessionState | null>(null);

let signer = "";

export function SessionProvider({
  children,
  initialNetwork = "testnet",
}: {
  children: ReactNode;
  initialNetwork?: Network;
}) {
  const { publicKey, connecting, disconnect, sendTransaction } = useWallet();
  const { connection } = useConnection();
  const { setVisible } = useWalletModal();
  const router = useRouter();
  const pathname = usePathname();
  const [mounted, setMounted] = useState(false);
  const account = publicKey?.toBase58() ?? null;

  useEffect(() => setMounted(true), []);
  useEffect(() => {
    signer = account ?? "";
  }, [account]);

  const openDialog = useCallback(() => setVisible(true), [setVisible]);

  const signOut = useCallback(async () => {
    setVisible(false);
    await disconnect();
    if (pathname !== "/") router.push("/");
  }, [disconnect, pathname, router, setVisible]);

  const sendChain = useCallback(
    async (calls: ContractCall[]) => {
      if (!publicKey) throw new Error("Sign in to continue.");
      try {
        return await tradeOnPhoenix(connection, publicKey, sendTransaction, calls);
      } catch (error) {
        if (isUserRejection(error)) throw new Error("The wallet declined the order.");
        throw error;
      }
    },
    [connection, publicKey, sendTransaction],
  );

  const send = useCallback(
    async (methodName: string, args: object, _options?: SendOptions) => {
      if (!account) throw new Error("Sign in to continue.");
      if (methodName === "refresh_mark" || methodName === "refresh_share") {
        return "posted-with-trade";
      }
      if (isPhoenixWrite(methodName)) {
        const signature = await sendChain([
          { methodName, args: args as Record<string, unknown> },
        ]);
        notifyTraded();
        return signature;
      }
      if (!publicKey || !isLedgerWrite(methodName)) {
        throw new Error("That action is not on the Marks ledger.");
      }
      const signature = await sendLedger(
        publicKey,
        [{ methodName, args: args as Record<string, unknown> }],
        (transaction, connection) => sendTransaction(transaction, connection),
      );
      notifyTraded();
      return signature;
    },
    [account, publicKey, sendChain, sendTransaction],
  );

  const sendMany = useCallback(
    async (calls: ContractCall[]) => {
      if (!account) throw new Error("Sign in to continue.");
      if (calls.some((call) => isPhoenixWrite(call.methodName))) {
        const signature = await sendChain(calls);
        notifyTraded();
        return signature;
      }
      if (!publicKey || calls.some((call) => !isLedgerWrite(call.methodName))) {
        throw new Error("That action is not on the Marks ledger.");
      }
      const signature = await sendLedger(
        publicKey,
        calls,
        (transaction, connection) => sendTransaction(transaction, connection),
      );
      notifyTraded();
      return signature;
    },
    [account, publicKey, sendChain, sendTransaction],
  );

  const value = useMemo<SessionState>(
    () => ({
      network: initialNetwork,
      account,
      ready: mounted && !connecting,
      pending: connecting,
      dialogOpen: false,
      error: "",
      setNetwork: async () => undefined,
      openDialog,
      closeDialog: () => setVisible(false),
      signIn: async () => setVisible(true),
      signOut,
      send,
      sendMany,
    }),
    [account, connecting, initialNetwork, mounted, openDialog, send, sendMany, setVisible, signOut],
  );

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession() {
  const value = useContext(SessionContext);
  if (!value) throw new Error("useSession must be used inside SessionProvider");
  return value;
}

/** Gift link sync asks the signed-in wallet to prove the account. The mock desk accepts it. */
export async function signMarksMessage(_network: Network, _message: string) {
  if (!signer) throw new Error("Sign in to continue.");
  const nonce = crypto.getRandomValues(new Uint8Array(32));
  return {
    accountId: signer,
    publicKey: signer,
    signature: mockHash(),
    nonce: btoa(String.fromCharCode(...nonce)),
  };
}
