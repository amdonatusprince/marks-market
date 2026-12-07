# Marks

Marks is a trading desk for perpetual futures and tokenized stocks. Trade the live mark on margin, or open a fully collateralized defined-risk option with no liquidation. Buy or sell a stock at its posted price. Borrow USDC against an open perp or a stock holding, or send USDC, the perp, or the stock as a gift link.

The program on devnet is `3cwFSaMtqNWy3SvjePvQT3JR4XAkALn2HhZswvC6Guwh`. Phoenix publishes the perp mark. CoinGecko publishes the stock price. The desk authority posts either price into the program. Marks keeps the balances, the positions, the stock units, the loans, and the gifts.

```mermaid
flowchart LR
  phoenix[Phoenix] --> mark[Posted mark]
  gecko[CoinGecko] --> stockMark[Stock mark]
  trader[Trader seat] --> perp[Perp book]
  trader --> shares[Stock holding]
  trader --> optionOffer[Defined-risk offer]
  optionOffer --> optionPosition[Call or put]
  mark --> perp
  mark --> optionPosition
  stockMark --> shares
  perp --> loan[Perp loan]
  shares --> shareLoan[Stock loan]
  pool[Lending pool] --> loan
  pool --> shareLoan
  trader --> gift[Gift link]
  perp --> gift
  shares --> gift
```

## Perp trade

A perp is a linear position. Long is a positive size, short is a negative size. Size `q` is signed micro. The entry `E` and the mark `P` are USDC atoms per contract. Collateral `C` and debt `D` are USDC atoms.

Opening or adding to a position blends the entry. `q₀` is the size already open and `a` is the micro being added, both as absolute micro:

```
E' = (E · |q₀| + P · a) / (|q₀| + a)
```

The program then pulls margin from the seat until the collateral covers the notional divided by the leverage `L` (from 1 to 50):

```
Notional = |q| · E / 1_000_000
Margin   = Notional / L
```

A fill that only reduces the position does not pull more margin and does not clear a stop or take profit. Closing part of a position realizes the result into collateral. `k` is the micro closed, and the direction is `+1` for a long and `-1` for a short:

```
PnL = (P − E) · k · direction / 1_000_000
```

Open profit uses the same formula with the whole position and the live mark. A gain is paid out of the lending pool into collateral. A loss is taken from collateral back into the pool. If the collateral cannot cover the loss, the remainder is recorded as bad debt on the desk.

Equity, and the price where equity is zero:

```
Equity = C + (P − E) · q / 1_000_000 − D
P_liq  = E + (D − C) · 1_000_000 / q
```

`P_liq` is the price shown on the position. The program does not close the trade when the mark passes it. Collateral is what you can lose on the way to a flat position, and a loan on the book is still owed. A full close returns the collateral to the seat only when the size, the debt, and any gift hold are all zero.

A stop or take profit is a price level stored on the book. Passing zero for both on a reducing fill leaves the levels in place.

```mermaid
sequenceDiagram
  participant Trader
  participant Seat
  participant Book
  participant Pool
  Trader->>Seat: post margin
  Trader->>Book: ledger_trade at the mark
  Book->>Pool: pay a gain or take a loss
  Trader->>Book: close 10, 50, or 100 percent
  Book->>Seat: return collateral once flat and debt free
```

## Defined risk

A defined-risk trade is a capped call or a capped put on the same mark. It is not a margined perp. The buyer pays the premium once. The writer locks the full width. After expiry, anyone settles both sides from the posted mark. There is no liquidation price and the option cannot be borrowed against.

`K` is the strike and `C` is the far bound. For a call, `C` is above the strike. For a put, `C` is the floor, below the strike. `p` is the premium per contract. `m` is the micro, so the number of contracts is `m / 1_000_000`.

```
Width_call = C − K
Width_put  = K − C
0 < p ≤ Width
Premium paid   = p · m / 1_000_000
Width locked   = Width · m / 1_000_000
Leverage       = Width / p
```

The leverage is how large the width is next to the premium. Losing the trade still costs the buyer only the premium.

Settlement reads the mark `P`. The buyer is paid the payoff. The writer is paid the locked width minus that payoff.

```
Payoff_call = min(max(P − K, 0), Width) · m / 1_000_000
Payoff_put  = min(max(K − P, 0), Width) · m / 1_000_000
```

The buyer's result is `Payoff − Premium`. The most they lose is the premium, and the most they make is `Width locked − Premium`. The break-even mark is `K + p` for a call and `K − p` for a put. The writer's result is `Premium − Payoff`. The most they lose is the locked width minus the premium they were paid.

Expiry is chosen at the offer, from 1 to 90 days. One trader posts a bid or an offer to write. Another wallet takes the other side. The same wallet cannot be both sides, because each offer has one position account per trader. Settlement is refused until the expiry time, and the mark has to be less than 60 seconds old.

```mermaid
sequenceDiagram
  participant Buyer
  participant Program
  participant Writer
  Buyer->>Program: post a bid and lock the premium
  Writer->>Program: take it and lock the width
  Program->>Writer: premium
  participant Anyone
  Anyone->>Program: settle after expiry
  Program->>Buyer: payoff
  Program->>Writer: width minus payoff
```

On the market page, the ticket switches from Perp to Defined risk. The Options tab lists your position and the resting offers. The portfolio has its own Defined risk section, separate from perp equity.

## Tokenized stocks

A stock on Marks is a fully paid holding. The symbol is the stock itself, such as `NVDA`. One unit is one share, in the same 6-decimal atoms as USDC. The wallet does not receive a token. The program credits units, and the USDC stays in the share desk.

`/stocks` lists every stock CoinGecko returns for `asset_type=stock`. The busiest stock is first. Each row shows the publisher's image beside the name, the posted price, and a bar of traded volume. Opening a row goes to `/stocks/NVDA`, where the ticket is Buy or Sell.

The app server reads CoinGecko with `COINGECKO_API_KEY`. The desk authority posts `current_price` into the mark account as USDC atoms. At $148.07 the quote is `148070000`. A buy requires that mark to be less than 60 seconds old, so the authority posts each listed stock inside that window. A sell uses the last posted price.

`a` is the USDC atoms the buyer offers. `P` is the posted price in atoms per share. `u` is the whole units the program credits:

```
u    = a · 1_000_000 / P
Cost = u · P / 1_000_000
```

The cost leaves the USDC seat and enters the share desk. The holding for that trader and symbol increases by `u`. A size that rounds to zero units is refused.

A sell of `u` units pays the seat and burns the units:

```
Paid = u · P / 1_000_000
```

Only free units can be sold. Units locked in a loan or a gift stay put. The share desk must already hold `Paid`, which is why it is funded before the first sell. Each buy adds its cost to that cash, and each sell draws from it.

```mermaid
sequenceDiagram
  participant Keeper
  participant Program
  participant Seat
  participant Desk as Share desk
  Keeper->>Program: post the CoinGecko price
  Seat->>Program: buy with USDC
  Program->>Desk: the cost
  Program->>Seat: the units
  Seat->>Program: sell free units
  Desk->>Seat: USDC at the last price
```

## Borrowing

A perp loan is USDC from the lending pool, secured by the equity of that position. The fee is 1 percent of the principal, rounded up. `a` is the principal the trader receives.

```
Fee   = ceil(a · 100 / 10_000)
Gross = a + Fee
```

The loan is allowed only while the new gross debt fits in half the equity. Equity is the same quantity as in the perp section, using the posted mark:

```
Gross ≤ Equity / 2
Equity = C + (P − E) · q / 1_000_000 − D
```

The seat is credited `a`. The book debt increases by `Gross`. The pool's cash falls by `a`, and its lent balance rises by `Gross`. Repaying `r` debits the seat by `r`, reduces the book debt by `r`, and returns `r` to the pool. A gifted position cannot borrow. A defined-risk option is not collateral for this loan.

A stock loan locks free units and uses the same fee. `P` is the fresh stock mark and `u` is the units moved into the loan. The value of those units is the collateral:

```
Value = u · P / 1_000_000
Gross ≤ Value / 2
```

The seat receives the principal. The debt on that stock is `Gross`. Repayment unlocks units in proportion to the debt that is cleared. When the debt is above 65 percent of the value, anyone can sell the locked units back to the share desk. The pool is repaid first. The caller receives 1 percent of the sale, and any remainder returns to the borrower.

```
Debt > Value · 65 / 100
```

```mermaid
flowchart TD
  equity[Position equity or stock value] --> room[Half of that value]
  room --> loan[Principal plus 1 percent fee]
  pool[Pool cash] --> seat[Marks balance]
  loan --> debt[Debt on the book or the stock]
```

## Gifting

A gift is a link. The sender registers a claim key, picks a lifetime of 1 to 90 days, and the recipient opens it with the secret in the link. The sender can open their own gift.

A USDC gift charges the same 1 percent fee, rounded up. `a` is the amount the recipient receives. The sender pays `a + Fee`. The amount waits in gift escrow. The fee stays with the desk. On claim, escrow pays `a` to the recipient's seat.

```
Fee = ceil(a · 100 / 10_000)
Sender pays = a + Fee
Recipient receives = a
```

A position gift can send part of the equity. `w` is the dollar amount, and `Equity` is the live equity of the book. The program takes the same fraction of the size, the collateral, and the debt, and the entry stays put. The rest of the position stays open. Sending the whole equity takes the position. The fee is 1 percent of `w`.

```
0 < w ≤ Equity
Fee = ceil(w · 100 / 10_000)
```

An older position gift, with no dollar amount, still freezes the whole book. Claiming a dollar slice opens it on the recipient's book for that market. The recipient needs that book empty. Cancelling or refunding adds the slice back to the sender. If the sender and the recipient are the same wallet, the slice is restored in place.

A stock gift locks free units. The fee is 1 percent of their value at the posted mark, paid in USDC from the sender's seat. `u` is the units the recipient receives and `P` is the posted price:

```
Value = u · P / 1_000_000
Fee   = ceil(Value · 100 / 10_000)
```

The units wait on the gift until the claim. Claiming credits them to the recipient's holding. Cancelling or refunding returns them to the sender's free units.

```mermaid
sequenceDiagram
  participant Sender
  participant Escrow
  participant Recipient
  Sender->>Escrow: USDC plus the 1 percent fee, a frozen position, or locked stock
  Sender->>Recipient: link with the claim secret
  Recipient->>Escrow: claim
  Escrow->>Recipient: the USDC, the position, or the stock
```
