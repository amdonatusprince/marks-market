import { Buffer } from "buffer";
import {
  Connection,
  PublicKey,
  Transaction,
  TransactionInstruction,
  type SendOptions,
} from "@solana/web3.js";

import { setPhoenixError, setPhoenixSnapshot } from "@/marks/lib/phoenix-book";
import type { Book, Market } from "@/marks/lib/rpc";

const TOKEN_PROGRAM = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const ASSOCIATED_TOKEN = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const SYSTEM_PROGRAM = new PublicKey("11111111111111111111111111111111");

type PhoenixModule = typeof import("@ellipsis-labs/phoenix-sdk");
type PhoenixClient = Awaited<ReturnType<PhoenixModule["Client"]["create"]>>;
type PhoenixMarket = PhoenixClient["marketStates"] extends Map<string, infer Market>
  ? Market
  : never;

type BookClient = {
  phoenix: PhoenixModule;
  client: PhoenixClient;
};

type CancelKey = {
  market: string;
  side: number;
  priceInTicks: { toString(): string };
  sequence: { toString(): string };
};

function patchBinaryReads() {
  const reads = [
    ["readBigUInt64LE", true, false],
    ["readBigUInt64BE", false, false],
    ["readBigInt64LE", true, true],
    ["readBigInt64BE", false, true],
  ] as const;
  for (const proto of [Buffer.prototype, Uint8Array.prototype]) {
    const target = proto as Record<string, unknown>;
    for (const [name, little, signed] of reads) {
      if (typeof target[name] === "function") continue;
      target[name] = function (this: Uint8Array, offset = 0) {
        const view = new DataView(this.buffer, this.byteOffset, this.byteLength);
        return signed ? view.getBigInt64(offset, little) : view.getBigUint64(offset, little);
      };
    }
  }
}

let book: BookClient | null = null;
let loading: Promise<BookClient> | null = null;
const cancels = new Map<string, CancelKey>();

const PHOENIX_WRITES = new Set<string>();

export function isPhoenixWrite(method: string) {
  return PHOENIX_WRITES.has(method);
}

async function load(connection: Connection) {
  if (book) return book;
  if (!loading) {
    loading = (async () => {
      patchBinaryReads();
      const phoenix = await import("@ellipsis-labs/phoenix-sdk");
      const client = await phoenix.Client.create(connection);
      book = { phoenix, client };
      return book;
    })().catch((error) => {
      loading = null;
      throw error;
    });
  }
  return loading;
}

function atoms(value: number) {
  if (!Number.isFinite(value) || value <= 0) return "0";
  return Math.round(value).toString();
}

function symbolFor(base: string, quote: string, taken: Set<string>) {
  const clean = (text: string) => text.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
  let symbol = `${clean(base)}-PERP`;
  if (taken.has(symbol)) symbol = `${clean(base)}-${clean(quote)}-PERP`;
  taken.add(symbol);
  return symbol;
}

export async function refreshPhoenix(connection: Connection, account: string | null) {
  try {
    const { phoenix, client } = await load(connection);
    await client.refreshAllMarkets();
    const markets: Market[] = [];
    const books: Record<string, Book> = {};
    const rates: Record<string, number> = {};
    const sizes: Record<string, string> = {};
    const traders: Record<string, ReturnType<typeof traderOf>> = {};
    const taken = new Set<string>();
    cancels.clear();
    const now = (Date.now() * 1_000_000).toString();

    for (const [id, config] of client.marketConfigs) {
      const state = client.marketStates.get(id);
      if (!state) continue;
      if (state.data.header.quoteParams.decimals !== 6) continue;
      const symbol = symbolFor(config.baseToken.symbol, config.quoteToken.symbol, taken);
      const tick = Math.max(1, phoenix.toNum(state.data.header.tickSizeInQuoteAtomsPerBaseUnit));
      const ladder = client.getLadder(id, 12);
      const bids = ladder.bids.map((level) => ({
        ticks: phoenix.toNum(level.priceInTicks),
        lots: state.baseLotsToRawBaseUnits(phoenix.toNum(level.sizeInBaseLots)),
      }));
      const asks = ladder.asks.map((level) => ({
        ticks: phoenix.toNum(level.priceInTicks),
        lots: state.baseLotsToRawBaseUnits(phoenix.toNum(level.sizeInBaseLots)),
      }));
      const mark = mid(bids[0]?.ticks, asks[0]?.ticks);
      const openInterest = [...bids, ...asks].reduce((sum, level) => sum + level.lots, 0);
      markets.push({
        symbol,
        category: "crypto",
        tick_size: String(tick),
        initial_margin_bps: 10_000,
        maintenance_margin_bps: 10_000,
        max_funding_bps: 0,
        mark_ticks: mark,
        index_ticks: mark,
        insurance: "0",
        open_interest_lots: Math.round(openInterest),
        volume_quote: "0",
        funding_index: "0",
        funding_interval_ns: "3600000000000",
        bad_debt: "0",
        asset_id: config.baseToken.symbol.toLowerCase(),
        mark_updated_ns: now,
      });
      books[symbol] = { bids, asks };
      rates[symbol] = 0;
      sizes[symbol] = `1 ${config.baseToken.symbol}`;
      if (account) {
        traders[`${account}:${symbol}`] = traderOf(
          phoenix,
          client,
          state,
          account,
          symbol,
          id,
          mark,
          tick,
        );
      }
    }

    let walletQuote = "0";
    if (account) {
      const first = client.marketConfigs.values().next().value;
      if (first && first.quoteToken) {
        walletQuote = await quoteBalance(connection, account, first.quoteToken.mint);
      }
      for (const trader of Object.values(traders)) trader.unallocated = walletQuote;
    }

    setPhoenixSnapshot({ markets, books, rates, traders, sizes });
  } catch (error) {
    setPhoenixError(error instanceof Error ? error.message : "The book could not be read.");
    throw error;
  }
}

function mid(bid?: number, ask?: number) {
  if (bid && ask) return Math.round((bid + ask) / 2);
  return bid || ask || 0;
}

function traderOf(
  phoenix: PhoenixModule,
  client: PhoenixClient,
  state: PhoenixMarket,
  account: string,
  symbol: string,
  market: string,
  mark: number,
  tick: number,
) {
  const seat = state.data.traders.get(account);
  const quoteLots = seat
    ? phoenix.toNum(seat.quoteLotsFree) + phoenix.toNum(seat.quoteLotsLocked)
    : 0;
  const baseLots = seat
    ? phoenix.toNum(seat.baseLotsFree) + phoenix.toNum(seat.baseLotsLocked)
    : 0;
  const collateral = atoms(state.quoteLotsToQuoteAtoms(quoteLots));
  const position = state.baseLotsToRawBaseUnits(baseLots);
  const entry = (mark * tick).toString();
  const l3 = client.getL3Book(market, 40);
  const orders = [...l3.bids, ...l3.asks]
    .filter((order) => order.makerPubkey === account)
    .map((order) => {
      const id = order.orderSequenceNumber.toString();
      cancels.set(`${symbol}:${id}`, {
        market,
        side: order.side,
        priceInTicks: order.priceInTicks,
        sequence: order.orderSequenceNumber,
      });
      return {
        id,
        side: order.side === phoenix.Side.Bid ? ("bid" as const) : ("ask" as const),
        lots: state.baseLotsToRawBaseUnits(phoenix.toNum(order.sizeInBaseLots)),
        ticks: phoenix.toNum(order.priceInTicks),
      };
    });
  const openBid = orders.filter((order) => order.side === "bid").reduce((sum, order) => sum + order.lots, 0);
  const openAsk = orders.filter((order) => order.side === "ask").reduce((sum, order) => sum + order.lots, 0);
  return {
    collateral,
    base_lots: position,
    free_collateral: collateral,
    unallocated: "0",
    open_bid_lots: openBid,
    open_ask_lots: openAsk,
    entry_quote_per_lot: entry,
    equity: collateral,
    unrealized_pnl: "0",
    debt: "0",
    borrow_limit: "0",
    orders,
  };
}

async function quoteBalance(connection: Connection, account: string, mint: string) {
  const owner = new PublicKey(account);
  const tokenMint = new PublicKey(mint);
  const [address] = PublicKey.findProgramAddressSync(
    [owner.toBuffer(), TOKEN_PROGRAM.toBuffer(), tokenMint.toBuffer()],
    ASSOCIATED_TOKEN,
  );
  const info = await connection.getTokenAccountBalance(address).catch(() => null);
  return info?.value.amount ?? "0";
}

type Call = { methodName: string; args: Record<string, unknown> };

export async function tradeOnPhoenix(
  connection: Connection,
  traderKey: PublicKey,
  send: (transaction: Transaction, connection: Connection, options?: SendOptions) => Promise<string>,
  calls: Call[],
) {
  const live = calls.filter((call) => call.methodName !== "refresh_mark");
  if (live.length === 0) return "refreshed";
  const { phoenix, client } = await load(connection);
  const instructions: TransactionInstruction[] = [];
  for (const call of live) {
    instructions.push(
      ...(await instructionsFor(connection, phoenix, client, traderKey, call)),
    );
  }
  const transaction = new Transaction().add(...instructions);
  transaction.feePayer = traderKey;
  const { blockhash } = await connection.getLatestBlockhash("confirmed");
  transaction.recentBlockhash = blockhash;
  const signature = await send(transaction, connection);
  await refreshPhoenix(connection, traderKey.toBase58()).catch(() => undefined);
  return signature;
}

async function instructionsFor(
  connection: Connection,
  phoenix: PhoenixModule,
  client: BookClient["client"],
  trader: PublicKey,
  call: Call,
): Promise<TransactionInstruction[]> {
  const symbol = String(call.args.symbol ?? "");
  const found = marketBySymbol(client, symbol);
  if (!found) throw new Error(`${symbol} is not on the book.`);
  const { id, state, config } = found;
  const instructions: TransactionInstruction[] = [];
  await ensureTokenAccounts(connection, instructions, trader, config.baseToken.mint, config.quoteToken.mint);
  if (!state.data.traders.has(trader.toBase58())) {
    instructions.push(state.createRequestSeatInstruction(trader, trader));
  }

  if (call.methodName === "commit") {
    const lots = state.quoteAtomsToQuoteLots(Number(call.args.amount ?? 0));
    if (lots > 0) {
      instructions.push(
        state.createDepositFundsInstruction(
          { depositFundsParams: { quoteLotsToDeposit: lots, baseLotsToDeposit: 0 } },
          trader,
        ),
      );
    }
    return instructions;
  }

  if (call.methodName === "cancel_order") {
    const key = cancels.get(`${symbol}:${String(call.args.order_id)}`);
    if (!key) throw new Error("That order is not on the book.");
    instructions.push(
      state.createCancelMultipleOrdersByIdInstruction(
        {
          params: {
            orders: [
              {
                side: key.side as PhoenixModule["Side"]["Bid"],
                priceInTicks: key.priceInTicks,
                orderSequenceNumber: key.sequence,
              },
            ],
          },
        },
        trader,
      ),
    );
    return instructions;
  }

  const side = String(call.args.side) === "ask" ? phoenix.Side.Ask : phoenix.Side.Bid;
  const ticks = Number(call.args.ticks);
  const lots = Number(call.args.lots);
  const tick = phoenix.toNum(state.data.header.tickSizeInQuoteAtomsPerBaseUnit);
  const price = (ticks * tick) / 1_000_000;
  if (lots <= 0 || price <= 0) throw new Error("The order size is below one contract.");
  const kind = String(call.args.kind ?? "limit");
  if (kind === "immediate_or_cancel") {
    instructions.push(
      state.getImmediateOrCancelOrderInstructionfromTemplate(trader, {
        side,
        priceAsFloat: price,
        sizeInBaseUnits: side === phoenix.Side.Ask ? lots : 0,
        sizeInQuoteUnits: side === phoenix.Side.Bid ? (lots * price) : 0,
        minBaseUnitsToFill: 0,
        minQuoteUnitsToFill: 0,
        selfTradeBehavior: phoenix.SelfTradeBehavior.Abort,
        clientOrderId: 0,
        useOnlyDepositedFunds: false,
      }),
    );
    return instructions;
  }
  const deposited = side === phoenix.Side.Bid;
  const template = {
    side,
    priceAsFloat: price,
    sizeInBaseUnits: lots,
    clientOrderId: 0,
    useOnlyDepositedFunds: deposited,
  };
  instructions.push(
    kind === "post_only"
      ? state.getPostOnlyOrderInstructionfromTemplate(trader, {
          ...template,
          rejectPostOnly: true,
        })
      : state.getLimitOrderInstructionfromTemplate(trader, {
          ...template,
          selfTradeBehavior: phoenix.SelfTradeBehavior.Abort,
        }),
  );
  return instructions;
}

function marketBySymbol(client: BookClient["client"], symbol: string) {
  const taken = new Set<string>();
  for (const [id, config] of client.marketConfigs) {
    const state = client.marketStates.get(id);
    if (!state || state.data.header.quoteParams.decimals !== 6) continue;
    const name = symbolFor(config.baseToken.symbol, config.quoteToken.symbol, taken);
    if (name === symbol) return { id, state, config };
  }
  return null;
}

async function ensureTokenAccounts(
  connection: Connection,
  instructions: TransactionInstruction[],
  owner: PublicKey,
  baseMint: string,
  quoteMint: string,
) {
  for (const mint of [baseMint, quoteMint]) {
    const mintKey = new PublicKey(mint);
    const [address] = PublicKey.findProgramAddressSync(
      [owner.toBuffer(), TOKEN_PROGRAM.toBuffer(), mintKey.toBuffer()],
      ASSOCIATED_TOKEN,
    );
    const info = await connection.getAccountInfo(address);
    if (info) continue;
    instructions.push(
      new TransactionInstruction({
        programId: ASSOCIATED_TOKEN,
        keys: [
          { pubkey: owner, isSigner: true, isWritable: true },
          { pubkey: address, isSigner: false, isWritable: true },
          { pubkey: owner, isSigner: false, isWritable: false },
          { pubkey: mintKey, isSigner: false, isWritable: false },
          { pubkey: SYSTEM_PROGRAM, isSigner: false, isWritable: false },
          { pubkey: TOKEN_PROGRAM, isSigner: false, isWritable: false },
        ],
        data: Buffer.from([1]),
      }),
    );
  }
}
