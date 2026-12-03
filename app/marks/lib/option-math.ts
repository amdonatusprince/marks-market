/** One contract is 1_000_000 micro. Prices are USDC atoms, six decimals. */
const UNIT = 1_000_000n;

/** Width of a call (cap above the strike) or a put (cap below the strike). */
export function optionWidth(call: boolean, strike: bigint, cap: bigint) {
  const width = call ? cap - strike : strike - cap;
  return width > 0n ? width : null;
}

/** Atoms locked or paid for `micro` contracts at `perContract` atoms each. */
export function optionNotional(perContract: bigint, micro: bigint) {
  if (perContract <= 0n || micro <= 0n) return null;
  const total = (perContract * micro) / UNIT;
  return total > 0n ? total : null;
}

/**
 * Buyer payoff if the option were settled at `mark`.
 * A call pays the rise from strike to cap. A put pays the fall from strike to cap.
 */
export function optionPayoff(
  call: boolean,
  mark: bigint,
  strike: bigint,
  cap: bigint,
  micro: bigint,
) {
  const width = optionWidth(call, strike, cap);
  if (width === null || mark <= 0n || micro <= 0n) return null;
  const raw = call
    ? mark > strike
      ? mark - strike
      : 0n
    : strike > mark
      ? strike - mark
      : 0n;
  const intrinsic = raw > width ? width : raw;
  return (intrinsic * micro) / UNIT;
}

/** Price where the buyer has neither a gain nor a loss against the premium. */
export function optionBreakEven(call: boolean, strike: bigint, premium: bigint) {
  const next = call ? strike + premium : strike - premium;
  return next > 0n ? next : null;
}

/** How many times the width covers the premium. This is the leverage, and the loss stays the premium. */
export function optionLeverage(width: bigint, premium: bigint) {
  if (premium <= 0n || width <= 0n) return null;
  return Number(width) / Number(premium);
}
