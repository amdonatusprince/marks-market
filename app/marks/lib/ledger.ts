import { sha256 } from "@noble/hashes/sha256";
import {
  ComputeBudgetProgram,
  Connection,
  Ed25519Program,
  PublicKey,
  SystemProgram,
  SYSVAR_INSTRUCTIONS_PUBKEY,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";

import { phoenixMarket } from "@/marks/lib/phoenix-book";
import { rpcEndpoint } from "@/marks/lib/phoenix";
import {
  DEVNET_USDC_MINT,
  MARKS_PROGRAM_ID,
} from "@/marks/lib/network";
import type { Trader } from "@/marks/lib/rpc";
import type { Gift, GiftAsset, Pool } from "@/marks/lib/v2";

const PROGRAM = new PublicKey(MARKS_PROGRAM_ID);
const MINT = new PublicKey(DEVNET_USDC_MINT);
const TOKEN = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const ASSOCIATED = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");

const TAG_SEAT = 10;
const TAG_BOOK = 11;
const TAG_MARK = 12;
const TAG_GIFT = 8;
const UNIT = 1_000_000n;

const WRITES = new Set([
  "ft_transfer_call",
  "withdraw",
  "commit",
  "supply",
  "place_order",
  "borrow",
  "repay",
  "create_gift",
  "claim_gift",
  "cancel_gift",
  "refund_gift",
  "ledger_offer",
  "ledger_cancel_offer",
  "ledger_take",
  "ledger_settle_option",
  "buy_shares",
  "sell_shares",
  "borrow_shares",
  "repay_shares",
]);

const READS = new Set([
  "get_trader",
  "get_pool",
  "get_gift",
  "get_gifts_sent",
  "get_gifts_received",
  "ft_balance_of",
  "get_holdings",
  "get_share_loans",
]);

type Call = { methodName: string; args: Record<string, unknown> };
type SendTransaction = (
  transaction: VersionedTransaction,
  connection: Connection,
) => Promise<string>;

const cache = new Map<string, { at: number; data: Uint8Array | null }>();
const waiters = new Map<
  string,
  { address: PublicKey; resolvers: ((data: Uint8Array | null) => void)[] }
>();
let connection: Connection | null = null;
let flushing = false;

export function isLedgerWrite(method: string) {
  return WRITES.has(method);
}

export function isLedgerRead(method: string) {
  return READS.has(method);
}

export function registerMessage(sender: string) {
  const message = new Uint8Array(84);
  message.set(new TextEncoder().encode("marks-gift-register:"));
  message.set(PROGRAM.toBytes(), 20);
  message.set(new PublicKey(sender).toBytes(), 52);
  return message;
}

export function claimMessage(giftId: number, recipient: string) {
  const message = new Uint8Array(89);
  message.set(new TextEncoder().encode("marks-gift-claim:"));
  message.set(PROGRAM.toBytes(), 17);
  message.set(le(BigInt(giftId)), 49);
  message.set(new PublicKey(recipient).toBytes(), 57);
  return message;
}

function rpc() {
  connection ??= new Connection(rpcEndpoint(), {
    commitment: "confirmed",
    disableRetryOnRateLimit: true,
  });
  return connection;
}

function invalidate() {
  cache.clear();
}

function load(address: PublicKey) {
  const key = address.toBase58();
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < 1_500) return Promise.resolve(hit.data);
  return new Promise<Uint8Array | null>((resolve) => {
    const row = waiters.get(key) ?? { address, resolvers: [] };
    row.resolvers.push(resolve);
    waiters.set(key, row);
    if (!flushing) {
      flushing = true;
      queueMicrotask(() => {
        void flushAccounts();
      });
    }
  });
}

async function flushAccounts() {
  const rows = [...waiters.values()];
  waiters.clear();
  flushing = false;
  try {
    for (let index = 0; index < rows.length; index += 100) {
      const slice = rows.slice(index, index + 100);
      const infos = await rpc().getMultipleAccountsInfo(
        slice.map((row) => row.address),
        "confirmed",
      );
      slice.forEach((row, offset) => {
        const data = infos[offset]?.data ?? null;
        cache.set(row.address.toBase58(), { at: Date.now(), data });
        for (const resolve of row.resolvers) resolve(data);
      });
    }
  } catch {
    for (const row of rows) {
      for (const resolve of row.resolvers) resolve(null);
    }
  }
}

function derive(seeds: Uint8Array[]) {
  return PublicKey.findProgramAddressSync(seeds, PROGRAM)[0];
}

function textSeed(value: string) {
  return new TextEncoder().encode(value);
}

function hashSymbol(symbol: string) {
  return sha256(textSeed(symbol));
}

function deskAddress() {
  return derive([textSeed("desk")]);
}

function seatAddress(trader: PublicKey) {
  return derive([textSeed("seat"), trader.toBytes()]);
}

function bookAddress(trader: PublicKey, symbol: string) {
  return derive([textSeed("book"), trader.toBytes(), hashSymbol(symbol)]);
}

function markAddress(symbol: string) {
  return derive([textSeed("mark"), hashSymbol(symbol)]);
}

function shareDeskAddress() {
  return derive([textSeed("share-desk")]);
}

function holdingAddress(trader: PublicKey, symbol: string) {
  return derive([textSeed("holding"), trader.toBytes(), hashSymbol(symbol)]);
}

function loanAddress(trader: PublicKey, symbol: string) {
  return derive([textSeed("share-loan"), trader.toBytes(), hashSymbol(symbol)]);
}

function giftAddress(id: bigint) {
  return derive([textSeed("gift"), le(id)]);
}

function keyAddress(claimKey: Uint8Array) {
  return derive([textSeed("key"), claimKey]);
}

function associated(owner: PublicKey) {
  return PublicKey.findProgramAddressSync(
    [owner.toBytes(), TOKEN.toBytes(), MINT.toBytes()],
    ASSOCIATED,
  )[0];
}

function le(value: bigint) {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, value, true);
  return out;
}

function leSigned(value: bigint) {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigInt64(0, value, true);
  return out;
}

function u16(value: number) {
  const out = new Uint8Array(2);
  new DataView(out.buffer).setUint16(0, value, true);
  return out;
}

function u32(value: number) {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, value, true);
  return out;
}

function encodeString(value: string) {
  const bytes = textSeed(value);
  return concat(u32(bytes.length), bytes);
}

function encodeBytes(bytes: Uint8Array) {
  return concat(u32(bytes.length), bytes);
}

function concat(...parts: Uint8Array[]) {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function readU64(data: Uint8Array, at: number) {
  return new DataView(data.buffer, data.byteOffset, data.byteLength).getBigUint64(at, true);
}

function readI64(data: Uint8Array, at: number) {
  return new DataView(data.buffer, data.byteOffset, data.byteLength).getBigInt64(at, true);
}

function discriminant(name: string) {
  return sha256(textSeed(`global:${name}`)).slice(0, 8);
}

function instruction(name: string, data: Uint8Array, keys: TransactionInstruction["keys"]) {
  return new TransactionInstruction({
    programId: PROGRAM,
    keys,
    data: Buffer.from(concat(discriminant(name), data)),
  });
}

const signer = (pubkey: PublicKey) => ({ pubkey, isSigner: true, isWritable: true });
const write = (pubkey: PublicKey) => ({ pubkey, isSigner: false, isWritable: true });
const read = (pubkey: PublicKey) => ({ pubkey, isSigner: false, isWritable: false });

function blankTrader(balance = 0n): Trader {
  return {
    collateral: "0",
    base_lots: 0,
    free_collateral: "0",
    unallocated: balance.toString(),
    open_bid_lots: 0,
    open_ask_lots: 0,
    liquidation_quote_per_lot: null,
    entry_quote_per_lot: "0",
    equity: "0",
    unrealized_pnl: "0",
    debt: "0",
    borrow_limit: "0",
    gift_id: null,
    stop_quote: null,
    take_quote: null,
    orders: [],
  };
}

function feeOf(amount: bigint) {
  return (amount * 100n + 9_999n) / 10_000n;
}

function borrowRoom(equity: bigint) {
  if (equity <= 0n) return 0n;
  const half = equity / 2n;
  let principal = (half * 100n) / 101n;
  while (principal > 0n && principal + feeOf(principal) > half) principal -= 1n;
  return principal;
}

function pnlOf(base: bigint, entry: bigint, mark: bigint) {
  if (base === 0n || entry === 0n || mark === 0n) return 0n;
  return ((mark - entry) * base) / UNIT;
}

function liquidation(collateral: bigint, debt: bigint, base: bigint, entry: bigint) {
  if (base === 0n || entry === 0n) return null;
  const quote = entry + ((debt - collateral) * UNIT) / base;
  if (quote <= 0n) return null;
  return quote.toString();
}

async function readTrader(args: Record<string, unknown>): Promise<Trader> {
  const account = String(args.account_id ?? "");
  const symbol = String(args.symbol ?? "");
  if (!account) return blankTrader();
  const trader = new PublicKey(account);
  const [seat, book, mark] = await Promise.all([
    load(seatAddress(trader)),
    symbol ? load(bookAddress(trader, symbol)) : Promise.resolve(null),
    symbol ? load(markAddress(symbol)) : Promise.resolve(null),
  ]);
  const balance = seat && seat[0] === TAG_SEAT ? readU64(seat, 2) : 0n;
  if (!book || book[0] !== TAG_BOOK) return blankTrader(balance);
  const base = readI64(book, 4);
  const entry = readU64(book, 12);
  const collateral = readU64(book, 20);
  const debt = readU64(book, 28);
  const frozen = book[2] === 1;
  const markQuote = mark && mark[0] === TAG_MARK ? readU64(mark, 2) : entry;
  const pnl = pnlOf(base, entry, markQuote);
  const equity = collateral + pnl - debt;
  const contracts = Number(base) / 1_000_000;
  return {
    collateral: collateral.toString(),
    base_lots: contracts,
    free_collateral: (equity > 0n ? equity : 0n).toString(),
    unallocated: balance.toString(),
    open_bid_lots: 0,
    open_ask_lots: 0,
    liquidation_quote_per_lot: liquidation(collateral, debt, base, entry),
    entry_quote_per_lot: entry.toString(),
    equity: equity.toString(),
    unrealized_pnl: pnl.toString(),
    debt: debt.toString(),
    borrow_limit: borrowRoom(equity).toString(),
    gift_id: frozen ? Number(readU64(book, 52)) : null,
    stop_quote: readU64(book, 36) > 0n ? readU64(book, 36).toString() : null,
    take_quote: readU64(book, 44) > 0n ? readU64(book, 44).toString() : null,
    orders: [],
  };
}

async function readPool(): Promise<Pool> {
  const data = await load(deskAddress());
  if (!data || data[0] !== 1 || data.length < 122) {
    return { cash: "0", lent: "0", fees: "0", bad_debt: "0" };
  }
  return {
    cash: readU64(data, 2).toString(),
    lent: readU64(data, 10).toString(),
    fees: readU64(data, 18).toString(),
    bad_debt: readU64(data, 26).toString(),
  };
}

function decodeGift(data: Uint8Array): Gift | null {
  if (data.length < 300 || data[0] !== TAG_GIFT) return null;
  const kind = data[74];
  const amount = readU64(data, 75);
  const assetBytes = data.slice(83, 115);
  let asset: GiftAsset;
  if (kind === 2) {
    const len = assetBytes[0] ?? 0;
    asset = {
      kind: "position",
      symbol: new TextDecoder().decode(assetBytes.slice(1, 1 + len)),
      equity: amount > 0n ? amount.toString() : undefined,
    };
  } else if (kind === 1) {
    const len = assetBytes[0] ?? 0;
    asset = {
      kind: "shares",
      asset_id: new TextDecoder().decode(assetBytes.slice(1, 1 + len)),
      units: amount.toString(),
    };
  } else {
    asset = { kind: "usdc", amount: amount.toString() };
  }
  const statusByte = data[1] ?? 0;
  const status = statusByte === 1 ? "claimed" : statusByte === 2 ? "refunded" : statusByte === 3 ? "voided" : "open";
  const recipient = new PublicKey(data.slice(139, 171)).toBase58();
  const noteLen = data[171] ?? 0;
  return {
    id: Number(readU64(data, 2)),
    sender: new PublicKey(data.slice(10, 42)).toBase58(),
    claim_key: toHex(data.slice(42, 74)),
    asset,
    fee: readU64(data, 115).toString(),
    created_ns: Number(readI64(data, 123)) * 1_000_000_000,
    expiry_ns: Number(readI64(data, 131)) * 1_000_000_000,
    note: new TextDecoder().decode(data.slice(172, 172 + noteLen)),
    status,
    recipient: recipient === PublicKey.default.toBase58() ? null : recipient,
    closed_ns: 0,
  };
}

function toHex(bytes: Uint8Array) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function fromHex(hex: string) {
  const out = new Uint8Array(hex.length / 2);
  for (let index = 0; index < out.length; index += 1) {
    out[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
  }
  return out;
}

async function giftsWhere(offset: number, owner: PublicKey) {
  const accounts = await rpc().getProgramAccounts(PROGRAM, {
    commitment: "confirmed",
    filters: [
      { dataSize: 300 },
      { memcmp: { offset: 0, bytes: base58(Uint8Array.of(TAG_GIFT)) } },
      { memcmp: { offset, bytes: owner.toBase58() } },
    ],
  });
  return accounts
    .map((item) => decodeGift(item.account.data))
    .filter((gift): gift is Gift => gift !== null)
    .sort((left, right) => right.id - left.id);
}

const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

function base58(source: Uint8Array) {
  const digits = [0];
  for (const byte of source) {
    let carry = byte;
    for (let index = 0; index < digits.length; index += 1) {
      const digit = digits[index] ?? 0;
      carry += digit << 8;
      digits[index] = carry % 58;
      carry = Math.floor(carry / 58);
    }
    while (carry > 0) {
      digits.push(carry % 58);
      carry = Math.floor(carry / 58);
    }
  }
  let zeros = 0;
  while (zeros < source.length && source[zeros] === 0) zeros += 1;
  return "1".repeat(zeros) + digits.reverse().map((digit) => ALPHABET[digit] ?? "").join("");
}

export async function readLedger<T>(method: string, args: Record<string, unknown> = {}): Promise<T> {
  if (method === "get_trader") return readTrader(args) as T;
  if (method === "get_pool") return readPool() as T;
  if (method === "get_gift") {
    const data = await load(giftAddress(BigInt(String(args.gift_id ?? "0"))));
    return (data ? decodeGift(data) : null) as T;
  }
  if (method === "get_gifts_sent") {
    return giftsWhere(10, new PublicKey(String(args.account_id))) as T;
  }
  if (method === "get_gifts_received") {
    return giftsWhere(139, new PublicKey(String(args.account_id))) as T;
  }
  if (method === "ft_balance_of") {
    try {
      const balance = await rpc().getTokenAccountBalance(associated(new PublicKey(String(args.account_id))));
      return balance.value.amount as T;
    } catch {
      return "0" as T;
    }
  }
  if (method === "get_holdings" || method === "get_share_loans") return [] as T;
  throw new Error(`${method} is not on the Marks ledger.`);
}

function atoms(value: unknown) {
  const amount = BigInt(String(value ?? "0"));
  if (amount <= 0n) throw new Error("Enter an amount.");
  return amount;
}

function dollars(value: unknown) {
  const amount = Number(value);
  if (!(amount > 0)) return 0n;
  return BigInt(Math.round(amount * 1_000_000));
}

function liveQuote(symbol: string, ticks: number) {
  const market = phoenixMarket(symbol);
  if (!market || market.mark_ticks <= 0) {
    throw new Error("The book is still loading.");
  }
  const mark = market.mark_ticks;
  if (ticks > 0) {
    const bid = ticks >= mark;
    const ask = ticks <= mark;
    if (!bid && !ask) throw new Error("The price does not cross the mark.");
  }
  return BigInt(mark) * BigInt(market.tick_size);
}

function createTokenAccount(payer: PublicKey, owner: PublicKey) {
  return new TransactionInstruction({
    programId: ASSOCIATED,
    keys: [
      signer(payer),
      write(associated(owner)),
      read(owner),
      read(MINT),
      read(SystemProgram.programId),
      read(TOKEN),
    ],
    data: Buffer.from([1]),
  });
}

async function authorityOf() {
  const data = await load(deskAddress());
  if (!data || data[0] !== 1 || data.length < 122) return null;
  return new PublicKey(data.slice(90, 122));
}

async function nextGift() {
  const data = await load(deskAddress());
  if (!data || data[0] !== 1 || data.length < 58) {
    throw new Error("Deposit USDC into Marks before sending a gift.");
  }
  return readU64(data, 50);
}

function amountData(amount: bigint) {
  return le(amount);
}

const TAG_HOLDING = 14;

export type StockHolding = { symbol: string; units: bigint; locked: bigint };

export type StockLoan = { symbol: string; units: bigint; debt: bigint };

const TAG_LOAN = 15;

/** Holdings with a non-zero balance. Symbols are the catalog tickers, such as NVDA. */
export async function holdingsOf(owner: string, symbols: string[]) {
  if (!owner || symbols.length === 0) return [] as StockHolding[];
  const trader = new PublicKey(owner);
  const found: StockHolding[] = [];
  for (let index = 0; index < symbols.length; index += 100) {
    const slice = symbols.slice(index, index + 100);
    const accounts = await rpc().getMultipleAccountsInfo(
      slice.map((symbol) => holdingAddress(trader, symbol)),
      "confirmed",
    );
    accounts.forEach((account, offset) => {
      const data = account?.data;
      if (!data || data.length < 18 || data[0] !== TAG_HOLDING) return;
      const units = readU64(data, 2);
      const locked = readU64(data, 10);
      if (units === 0n && locked === 0n) return;
      found.push({ symbol: slice[offset] ?? "", units, locked });
    });
  }
  return found;
}

export async function loansOf(owner: string, symbols: string[]) {
  if (!owner || symbols.length === 0) return [] as StockLoan[];
  const trader = new PublicKey(owner);
  const found: StockLoan[] = [];
  for (let index = 0; index < symbols.length; index += 100) {
    const slice = symbols.slice(index, index + 100);
    const accounts = await rpc().getMultipleAccountsInfo(
      slice.map((symbol) => loanAddress(trader, symbol)),
      "confirmed",
    );
    accounts.forEach((account, offset) => {
      const data = account?.data;
      if (!data || data.length < 18 || data[0] !== TAG_LOAN) return;
      const units = readU64(data, 2);
      const debt = readU64(data, 10);
      if (units === 0n && debt === 0n) return;
      found.push({ symbol: slice[offset] ?? "", units, debt });
    });
  }
  return found;
}

export async function sendLedger(
  trader: PublicKey,
  calls: Call[],
  sendTransaction: SendTransaction,
) {
  if (calls.length === 0) throw new Error("Nothing to send.");
  const connection = rpc();
  const desk = deskAddress();
  const seat = seatAddress(trader);
  const authority = await authorityOf();
  const instructions: TransactionInstruction[] = [
    ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }),
  ];
  const stockCall = calls.find((call) => {
    if (call.methodName === "buy_shares" || call.methodName === "sell_shares" || call.methodName === "borrow_shares") {
      return true;
    }
    const asset = call.args.asset as { kind?: string } | undefined;
    return (
      call.methodName === "create_gift" &&
      (asset?.kind === "shares" || asset?.kind === "position")
    );
  });
  if (stockCall) {
    const asset = stockCall.args.asset as { kind?: string; asset_id?: string; symbol?: string } | undefined;
    if (!authority) throw new Error("Deposit USDC into Marks before buying a stock.");
    if (!authority.equals(trader)) {
      throw new Error(
        asset?.kind === "position"
          ? "The desk posts this mark. Sign in with the desk wallet."
          : "The desk posts this stock price. Sign in with the desk wallet.",
      );
    }
    const symbol = String(
      stockCall.args.symbol ??
        (asset?.kind === "shares" ? asset.asset_id : asset?.kind === "position" ? asset.symbol : "") ??
        "",
    ).toUpperCase();
    const quote =
      asset?.kind === "position" ? liveQuote(symbol, 0) : BigInt(String(stockCall.args.quote ?? "0"));
    if (quote <= 0n) throw new Error("The stock price is still loading.");
    instructions.push(
      instruction(
        "ledger_mark",
        concat(encodeString(symbol), le(quote)),
        [signer(trader), write(desk), write(markAddress(symbol)), read(SystemProgram.programId)],
      ),
    );
  }
  const markCall = calls.find(
    (call) =>
      call.methodName === "place_order" ||
      call.methodName === "borrow" ||
      call.methodName === "ledger_settle_option",
  );
  if (markCall) {
    if (!authority) throw new Error("Deposit USDC into Marks before trading.");
    const symbol = String(markCall.args.symbol ?? "");
    if (authority.equals(trader)) {
      const ticks = Number(markCall.args.ticks ?? 0);
      instructions.push(
        instruction(
          "ledger_mark",
          concat(encodeString(symbol), le(liveQuote(symbol, Number.isFinite(ticks) ? ticks : 0))),
          [signer(trader), write(desk), write(markAddress(symbol)), read(SystemProgram.programId)],
        ),
      );
    }
  }
  for (const call of calls) {
    instructions.push(...(await instructionsFor(trader, desk, seat, call)));
  }
  const blockhash = await connection.getLatestBlockhash("confirmed");
  const message = new TransactionMessage({
    payerKey: trader,
    recentBlockhash: blockhash.blockhash,
    instructions,
  }).compileToV0Message();
  const transaction = new VersionedTransaction(message);
  const simulated = await connection.simulateTransaction(transaction, {
    sigVerify: false,
    replaceRecentBlockhash: true,
  });
  if (simulated.value.err) {
    throw new Error(messageOf(simulated.value.logs, simulated.value.err));
  }
  const signature = await sendTransaction(transaction, connection);
  await confirmSignature(connection, signature, blockhash.lastValidBlockHeight);
  invalidate();
  return signature;
}

/** Poll the signature over HTTP. The browser has no websocket to the RPC. */
async function confirmSignature(
  connection: Connection,
  signature: string,
  lastValidBlockHeight: number,
) {
  for (;;) {
    const status = await connection.getSignatureStatus(signature);
    const value = status.value;
    if (value?.err) {
      throw new Error(messageOf(null, value.err));
    }
    const reached =
      value?.confirmationStatus === "confirmed" ||
      value?.confirmationStatus === "finalized";
    if (reached) return;
    const height = await connection.getBlockHeight("confirmed");
    if (height > lastValidBlockHeight) {
      throw new Error(
        `Signature ${signature} has expired: block height exceeded.`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}

async function instructionsFor(
  trader: PublicKey,
  desk: PublicKey,
  seat: PublicKey,
  call: Call,
): Promise<TransactionInstruction[]> {
  const args = call.args;
  if (call.methodName === "ft_transfer_call" || call.methodName === "withdraw") {
    const amount = atoms(args.amount);
    const userToken = associated(trader);
    const vault = associated(desk);
    const moving = instruction(
      call.methodName === "withdraw" ? "ledger_withdraw" : "ledger_deposit",
      amountData(amount),
      call.methodName === "withdraw"
        ? [signer(trader), write(desk), write(seat), write(userToken), write(vault), read(TOKEN)]
        : [
            signer(trader),
            write(desk),
            write(seat),
            write(userToken),
            write(vault),
            read(TOKEN),
            read(SystemProgram.programId),
          ],
    );
    return [createTokenAccount(trader, trader), createTokenAccount(trader, desk), moving];
  }
  if (call.methodName === "commit") {
    const symbol = String(args.symbol ?? "");
    return [
      instruction(
        "ledger_commit",
        concat(encodeString(symbol), le(atoms(args.amount))),
        [signer(trader), write(seat), write(bookAddress(trader, symbol)), read(SystemProgram.programId)],
      ),
    ];
  }
  if (call.methodName === "supply") {
    return [
      instruction("ledger_supply", amountData(atoms(args.amount)), [signer(trader), write(desk), write(seat)]),
    ];
  }
  if (call.methodName === "place_order") {
    const symbol = String(args.symbol ?? "");
    const lots = Number(args.lots);
    if (!(lots > 0)) throw new Error("Enter a size.");
    const leverage = Math.max(1, Math.min(50, Math.round(Number(args.leverage) || 1)));
    const side = args.side === "ask" ? 1 : 0;
    const ticks = Number(args.ticks ?? 0);
    const reducing = args.reduce === true;
    if (!reducing && side === 0 && ticks > 0 && ticks < (phoenixMarket(symbol)?.mark_ticks ?? ticks)) {
      throw new Error("The price does not cross the mark.");
    }
    if (!reducing && side === 1 && ticks > 0 && ticks > (phoenixMarket(symbol)?.mark_ticks ?? ticks)) {
      throw new Error("The price does not cross the mark.");
    }
    return [
      instruction(
        "ledger_trade",
        concat(
          encodeString(symbol),
          Uint8Array.of(side),
          le(BigInt(Math.round(lots * 1_000_000))),
          u16(leverage),
          le(dollars(args.stop)),
          le(dollars(args.take)),
        ),
        [
          signer(trader),
          write(desk),
          write(seat),
          write(bookAddress(trader, symbol)),
          write(markAddress(symbol)),
          read(SystemProgram.programId),
        ],
      ),
    ];
  }
  if (call.methodName === "borrow" || call.methodName === "repay") {
    const symbol = String(args.symbol ?? "");
    const keys = [signer(trader), write(desk), write(seat), write(bookAddress(trader, symbol))];
    if (call.methodName === "borrow") keys.push(write(markAddress(symbol)));
    return [
      instruction(
        call.methodName === "borrow" ? "ledger_borrow" : "ledger_repay",
        concat(encodeString(symbol), le(atoms(args.amount))),
        keys,
      ),
    ];
  }
  if (call.methodName === "ledger_offer") return offerInstruction(trader, seat, args);
  if (call.methodName === "ledger_cancel_offer") return [cancelOfferInstruction(trader, seat, args)];
  if (call.methodName === "ledger_take") return takeInstruction(trader, args);
  if (call.methodName === "ledger_settle_option") return settleInstruction(trader, args);
  if (call.methodName === "borrow_shares" || call.methodName === "repay_shares") {
    const symbol = String(args.symbol ?? "");
    const keys = [
      signer(trader),
      write(desk),
      write(seat),
      write(holdingAddress(trader, symbol)),
      write(loanAddress(trader, symbol)),
    ];
    if (call.methodName === "borrow_shares") {
      keys.push(write(markAddress(symbol)), read(SystemProgram.programId));
    }
    return [
      instruction(
        call.methodName === "borrow_shares" ? "ledger_borrow_shares" : "ledger_repay_shares",
        concat(encodeString(symbol), le(atoms(args.amount))),
        keys,
      ),
    ];
  }
  if (call.methodName === "buy_shares" || call.methodName === "sell_shares") {
    const symbol = String(args.symbol ?? "");
    const amount = atoms(call.methodName === "buy_shares" ? args.amount : args.units);
    return [
      instruction(
        call.methodName === "buy_shares" ? "ledger_buy_shares" : "ledger_sell_shares",
        concat(encodeString(symbol), le(amount)),
        [
          signer(trader),
          write(seat),
          write(shareDeskAddress()),
          write(holdingAddress(trader, symbol)),
          write(markAddress(symbol)),
          read(SystemProgram.programId),
        ],
      ),
    ];
  }
  if (call.methodName === "create_gift") return createGift(trader, desk, seat, args);
  if (call.methodName === "claim_gift") return claimGift(trader, desk, seat, args);
  if (call.methodName === "cancel_gift" || call.methodName === "refund_gift") {
    return closeGift(trader, desk, seat, args, call.methodName === "refund_gift");
  }
  throw new Error("That action is not on the Marks ledger.");
}

async function createGift(
  trader: PublicKey,
  desk: PublicKey,
  seat: PublicKey,
  args: Record<string, unknown>,
) {
  const asset = args.asset as GiftAsset | undefined;
  if (!asset) throw new Error("Choose what to send.");
  const symbol =
    asset.kind === "position" ? asset.symbol : asset.kind === "shares" ? asset.asset_id.toUpperCase() : "";
  const amount =
    asset.kind === "usdc"
      ? BigInt(asset.amount)
      : asset.kind === "shares"
        ? BigInt(asset.units)
        : BigInt(asset.equity ?? "0");
  const claimKey = fromHex(String(args.claim_key ?? ""));
  const proof = fromHex(String(args.key_proof ?? ""));
  if (claimKey.length !== 32 || proof.length !== 64) {
    throw new Error("The gift key is damaged.");
  }
  const noteText = String(args.note ?? "");
  const noteCap = asset.kind === "position" && amount > 0n ? 95 : 128;
  if (noteText.length > noteCap) throw new Error("The note is too long.");
  const note = textSeed(noteText);
  const id = await nextGift();
  const book =
    asset.kind === "shares" ? holdingAddress(trader, symbol) : symbol ? bookAddress(trader, symbol) : trader;
  const kindByte = asset.kind === "position" ? 2 : asset.kind === "shares" ? 1 : 0;
  const keys = [
    signer(trader),
    write(desk),
    write(seat),
    write(book),
    write(giftAddress(id)),
    write(keyAddress(claimKey)),
    read(SystemProgram.programId),
    read(SYSVAR_INSTRUCTIONS_PUBKEY),
  ];
  if (asset.kind === "shares" || (asset.kind === "position" && amount > 0n)) {
    keys.push(write(markAddress(symbol)));
  }
  return [
    Ed25519Program.createInstructionWithPublicKey({
      publicKey: claimKey,
      message: registerMessage(trader.toBase58()),
      signature: proof,
    }),
    instruction(
      "ledger_gift",
      concat(
        Uint8Array.of(kindByte),
        le(amount),
        encodeString(symbol),
        claimKey,
        u32(Number(args.expiry_days) || 7),
        encodeBytes(note),
      ),
      keys,
    ),
  ];
}

async function claimGift(
  trader: PublicKey,
  desk: PublicKey,
  seat: PublicKey,
  args: Record<string, unknown>,
) {
  const id = BigInt(String(args.gift_id ?? "0"));
  const proof = fromHex(String(args.signature ?? ""));
  const data = await load(giftAddress(id));
  const gift = data ? decodeGift(data) : null;
  if (!gift || proof.length !== 64) throw new Error("This gift is not open.");
  const shares = gift.asset.kind === "shares";
  const symbol =
    gift.asset.kind === "position"
      ? gift.asset.symbol
      : gift.asset.kind === "shares"
        ? gift.asset.asset_id.toUpperCase()
        : "";
  const sender = new PublicKey(gift.sender);
  const place = (owner: PublicKey) =>
    !symbol ? owner : shares ? holdingAddress(owner, symbol) : bookAddress(owner, symbol);
  const source = place(sender);
  const destination = place(trader);
  return [
    Ed25519Program.createInstructionWithPublicKey({
      publicKey: fromHex(gift.claim_key),
      message: claimMessage(gift.id, trader.toBase58()),
      signature: proof,
    }),
    instruction(
      "ledger_claim",
      concat(le(id), encodeString(symbol)),
      [
        signer(trader),
        write(desk),
        write(giftAddress(id)),
        write(source),
        write(destination),
        write(seat),
        read(SystemProgram.programId),
        read(SYSVAR_INSTRUCTIONS_PUBKEY),
      ],
    ),
  ];
}

async function closeGift(
  trader: PublicKey,
  desk: PublicKey,
  seat: PublicKey,
  args: Record<string, unknown>,
  refund: boolean,
) {
  const id = BigInt(String(args.gift_id ?? "0"));
  const data = await load(giftAddress(id));
  const gift = data ? decodeGift(data) : null;
  if (!gift) throw new Error("This gift is not open.");
  const shares = gift.asset.kind === "shares";
  const symbol =
    gift.asset.kind === "position"
      ? gift.asset.symbol
      : gift.asset.kind === "shares"
        ? gift.asset.asset_id.toUpperCase()
        : "";
  const held = !symbol ? trader : shares ? holdingAddress(trader, symbol) : bookAddress(trader, symbol);
  return [
    instruction(
      refund ? "ledger_refund" : "ledger_cancel",
      concat(le(id), encodeString(symbol)),
      [signer(trader), write(desk), write(giftAddress(id)), write(seat), write(held)],
    ),
  ];
}

function optionDeskAddress() {
  return derive([textSeed("option-desk")]);
}

function offerAddress(id: bigint) {
  return derive([textSeed("offer"), le(id)]);
}

function optionAddress(trader: PublicKey, id: bigint) {
  return derive([textSeed("option"), trader.toBytes(), le(id)]);
}

function textOf(bytes: Uint8Array) {
  const end = bytes.indexOf(0);
  const slice = bytes.slice(0, end === -1 ? bytes.length : end);
  return new TextDecoder().decode(slice);
}

async function offerInstruction(trader: PublicKey, seat: PublicKey, args: Record<string, unknown>) {
  const symbol = String(args.symbol ?? "");
  const desk = await load(optionDeskAddress());
  const id = !desk || desk[0] !== 20 || desk.length < 16 ? 1n : readU64(desk, 8);
  return [
    instruction(
      "ledger_offer",
      concat(
        encodeString(symbol),
        Uint8Array.of(args.kind === "put" ? 1 : 0, args.side === "write" ? 1 : 0),
        le(BigInt(String(args.strike ?? "0"))),
        le(BigInt(String(args.cap ?? "0"))),
        u32(Number(args.expiry_days) || 7),
        le(BigInt(String(args.micro ?? "0"))),
        le(BigInt(String(args.premium ?? "0"))),
      ),
      [
        signer(trader),
        write(seat),
        write(offerAddress(id)),
        write(optionDeskAddress()),
        read(SystemProgram.programId),
      ],
    ),
  ];
}

function cancelOfferInstruction(trader: PublicKey, seat: PublicKey, args: Record<string, unknown>) {
  const id = BigInt(String(args.offer_id ?? "0"));
  return instruction("ledger_cancel_offer", le(id), [
    signer(trader),
    write(seat),
    write(offerAddress(id)),
  ]);
}

async function takeInstruction(trader: PublicKey, args: Record<string, unknown>) {
  const id = BigInt(String(args.offer_id ?? "0"));
  const data = await load(offerAddress(id));
  const offer = data ? decodeOffer(data) : null;
  if (!offer) throw new Error("This offer is not open.");
  const maker = new PublicKey(offer.maker);
  return [
    instruction("ledger_take", le(id), [
      signer(trader),
      read(maker),
      write(seatAddress(trader)),
      write(seatAddress(maker)),
      write(offerAddress(id)),
      write(optionAddress(trader, id)),
      write(optionAddress(maker, id)),
      read(SystemProgram.programId),
    ]),
  ];
}

async function settleInstruction(trader: PublicKey, args: Record<string, unknown>) {
  const id = BigInt(String(args.offer_id ?? "0"));
  const mine = await load(optionAddress(trader, id));
  const position = mine ? decodePosition(mine) : null;
  if (!position) throw new Error("This option is not open.");
  const counterparty = new PublicKey(position.counterparty);
  const buyer = position.role === "buyer" ? trader : counterparty;
  const writer = position.role === "writer" ? trader : counterparty;
  return [
    instruction("ledger_settle_option", le(id), [
      signer(trader),
      write(seatAddress(buyer)),
      write(seatAddress(writer)),
      write(optionAddress(buyer, id)),
      write(optionAddress(writer, id)),
      read(markAddress(position.symbol)),
    ]),
  ];
}

export type DefinedOffer = {
  id: string;
  maker: string;
  symbol: string;
  kind: "call" | "put";
  side: "buy" | "write";
  strike: string;
  cap: string;
  expiry: number;
  micro: string;
  premium: string;
  escrow: string;
};

export type DefinedPosition = {
  offerId: string;
  symbol: string;
  kind: "call" | "put";
  role: "buyer" | "writer";
  strike: string;
  cap: string;
  expiry: number;
  micro: string;
  cash: string;
  counterparty: string;
};

function decodeOffer(data: Uint8Array): DefinedOffer | null {
  if (data.length < 128 || data[0] !== 21 || data[4] !== 0) return null;
  return {
    id: readU64(data, 8).toString(),
    maker: new PublicKey(data.slice(16, 48)).toBase58(),
    symbol: textOf(data.slice(96, 128)),
    kind: data[2] === 1 ? "put" : "call",
    side: data[3] === 1 ? "write" : "buy",
    strike: readU64(data, 48).toString(),
    cap: readU64(data, 56).toString(),
    expiry: Number(readI64(data, 64)),
    micro: readU64(data, 72).toString(),
    premium: readU64(data, 80).toString(),
    escrow: readU64(data, 88).toString(),
  };
}

function decodePosition(data: Uint8Array): DefinedPosition | null {
  if (data.length < 128 || data[0] !== 22 || data[4] !== 0) return null;
  return {
    offerId: readU64(data, 8).toString(),
    symbol: textOf(data.slice(88, 120)),
    kind: data[2] === 1 ? "put" : "call",
    role: data[3] === 1 ? "writer" : "buyer",
    strike: readU64(data, 16).toString(),
    cap: readU64(data, 24).toString(),
    expiry: Number(readI64(data, 32)),
    micro: readU64(data, 40).toString(),
    cash: readU64(data, 48).toString(),
    counterparty: new PublicKey(data.slice(56, 88)).toBase58(),
  };
}

/** Recent offers and the trader's open options. The counter account is the index. */
export async function readDefined(trader?: string | null) {
  const desk = await load(optionDeskAddress());
  const empty = { offers: [] as DefinedOffer[], positions: [] as DefinedPosition[] };
  if (!desk || desk[0] !== 20 || desk.length < 16) return empty;
  const next = readU64(desk, 8);
  const start = next > 32n ? next - 32n : 1n;
  const ids: bigint[] = [];
  for (let id = start; id < next; id += 1n) ids.push(id);
  const offers = (
    await Promise.all(ids.map(async (id) => decodeOffer((await load(offerAddress(id))) ?? new Uint8Array())))
  ).filter((row): row is DefinedOffer => row !== null);
  if (!trader) return { offers, positions: empty.positions };
  let owner: PublicKey;
  try {
    owner = new PublicKey(trader);
  } catch {
    return { offers, positions: empty.positions };
  }
  const positions = (
    await Promise.all(
      ids.map(async (id) => decodePosition((await load(optionAddress(owner, id))) ?? new Uint8Array())),
    )
  ).filter((row): row is DefinedPosition => row !== null);
  return { offers, positions };
}

const MARKS_OK =
  /^(desk open|USDC deposited|USDC withdrawn|mark posted|margin committed|pool supplied|position updated|perp loan opened|perp loan repaid|gift opened|gift claimed|gift returned|option offered|option offer cancelled|option taken|option settled|stock bought|stock sold|stock loan opened|stock loan repaid)$/;

function messageOf(logs: string[] | null, err: unknown) {
  const marks = (logs ?? [])
    .filter((item) => item.includes("marks:"))
    .map((item) => item.slice(item.indexOf("marks:") + "marks:".length).trim());
  const failure = [...marks].reverse().find((text) => !MARKS_OK.test(text));
  const text = failure ?? (marks.length ? null : undefined);
  if (text) return text.charAt(0).toUpperCase() + text.slice(1);
  if (marks.length) {
    const tail = (logs ?? []).slice(-6).join(" ");
    return `The Marks program rejected the transaction. ${tail}`;
  }
  if (logs?.some((item) => /insufficient funds|insufficient lamports/i.test(item))) {
    return "Your wallet does not have that much USDC on devnet.";
  }
  const raw = JSON.stringify(err);
  if (raw.includes("InvalidInstructionData") || raw.includes("unknown")) {
    return "The Marks program on devnet does not include this ledger yet. Upgrade it, then deposit again.";
  }
  return "The Marks program rejected the transaction.";
}
