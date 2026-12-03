export type Stock = {
  symbol: string;
  name: string;
  image: string;
  price: number;
  volume: number;
  change: number;
  /** Dollar width between the posted bid and ask. Null when that book is not published. */
  spread: number | null;
};

const UNIT = 1_000_000n;

/** USDC atoms for a dollar price. One atom is one millionth of a dollar. */
export function priceAtoms(price: number) {
  if (!(price > 0) || !Number.isFinite(price)) return 0n;
  const [whole, frac = ""] = price.toFixed(6).split(".");
  return BigInt(whole) * UNIT + BigInt(frac);
}

/** Atoms for a decimal the user typed, up to 6 places. Null when the text is not an amount. */
export function decimalAtoms(text: string) {
  const cleaned = text.trim();
  if (!/^\d+(\.\d{0,6})?$/.test(cleaned)) return null;
  const [whole, frac = ""] = cleaned.split(".");
  const amount = BigInt(whole) * UNIT + BigInt((frac + "000000").slice(0, 6));
  return amount > 0n ? amount : null;
}

export function shareUnits(payment: bigint, price: bigint) {
  if (payment <= 0n || price <= 0n) return 0n;
  return (payment * UNIT) / price;
}

/** Principal that still fits under half of `value` after the 1 percent fee. */
export function borrowRoom(value: bigint, debt: bigint) {
  if (value <= 0n) return 0n;
  const half = value / 2n;
  if (half <= debt) return 0n;
  const room = half - debt;
  let principal = (room * 10_000n) / 10_100n;
  const charge = (amount: bigint) => (amount * 100n + 9_999n) / 10_000n;
  while (principal > 0n && principal + charge(principal) > room) principal -= 1n;
  return principal;
}

export function shareCost(units: bigint, price: bigint) {
  if (units <= 0n || price <= 0n) return 0n;
  return (units * price) / UNIT;
}

export function sharesText(units: bigint) {
  const whole = units / UNIT;
  const frac = (units % UNIT).toString().padStart(6, "0").replace(/0+$/, "");
  return frac ? `${whole.toLocaleString("en-US")}.${frac}` : whole.toLocaleString("en-US");
}
