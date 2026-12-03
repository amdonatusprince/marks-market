import { GIFT_GAS } from "@/marks/lib/create-gift";
import {
  HEAVY_GAS,
  ONE_YOCTO,
  ORACLE_FEE,
  type SendOptions,
} from "@/marks/lib/session";
import type { Network } from "@/marks/lib/network";
import type { Market } from "@/marks/lib/rpc";
import { viewMarks } from "@/marks/lib/v2";

/**
 * The chain writes behind every Marks page button. The pages and the agent's
 * client actions both call these, so a write behaves the same from either.
 */
export type Send = (
  methodName: string,
  args: object,
  options?: SendOptions,
) => Promise<string>;

const TRANSFER_GAS = "100000000000000";

/** A landed call can still report a transport error when the status poll gives up. */
const WALLET_RPC =
  /completing the request|server error|-32000|did not finish|broadcast|timed? out/i;

function messageOf(caught: unknown) {
  return caught instanceof Error ? caught.message : String(caught);
}

/**
 * The wallet popup can fail after the transaction is already on chain. When the
 * error is from that poll, wait until the chain value moves and treat it as sent.
 */
async function settle(
  read: () => Promise<string>,
  sendTx: () => Promise<string>,
) {
  const before = await read().catch(() => "");
  try {
    return await sendTx();
  } catch (caught) {
    if (!before || !WALLET_RPC.test(messageOf(caught))) throw caught;
    const started = Date.now();
    while (Date.now() - started < 20_000) {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      const next = await read().catch(() => "");
      if (next && BigInt(next) > BigInt(before)) return "";
    }
    throw caught;
  }
}

export const refreshMark = (send: Send, symbol: string, network: Network) =>
  settle(
    () =>
      viewMarks<Market>(network, "get_market", { symbol }).then(
        (market) => market.mark_updated_ns || "0",
      ),
    () =>
      send("refresh_mark", { symbol }, { deposit: ORACLE_FEE, gas: HEAVY_GAS }),
  );

export const borrowOnPosition = (
  send: Send,
  action: "borrow" | "repay",
  symbol: string,
  amount: bigint,
) => send(action, { symbol, amount: amount.toString() });

export const cancelOrder = (send: Send, symbol: string, orderId: string) =>
  send("cancel_order", { symbol, order_id: orderId });

export const commitMargin = (send: Send, symbol: string, amount: bigint) =>
  send("commit", { symbol, amount: amount.toString() });

export const refundGift = (send: Send, giftId: number) =>
  send("refund_gift", { gift_id: giftId }, { gas: GIFT_GAS });

/** Voids an open gift now. The claim link stops working and the asset comes back. */
export const cancelGift = (send: Send, giftId: number) =>
  send("cancel_gift", { gift_id: giftId }, { gas: GIFT_GAS });

/** Open a gift into the recipient's account. The relayer pays when it is up. */
export async function claimGift(
  send: Send,
  giftId: number,
  recipient: string,
  signature: string,
) {
  const response = await fetch("/api/gift/claim", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      gift_id: giftId,
      recipient,
      signature,
    }),
  });
  const body = (await response.json().catch(() => ({}))) as {
    hash?: string;
    error?: string;
  };
  if (response.ok && body.hash) return body.hash;
  return send(
    "claim_gift",
    { gift_id: giftId, recipient, signature },
    { gas: TRANSFER_GAS },
  );
}

export const depositToMarks = (
  send: Send,
  token: string,
  contract: string,
  amount: bigint,
) =>
  send(
    "ft_transfer_call",
    { receiver_id: contract, amount: amount.toString(), msg: "deposit" },
    { receiverId: token, deposit: ONE_YOCTO, gas: TRANSFER_GAS },
  );

export const withdrawFromMarks = (send: Send, amount: bigint) =>
  send("withdraw", { amount: amount.toString() }, { gas: TRANSFER_GAS });
