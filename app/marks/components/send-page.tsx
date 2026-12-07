// Layout, copy rhythm and styles follow Moi's send page (MIT): https://github.com/ramakrishnanhulk20/Moi.
import { Certificate } from "@/marks/components/marks/Certificate";
import { useNotify } from "@/marks/components/toast";
import "@/marks/components/marks/certificate.css";
import "@/marks/components/marks/send.css";
import { Pager } from "@/marks/components/v2-ui";
import { figures, grouped, money } from "@/marks/lib/format";
import { submitGift } from "@/marks/lib/create-gift";
import { holdingsOf, type StockHolding } from "@/marks/lib/ledger";
import { priceAtoms, shareCost, shareUnits, sharesText, type Stock } from "@/marks/lib/stocks";
import { cancelGift } from "@/marks/lib/desk-writes";
import { giftLink, MAX_NOTE_TEXT } from "@/marks/lib/gift-key";
import {
  forgetLink,
  linksOf,
  pendingOf,
  saveLink,
  storageWorks,
} from "@/marks/lib/gift-vault";
import { publishGiftLinks, pullGiftLinks } from "@/marks/lib/gift-sync";
import { useSession } from "@/marks/lib/session";
import { contractFor } from "@/marks/lib/network";
import { AssetMark } from "@/marks/components/asset-mark";
import type { Market, Trader } from "@/marks/lib/rpc";
import { useOnTraded, useWallet } from "@/marks/lib/use-v2";
import {
  fee,
  reason,
  shareTicker,
  shortDate,
  units,
  viewMarks,
  explorerTx,
  type Gift,
  type GiftAsset,
} from "@/marks/lib/v2";
import { displayItalic } from "@/marks/lib/fonts";
import Link from "@/marks/components/link";
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";

type Kind = "usdc" | "position" | "stock";
type Choice = "5" | "10" | "25" | "100" | "other";
type Days = 7 | 30 | 90;
type Run =
  | { phase: "form" }
  | { phase: "sending"; step: string }
  | { phase: "done"; giftId: number; link: string; hash: string }
  | { phase: "error"; message: string };

const PRESETS: readonly Choice[] = ["5", "10", "25", "100"];
const LIFETIMES: readonly Days[] = [7, 30, 90];
const DRAWN = { "--hand": 1 } as CSSProperties;
const ZERO = BigInt(0);
const SLICE_PARTS = [25, 50, 75, 100] as const;

function dollarAtoms(text: string) {
  const cleaned = text.replace(/[$,\s]/g, "");
  if (!/^\d+(\.\d{0,2})?$/.test(cleaned)) return ZERO;
  return BigInt(Math.round(Number(cleaned) * 1e6));
}

function dollarsText(atoms: bigint) {
  const whole = atoms / 1_000_000n;
  const cents = (atoms % 1_000_000n) / 10_000n;
  return `${whole}.${cents.toString().padStart(2, "0")}`;
}

type Held = { market: Market; trader: Trader };

export function SendPage({ markets }: { markets: Market[] }) {
  const { account, network, openDialog, send } = useSession();
  const contract = contractFor(network);
  const { wallet, loading, refresh } = useWallet();
  const [kind, setKind] = useState<Kind>("usdc");
  const [symbol, setSymbol] = useState("");
  const [choice, setChoice] = useState<Choice>("25");
  const [otherText, setOtherText] = useState("");
  const [note, setNote] = useState("");
  const [days, setDays] = useState<Days>(30);
  const [run, setRun] = useState<Run>({ phase: "form" });
  useNotify(run.phase === "error" ? run.message : "");
  const [positions, setPositions] = useState<Held[]>([]);
  const [stockRows, setStockRows] = useState<(StockHolding & { stock: Stock })[]>([]);
  const [sliceText, setSliceText] = useState("");
  const [listTick, setListTick] = useState(0);
  useOnTraded(useCallback(() => setListTick((value) => value + 1), []));
  const noteId = useId();

  const marketsRef = useRef(markets);
  marketsRef.current = markets;
  const marketKey = markets.map((market) => market.symbol).join("\n");

  useEffect(() => {
    if (!account || kind !== "position") return;
    const markets = marketsRef.current;
    let cancelled = false;
    void Promise.all(
      markets.map((market) =>
        viewMarks<Trader>(network, "get_trader", {
          symbol: market.symbol,
          account_id: account,
        })
          .then((trader) => ({ market, trader }))
          .catch(() => null),
      ),
    ).then((rows) => {
      if (cancelled) return;
      const open = rows.filter(
        (row): row is Held =>
          row !== null &&
          row.trader.base_lots !== 0 &&
          (row.trader.gift_id ?? null) === null,
      );
      setPositions(open);
      setSymbol((current) =>
        open.some((row) => row.market.symbol === current)
          ? current
          : (open[0]?.market.symbol ?? ""),
      );
    });
    return () => {
      cancelled = true;
    };
  }, [account, network, kind, listTick, marketKey]);

  useEffect(() => {
    if (!account || kind !== "stock") return;
    let live = true;
    (async () => {
      try {
        const response = await fetch("/api/stocks");
        if (!response.ok) throw new Error("prices");
        const stocks = (await response.json()) as Stock[];
        const symbols = stocks.map((stock) => stock.symbol);
        let held;
        try {
          held = await holdingsOf(account, symbols);
        } catch {
          held = await holdingsOf(account, symbols);
        }
        if (!live) return;
        const open = held.flatMap((holding) => {
          const stock = stocks.find((item) => item.symbol === holding.symbol);
          const free = holding.units > holding.locked ? holding.units - holding.locked : ZERO;
          if (!stock || free === ZERO) return [];
          return [{ ...holding, stock }];
        });
        setStockRows(open);
        setSymbol((current) =>
          open.some((row) => row.symbol === current) ? current : (open[0]?.symbol ?? ""),
        );
      } catch {
        if (live) setStockRows([]);
      }
    })();
    return () => {
      live = false;
    };
  }, [account, kind, listTick]);

  const position =
    positions.find((row) => row.market.symbol === symbol) ?? null;
  const stock = stockRows.find((row) => row.symbol === symbol) ?? null;
  const sliceAtoms = dollarAtoms(sliceText);
  const stockPrice = stock ? priceAtoms(stock.stock.price) : ZERO;
  const stockFree = stock && stock.units > stock.locked ? stock.units - stock.locked : ZERO;
  const stockWorth = shareCost(stockFree, stockPrice);
  const shareAtoms =
    stockWorth > ZERO && sliceAtoms >= stockWorth ? stockFree : shareUnits(sliceAtoms, stockPrice);
  const stockValue = shareCost(shareAtoms, stockPrice);
  const amountText = (choice === "other" ? otherText : choice).replace(
    /[$,\s]/g,
    "",
  );
  const amount = /^\d+(\.\d{0,2})?$/.test(amountText)
    ? BigInt(Math.round(Number(amountText) * 1e6))
    : ZERO;
  const equity = position ? BigInt(position.trader.equity ?? "0") : ZERO;
  const giftValue = kind === "position" ? sliceAtoms : kind === "stock" ? stockValue : amount;
  const giftFee = fee(giftValue > ZERO ? giftValue : ZERO);
  const balance = BigInt(wallet.balance);
  const needs = (kind === "usdc" ? amount : ZERO) + giftFee;

  const preview = useMemo(() => {
    if (kind === "position") {
      if (!position)
        return { figure: "0", holding: "CONTRACTS OF A PERP", worth: null };
      const lots = position.trader.base_lots;
      return {
        figure: sliceAtoms > ZERO ? figures(sliceAtoms) : "0",
        holding: `${position.market.symbol} ${lots > 0 ? "LONG" : "SHORT"}`,
        worth: equity > ZERO ? `OF ${money(equity)}` : null,
      };
    }
    if (kind === "stock") {
      return {
        figure: shareAtoms > ZERO ? sharesText(shareAtoms) : "0",
        holding: stock ? `${stock.symbol} SHARES` : "SHARES",
        worth: stockValue > ZERO ? money(stockValue) : null,
      };
    }
    return {
      figure: figures(amount),
      holding: "USDC",
      worth: "PAID IN mUSDC",
    };
  }, [kind, amount, position, equity, shareAtoms, stock, stockValue, sliceAtoms]);

  const hint = (() => {
    if (!account) return "Sign in first.";
    if (kind === "position" && !position)
      return "Open a perp position first, then send it here.";
    if (kind === "position" && equity <= ZERO) return "This position has no equity to send.";
    if (kind === "position" && sliceAtoms === ZERO) return "Enter how many dollars to send.";
    if (kind === "position" && sliceAtoms > equity) return "That is more than the position.";
    if (kind === "stock" && !stock) return "Buy a stock first, then send the shares here.";
    if (kind === "stock" && stockWorth <= ZERO) return "These shares have no value to send.";
    if (kind === "stock" && sliceAtoms === ZERO) return "Enter how many dollars to send.";
    if (kind === "stock" && sliceAtoms > stockWorth) return "That is more than the free holding.";
    if (kind === "stock" && shareAtoms === ZERO) return "That amount is smaller than one share.";
    if (kind === "usdc" && amount === ZERO) return "Choose an amount.";
    if (needs > balance)
      return `You need ${money(needs)} in your Marks balance.`;
    return null;
  })();

  const start = async () => {
    if (!account || !contract || hint) return;
    if (!storageWorks()) {
      setRun({
        phase: "error",
        message:
          "This browser is not saving site data, so the gift link would be lost. Allow site data and try again.",
      });
      return;
    }
    try {
      const giftAsset: GiftAsset =
        kind === "usdc"
          ? { kind: "usdc", amount: amount.toString() }
          : kind === "stock"
            ? { kind: "shares", asset_id: symbol, units: shareAtoms.toString() }
            : { kind: "position", symbol, equity: sliceAtoms.toString() };
      const result = await submitGift({
        account,
        network,
        contract,
        origin: window.location.origin,
        send,
        asset: giftAsset,
        days,
        note,
        quote: kind === "stock" ? stockPrice.toString() : undefined,
        onStep: (step) => setRun({ phase: "sending", step }),
      });
      setRun({
        phase: "done",
        giftId: result.giftId,
        link: result.link,
        hash: result.tx,
      });
      refresh();
      setListTick((value) => value + 1);
    } catch (caught) {
      setRun({ phase: "error", message: reason(caught) });
    }
  };

  const locked = run.phase === "sending" || run.phase === "done";

  return (
    <div
      className="send-page"
      data-run={
        run.phase === "form" || run.phase === "error" ? "form" : run.phase
      }
    >
      <div className="send-main mx-auto max-w-[1440px]">
        <header className="send-head">
          <h1 className="send-title">
            Send someone
            <br />
            <span
              className="send-title-italic"
              style={{ fontFamily: displayItalic.style.fontFamily }}
            >
              a piece of the market.
            </span>
          </h1>
        </header>

        <div className="send-cols">
          <div className="send-form-col">
            <div className="send-form">
              {account ? null : (
                <div className="send-connect">
                  <button
                    type="button"
                    className="send-primary send-primary-tall"
                    onClick={openDialog}
                  >
                    Sign in to send
                  </button>
                  <p className="send-hint">
                    Connect a Solana wallet to send the link.
                  </p>
                </div>
              )}

              <fieldset className="send-fields" disabled={locked}>
                <div className="send-block">
                  <p className="send-label send-label-small">WHAT TO SEND</p>
                  <div
                    className="send-chips"
                    role="group"
                    aria-label="What to send"
                  >
                    {(
                      [
                        ["usdc", "USDC"],
                        ["position", "A perp position"],
                        ["stock", "A stock"],
                      ] as const
                    ).map(([value, label]) => (
                      <button
                        type="button"
                        className="send-chip"
                        key={value}
                        aria-pressed={kind === value}
                        onClick={() => {
                          setKind(value);
                          setSliceText("");
                        }}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                {kind === "stock" ? (
                  account && stockRows.length === 0 ? (
                    <p className="send-note-text">
                      You have no free shares to send. Buy some on the{" "}
                      <Link className="send-link send-link-small" href="/stocks">
                        stock desk
                      </Link>
                      .
                    </p>
                  ) : (
                    <div className="send-block">
                      <div className="send-grid" role="group" aria-label="Stock">
                        {stockRows.map((row) => (
                          <button
                            type="button"
                            key={row.symbol}
                            className="send-tile"
                            data-selected={row.symbol === symbol ? "true" : undefined}
                            aria-pressed={row.symbol === symbol}
                            onClick={() => {
                              setSymbol(row.symbol);
                              setSliceText("");
                            }}
                          >
                            <AssetMark
                              asset={{ symbol: row.symbol, name: row.stock.name, logo: row.stock.image }}
                              size={32}
                            />
                            <span className="send-tile-text">
                              <span className="send-tile-name">{row.symbol}</span>
                              <span className="send-tile-symbol">
                                {sharesText(row.units > row.locked ? row.units - row.locked : ZERO)} free
                              </span>
                            </span>
                            <span className="send-tile-price">
                              {money(shareCost(row.units > row.locked ? row.units - row.locked : ZERO, priceAtoms(row.stock.price)))}
                            </span>
                          </button>
                        ))}
                      </div>
                      <SliceAmount
                        cap={stockWorth}
                        value={sliceText}
                        onChange={setSliceText}
                      />
                    </div>
                  )
                ) : kind === "position" ? (
                  account && positions.length === 0 ? (
                    <p className="send-note-text">
                      You have no open position to send. Open one on the{" "}
                      <Link
                        className="send-link send-link-small"
                        href="/markets"
                      >
                        perps desk
                      </Link>
                      .
                    </p>
                  ) : (
                    <div
                      className="send-grid"
                      role="group"
                      aria-label="Position"
                    >
                      {positions.map(({ market, trader }) => (
                        <button
                          type="button"
                          key={market.symbol}
                          className="send-tile"
                          data-selected={
                            market.symbol === symbol ? "true" : undefined
                          }
                          aria-pressed={market.symbol === symbol}
                          onClick={() => {
                            setSymbol(market.symbol);
                            setSliceText("");
                          }}
                        >
                          <AssetMark asset={market} size={32} />
                          <span className="send-tile-text">
                            <span className="send-tile-name">
                              {market.symbol}
                            </span>
                            <span className="send-tile-symbol">
                              {trader.base_lots > 0 ? "LONG" : "SHORT"}{" "}
                              {grouped(Math.abs(trader.base_lots))}
                            </span>
                          </span>
                          <span className="send-tile-price">
                            {money(trader.equity ?? "0")}
                          </span>
                        </button>
                      ))}
                    </div>
                  )
                ) : (
                  <div className="send-block">
                    <div className="mb-2 flex items-baseline justify-between gap-3">
                      <p className="send-label send-label-small mb-0">Amount</p>
                      <p className="font-mono text-xs text-ink-muted">
                        {account
                          ? loading
                            ? "…"
                            : `${money(balance)} available`
                          : "Sign in to see the balance"}
                      </p>
                    </div>
                    <div
                      className="send-chips"
                      role="group"
                      aria-label="Amount in US dollars"
                    >
                      {PRESETS.map((preset) => (
                        <button
                          type="button"
                          className="send-chip"
                          key={preset}
                          aria-pressed={choice === preset}
                          onClick={() => setChoice(preset)}
                        >
                          ${preset}
                        </button>
                      ))}
                      {choice === "other" ? (
                        <label
                          className="send-chip send-chip-input"
                          data-selected="true"
                        >
                          <span aria-hidden="true">$</span>
                          <input
                            className="send-chip-field"
                            type="text"
                            inputMode="decimal"
                            autoComplete="off"
                            aria-label="Amount in US dollars"
                            placeholder="0.00"
                            autoFocus
                            value={otherText}
                            onChange={(event) => {
                              if (
                                /^\d{0,6}(\.\d{0,2})?$/.test(event.target.value)
                              )
                                setOtherText(event.target.value);
                            }}
                          />
                        </label>
                      ) : (
                        <button
                          type="button"
                          className="send-chip"
                          aria-pressed={false}
                          onClick={() => setChoice("other")}
                        >
                          Other
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {kind === "position" && (!account || positions.length > 0) ? (
                  <SliceAmount cap={equity} value={sliceText} onChange={setSliceText} />
                ) : null}

                <div className="send-block">
                  <textarea
                    className="send-textarea"
                    rows={3}
                    value={note}
                    placeholder="Write them a note. Only the link can read it."
                    aria-label="A note for the person you are gifting"
                    aria-describedby={noteId}
                    onChange={(event) =>
                      setNote(event.target.value.slice(0, kind === "position" ? 19 : MAX_NOTE_TEXT))
                    }
                  />
                  <p className="send-counter" id={noteId}>
                    {(kind === "position" ? 19 : MAX_NOTE_TEXT) - new TextEncoder().encode(note).length} left
                  </p>
                </div>

                <div className="send-block">
                  <div
                    className="send-chips"
                    role="group"
                    aria-label="How long the gift lasts"
                  >
                    {LIFETIMES.map((option) => (
                      <button
                        type="button"
                        className="send-chip"
                        key={option}
                        aria-pressed={days === option}
                        onClick={() => setDays(option)}
                      >
                        {option} days
                      </button>
                    ))}
                  </div>
                  <p className="send-hint">
                    You can revoke it any time before they open it. The link
                    stops working.
                  </p>
                </div>

                <dl className="send-summary">
                  <div className="send-summary-row">
                    <dt>THE GIFT</dt>
                    <dd>
                      {kind === "position"
                        ? `${money(sliceAtoms)} of ${symbol || "the position"}`
                        : kind === "stock"
                          ? `${money(stockValue)} · ${sharesText(shareAtoms)} ${symbol || "shares"}`
                          : money(amount)}
                    </dd>
                  </div>
                  <div className="send-summary-row">
                    <dt>GIFT WRAP, 1 PERCENT</dt>
                    <dd>{money(giftFee)}</dd>
                  </div>
                  <div className="send-summary-row">
                    <dt>FROM YOUR MARKS BALANCE</dt>
                    <dd>{money(needs)}</dd>
                  </div>
                  <div className="send-summary-row">
                    <dt>NETWORK FEES</dt>
                    <dd>a small network fee</dd>
                  </div>
                </dl>

                <button
                  type="button"
                  className="send-primary send-primary-tall"
                  disabled={hint !== null || locked}
                  onClick={() => void start()}
                >
                  {run.phase === "sending" ? run.step : "Send the gift"}
                </button>
                {hint && run.phase === "form" ? (
                  <p className="send-hint" role="status">
                    {hint}
                  </p>
                ) : null}
                {kind === "position" ? (
                  <p className="send-hint">
                    The dollar slice leaves your position. The rest stays open
                    and can still be traded.
                  </p>
                ) : null}
              </fieldset>
            </div>
            {account && contract ? (
              <MyGifts
                contract={contract}
                account={account}
                tick={listTick}
                onChange={() => setListTick((value) => value + 1)}
              />
            ) : null}
          </div>

          <aside
            className="send-side"
            data-mode={run.phase === "done" ? "done" : "form"}
          >
            {run.phase === "done" ? (
              <LinkCard
                link={run.link}
                giftId={run.giftId}
                hash={run.hash}
                onSendAnother={() => {
                  setNote("");
                  setRun({ phase: "form" });
                }}
              />
            ) : (
              <div className="send-preview">
                <p className="send-label send-label-small">
                  WHAT THEY&apos;LL SEE
                </p>
                <div className="send-cert" style={DRAWN}>
                  <Certificate
                    figure={preview.figure}
                    holding={preview.holding}
                    worth={preview.worth}
                  />
                </div>
                {note.trim() === "" ? null : (
                  <p
                    className="send-preview-note"
                    style={{ fontFamily: displayItalic.style.fontFamily }}
                  >
                    {note}
                  </p>
                )}
                {run.phase === "error" ? (
                  <button
                    type="button"
                    className="send-secondary send-secondary-inline mt-8"
                    onClick={() => setRun({ phase: "form" })}
                  >
                    Try again
                  </button>
                ) : null}
              </div>
            )}
          </aside>
        </div>
      </div>
    </div>
  );
}

const BULLETS = "•".repeat(8);

function LinkCard({
  link,
  giftId,
  hash,
  onSendAnother,
}: {
  link: string;
  giftId: number;
  hash: string;
  onSendAnother: () => void;
}) {
  const [shown, setShown] = useState(false);
  const [copied, setCopied] = useState(false);
  const masked = `${new URL(link).origin}/g/${giftId}#${BULLETS}`;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setShown(true);
    }
  };
  const mail = `mailto:?subject=${encodeURIComponent("A gift for you on Marks")}&body=${encodeURIComponent(
    `I sent you a gift on Marks.\n\n${link}`,
  )}`;
  return (
    <section className="send-card send-rise" aria-label="Your gift">
      <h2 className="send-card-title">Your gift is ready.</h2>
      <div className="send-field">
        <code
          className="send-field-text"
          data-shown={shown ? "true" : undefined}
        >
          {shown ? link : masked}
        </code>
        <button
          type="button"
          className="send-link send-link-small"
          onClick={() => setShown((value) => !value)}
          aria-pressed={shown}
        >
          {shown ? "Hide" : "Show"}
        </button>
      </div>
      <div className="send-card-actions">
        <button
          type="button"
          className="send-primary"
          onClick={() => void copy()}
        >
          {copied ? "Copied" : "Copy link"}
        </button>
        <a className="send-secondary" href={mail}>
          Email it
        </a>
      </div>
      <p className="send-warning">
        Anyone with this link can open the gift. Send it only to them.
      </p>
      {hash ? (
        <p className="send-warning">
          <a
            className="send-link send-link-small"
            href={explorerTx(hash)}
            target="_blank"
            rel="noreferrer"
          >
            See the transaction
          </a>
        </p>
      ) : null}
      <button type="button" className="send-link" onClick={onSendAnother}>
        Send another gift
      </button>
    </section>
  );
}

function describe(asset: GiftAsset) {
  if (asset.kind === "usdc") return money(asset.amount);
  if (asset.kind === "shares")
    return `${units(asset.units)} ${shareTicker(asset.asset_id)}`;
  return asset.equity ? `${money(asset.equity)} of ${asset.symbol}` : asset.symbol;
}

function SliceAmount({
  cap,
  value,
  onChange,
}: {
  cap: bigint;
  value: string;
  onChange: (next: string) => void;
}) {
  const typed = dollarAtoms(value);
  return (
    <div className="send-block">
      <div className="grid grid-cols-4 gap-2">
        {SLICE_PARTS.map((share) => {
          const slice = share === 100 ? cap : (cap * BigInt(share)) / 100n;
          return (
            <button
              key={share}
              type="button"
              className="btn-line min-h-11 px-2 text-sm"
              disabled={cap <= ZERO || slice <= ZERO}
              aria-pressed={typed === slice && slice > ZERO}
              onClick={() => onChange(dollarsText(slice))}
            >
              {share === 100 ? "All" : `${share}%`}
            </button>
          );
        })}
      </div>
      <label className="send-block">
        <span className="send-label send-label-small">DOLLARS</span>
        <input
          className="field font-mono"
          inputMode="decimal"
          autoComplete="off"
          placeholder="150.00"
          aria-label="Dollars to send"
          value={value}
          onChange={(event) => {
            if (/^\d{0,8}(\.\d{0,2})?$/.test(event.target.value)) onChange(event.target.value);
          }}
        />
      </label>
    </div>
  );
}

const GIFT_PAGE = 5;

const CHIPS: Record<Gift["status"], { text: string; tone: string } | null> = {
  open: null,
  claimed: { text: "OPENED", tone: "opened" },
  refunded: { text: "TAKEN BACK", tone: "taken-back" },
  voided: { text: "VOID", tone: "taken-back" },
};

/** Gifts this account sent and received, read from the contract, with the sender's saved links. */
function MyGifts({
  contract,
  account,
  tick,
  onChange,
}: {
  contract: string;
  account: string;
  tick: number;
  onChange: () => void;
}) {
  const { network, send } = useSession();
  const [sent, setSent] = useState<Gift[] | null>(null);
  const [received, setReceived] = useState<Gift[]>([]);
  const [links, setLinks] = useState<Record<string, string>>({});
  const [copied, setCopied] = useState<number | null>(null);
  const [busy, setBusy] = useState<number | null>(null);
  const [note, setNote] = useState<{ id: number; text: string } | null>(null);
  const [sentPage, setSentPage] = useState(0);
  const [receivedPage, setReceivedPage] = useState(0);

  const load = useCallback(async () => {
    const [out, into] = await Promise.all([
      viewMarks<Gift[]>(network, "get_gifts_sent", {
        account_id: account,
      }).catch(() => [] as Gift[]),
      viewMarks<Gift[]>(network, "get_gifts_received", {
        account_id: account,
      }).catch(() => [] as Gift[]),
    ]);
    const pending = pendingOf(contract, account);
    for (const gift of out) {
      const secret = pending[gift.claim_key];
      if (secret)
        saveLink(
          contract,
          account,
          gift.claim_key,
          gift.id,
          giftLink(window.location.origin, gift.id, secret),
        );
    }
    setLinks(linksOf(contract, account));
    setSent([...out].sort((a, b) => b.id - a.id));
    setReceived([...into].sort((a, b) => b.id - a.id));
  }, [account, contract, network]);

  useEffect(() => {
    void load();
  }, [load, tick]);

  useEffect(() => {
    if (Object.keys(links).length === 0) return;
    void publishGiftLinks({ network, account, links }).catch(() => undefined);
  }, [account, links, network]);

  async function copyLink(gift: Gift, link: string | undefined) {
    setNote(null);
    let href = link;
    if (!href) {
      try {
        const saved = await pullGiftLinks({ network, contract, account });
        href = saved[String(gift.id)];
      } catch (caught) {
        setNote({ id: gift.id, text: reason(caught) });
        return;
      }
    }
    if (!href) {
      setNote({
        id: gift.id,
        text: "This account has no saved claim link for that gift. Open Send a gift on the browser that sent it, while signed in, and approve the wallet. Then copy it here.",
      });
      return;
    }
    void navigator.clipboard.writeText(href).then(
      () => {
        setCopied(gift.id);
        window.setTimeout(
          () => setCopied((current) => (current === gift.id ? null : current)),
          2000,
        );
      },
      () =>
        setNote({
          id: gift.id,
          text: "The link didn't copy. Allow clipboard access and try again.",
        }),
    );
  }

  function revoke(gift: Gift) {
    setBusy(gift.id);
    setNote(null);
    void cancelGift(send, gift.id)
      .then(() => {
        forgetLink(contract, account, gift.id);
        onChange();
        return load();
      })
      .catch((caught) => setNote({ id: gift.id, text: reason(caught) }))
      .finally(() => setBusy(null));
  }

  if (!sent || (sent.length === 0 && received.length === 0)) return null;
  const now = Date.now() * 1e6;
  const sentPages = Math.max(1, Math.ceil(sent.length / GIFT_PAGE));
  const sentCurrent = Math.min(sentPage, sentPages - 1);
  const sentShown = sent.slice(
    sentCurrent * GIFT_PAGE,
    sentCurrent * GIFT_PAGE + GIFT_PAGE,
  );
  const receivedPages = Math.max(1, Math.ceil(received.length / GIFT_PAGE));
  const receivedCurrent = Math.min(receivedPage, receivedPages - 1);
  const receivedShown = received.slice(
    receivedCurrent * GIFT_PAGE,
    receivedCurrent * GIFT_PAGE + GIFT_PAGE,
  );

  return (
    <section className="send-gifts send-rise" aria-label="Your gifts">
      {sent.length > 0 ? (
        <>
          <p className="send-label">GIFTS YOU SENT</p>
          <ul className="send-gift-list">
            {sentShown.map((gift) => {
              const chip = CHIPS[gift.status];
              const link = links[String(gift.id)];
              const expired = gift.status === "open" && gift.expiry_ns <= now;
              return (
                <li className="send-gift" key={gift.id}>
                  <span className="send-gift-id">#{gift.id}</span>
                  <span className="send-gift-symbol">
                    {describe(gift.asset)}
                  </span>
                  <span className="send-gift-state">
                    {chip ? (
                      <span
                        className={`send-gift-chip send-gift-chip-${chip.tone}`}
                      >
                        {chip.text}
                      </span>
                    ) : expired ? (
                      "Expired"
                    ) : (
                      `Waiting to be opened, until ${shortDate(gift.expiry_ns)}`
                    )}
                  </span>
                  {gift.status === "open" ? (
                    <span className="send-gift-actions">
                      <button
                        type="button"
                        className="send-link send-link-small"
                        aria-label={`Copy link for gift ${gift.id}`}
                        onClick={() => copyLink(gift, link)}
                      >
                        {copied === gift.id ? "Copied" : "Copy link"}
                      </button>
                      <button
                        type="button"
                        className="send-link send-link-small"
                        aria-label={`Revoke gift ${gift.id}`}
                        disabled={busy === gift.id}
                        onClick={() => revoke(gift)}
                      >
                        {busy === gift.id ? "Revoking" : "Revoke"}
                      </button>
                    </span>
                  ) : null}
                  {gift.recipient ? (
                    <p className="send-gift-note">Opened by {gift.recipient}</p>
                  ) : null}
                  {note?.id === gift.id ? (
                    <p className="send-gift-note" role="status">
                      {note.text}
                    </p>
                  ) : null}
                </li>
              );
            })}
          </ul>
          <Pager
            page={sentCurrent}
            pages={sentPages}
            onPage={setSentPage}
            label="Gifts you sent"
          />
        </>
      ) : null}
      {received.length > 0 ? (
        <>
          <p className="send-label mt-10">GIFTS YOU OPENED</p>
          <ul className="send-gift-list">
            {receivedShown.map((gift) => (
              <li className="send-gift" key={gift.id}>
                <span className="send-gift-id">#{gift.id}</span>
                <span className="send-gift-symbol">{describe(gift.asset)}</span>
                <span className="send-gift-state">from {gift.sender}</span>
              </li>
            ))}
          </ul>
          <Pager
            page={receivedCurrent}
            pages={receivedPages}
            onPage={setReceivedPage}
            label="Gifts you opened"
          />
        </>
      ) : null}
    </section>
  );
}
