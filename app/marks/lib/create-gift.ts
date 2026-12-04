import { atomsFromDollars } from "@/marks/lib/format";
import { giftLink, newClaimKey, sealNote, signBytes } from "@/marks/lib/gift-key";
import { registerMessage } from "@/marks/lib/ledger";
import { holdSecret, saveLink, storageWorks } from "@/marks/lib/gift-vault";
import type { SendOptions } from "@/marks/lib/session";
import type { Network } from "@/marks/lib/network";
import type { Gift, GiftAsset } from "@/marks/lib/v2";
import { fee, viewMarks } from "@/marks/lib/v2";

export const GIFT_GAS = "100000000000000";
const ZERO = BigInt(0);

export type GiftKind = "usdc" | "position";

export type SendGiftInput = {
  kind: GiftKind;
  amount?: string;
  assetId?: string;
  symbol?: string;
  days?: 7 | 30 | 90;
  note?: string;
};

type Send = (
  methodName: string,
  args: object,
  options?: SendOptions,
) => Promise<string>;

export type GiftPlan = {
  asset: GiftAsset;
  spend: bigint;
  fee: bigint;
  balance: bigint;
};

/** Reads the chain and checks the Marks balance before anything is signed. */
export async function prepareGift(opts: {
  account: string;
  network: Network;
  input: SendGiftInput;
}): Promise<GiftPlan> {
  const { asset, spend, value } = await planGift(
    opts.network,
    opts.account,
    opts.input,
  );
  const giftFee = fee(value);
  const trader = await viewMarks<{ unallocated?: string }>(
    opts.network,
    "get_trader",
    { symbol: "SOL-PERP", account_id: opts.account },
  ).catch(() => null);
  const balance = BigInt(trader?.unallocated ?? "0");
  if (spend + giftFee > balance) {
    throw new Error(
      `The Marks balance is ${dollarText(balance)} and this gift needs ${dollarText(spend + giftFee)}.`,
    );
  }
  return { asset, spend, fee: giftFee, balance };
}

function dollarText(atoms: bigint) {
  return `$${(Number(atoms) / 1e6).toFixed(2)}`;
}

export async function submitGift(opts: {
  account: string;
  network: Network;
  contract: string;
  origin: string;
  send: Send;
  asset: GiftAsset;
  days: 7 | 30 | 90;
  note: string;
  quote?: string;
  onStep?: (step: string) => void;
}): Promise<{ giftId: number; link: string; tx: string; asset: GiftAsset }> {
  if (!storageWorks()) {
    throw new Error(
      "This browser blocked local storage, so a gift link cannot be kept.",
    );
  }
  const { secret, claimKey } = newClaimKey(opts.contract, opts.account);
  const keyProof = signBytes(secret, registerMessage(opts.account));
  holdSecret(opts.contract, opts.account, claimKey, secret);
  opts.onStep?.("Sealing your note");
  const sealed = await sealNote(secret, opts.note);
  const asset = opts.asset;
  opts.onStep?.("Locking the gift");
  const tx = await opts.send(
    "create_gift",
    {
      asset,
      claim_key: claimKey,
      key_proof: keyProof,
      expiry_days: opts.days,
      note: sealed,
      quote: opts.quote ?? "0",
    },
    { gas: GIFT_GAS },
  );
  return finish(opts, claimKey, secret, tx, asset);
}

async function finish(
  opts: {
    account: string;
    network: Network;
    contract: string;
    origin: string;
    onStep?: (step: string) => void;
  },
  claimKey: string,
  secret: string,
  tx: string,
  asset: GiftAsset,
) {
  opts.onStep?.("Finding your gift");
  const gift = await waitForGift(opts.network, opts.account, claimKey);
  const link = giftLink(opts.origin, gift.id, secret);
  saveLink(opts.contract, opts.account, claimKey, gift.id, link);
  return { giftId: gift.id, link, tx, asset };
}

async function planGift(
  network: Network,
  account: string,
  input: SendGiftInput,
): Promise<{ asset: GiftAsset; spend: bigint; value: bigint }> {
  if (input.kind === "usdc") {
    const amount = atomsFromDollars(input.amount ?? "");
    if (!amount || amount <= ZERO) {
      throw new Error("Enter how many dollars of USDC to gift, such as 25.");
    }
    return {
      asset: { kind: "usdc", amount: amount.toString() },
      spend: amount,
      value: amount,
    };
  }
  const symbol = (input.symbol ?? "").trim().toUpperCase();
  if (!symbol) {
    throw new Error(
      "Name the market whose position to gift, such as SOL-PERP.",
    );
  }
  const trader = await viewMarks<{
    base_lots: number;
    gift_id?: number | null;
    equity?: string;
  }>(network, "get_trader", {
    symbol,
    account_id: account,
  }).catch(() => null);
  if (!trader || trader.base_lots === 0) {
    throw new Error(`You have no open position on ${symbol} to gift.`);
  }
  if (trader.gift_id != null) {
    throw new Error(`${symbol} is already locked in a gift.`);
  }
  return {
    asset: { kind: "position", symbol },
    spend: ZERO,
    value: BigInt(trader.equity ?? "0"),
  };
}

async function waitForGift(
  network: Network,
  account: string,
  claimKey: string,
) {
  let gift: Gift | undefined;
  for (let attempt = 0; attempt < 6 && !gift; attempt += 1) {
    const sent = await viewMarks<Gift[]>(network, "get_gifts_sent", {
      account_id: account,
    });
    gift = sent.find((item) => item.claim_key === claimKey);
    if (!gift) await new Promise((resolve) => setTimeout(resolve, 1500));
  }
  if (!gift) {
    throw new Error(
      "The gift was sent, but it is not listed yet. Reload in a minute.",
    );
  }
  return gift;
}
