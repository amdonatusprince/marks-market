import { ed25519 } from "@noble/curves/ed25519";
import {
  BaseMessageSignerWalletAdapter,
  WalletConnectionError,
  WalletNotConnectedError,
  WalletReadyState,
  type WalletName,
} from "@solana/wallet-adapter-base";
import {
  Keypair,
  Transaction,
  VersionedTransaction,
} from "@solana/web3.js";

import { keyBytesFromText } from "@/marks/lib/dev-key";

/** Shown in the sign-in list only while `next dev` is running. */
export const DevKeyWalletName = "Desktop key" as WalletName<"Desktop key">;

const ICON =
  "data:image/svg+xml," +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#c9a227" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="12" r="3.2"/><path d="M11 12h10"/><path d="M17 12v3"/><path d="M20 12v2"/></svg>`,
  );

/**
 * Local testing wallet. It signs with the keypair at
 * ~/Desktop/marks-dev-key.json. It is not registered in production builds.
 */
export class DevKeyWalletAdapter extends BaseMessageSignerWalletAdapter {
  name = DevKeyWalletName;
  url = "about:blank";
  icon = ICON;
  readonly supportedTransactionVersions = new Set(["legacy", 0] as const);
  readyState = WalletReadyState.Installed;
  private _keypair: Keypair | null = null;
  private _connecting = false;

  get publicKey() {
    return this._keypair?.publicKey ?? null;
  }

  get connecting() {
    return this._connecting;
  }

  async autoConnect() {
    await this.connect();
  }

  async connect() {
    if (this.connected || this._connecting) return;
    if (typeof window === "undefined") {
      throw new WalletConnectionError("Open this in a browser.");
    }
    this._connecting = true;
    try {
      const response = await fetch("/api/dev-key", { cache: "no-store" });
      if (!response.ok) {
        throw new Error("The desktop dev key could not be read.");
      }
      const secret = keyBytesFromText(await response.text());
      const keypair = Keypair.fromSecretKey(secret);
      this._keypair = keypair;
      this.emit("connect", keypair.publicKey);
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "That key could not be read.";
      const wrapped = new WalletConnectionError(message, error);
      this.emit("error", wrapped);
      throw wrapped;
    } finally {
      this._connecting = false;
    }
  }

  async disconnect() {
    this._keypair = null;
    this.emit("disconnect");
  }

  async signTransaction<T extends Transaction | VersionedTransaction>(
    transaction: T,
  ): Promise<T> {
    const keypair = this.requireKey();
    if (transaction instanceof VersionedTransaction) {
      transaction.sign([keypair]);
    } else {
      transaction.partialSign(keypair);
    }
    return transaction;
  }

  async signMessage(message: Uint8Array): Promise<Uint8Array> {
    const keypair = this.requireKey();
    return ed25519.sign(message, keypair.secretKey.subarray(0, 32));
  }

  private requireKey() {
    if (!this._keypair) throw new WalletNotConnectedError();
    return this._keypair;
  }
}

