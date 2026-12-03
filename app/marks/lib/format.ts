/** 1000 → 1,000 and 1000.64 → 1,000.64. Leaves anything that is not a plain number alone. */
export function grouped(value: bigint | number | string) {
  const text = typeof value === "number" ? String(value) : value.toString();
  const match = /^(-?)(\d+)(\.\d+)?$/.exec(text);
  if (!match) return text;
  const whole = (match[2] ?? "").replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${match[1]}${whole}${match[3] ?? ""}`;
}

export function dollars(ticks: number, tickSize: string) {
  const scale = BigInt(1000000);
  const quote = BigInt(ticks) * BigInt(tickSize);
  const whole = quote / scale;
  const frac = (quote % scale).toString().padStart(6, "0").replace(/0+$/, "");
  return frac ? `${grouped(whole)}.${frac}` : grouped(whole);
}

/** Six-decimal atoms as a grouped amount, always with two decimal places: 1,000.64. */
export function figures(atoms: bigint | string) {
  const value = typeof atoms === "string" ? BigInt(atoms) : atoms;
  const negative = value < BigInt(0);
  const abs = negative ? -value : value;
  const whole = abs / BigInt(1000000);
  const frac = (abs % BigInt(1000000)).toString().padStart(6, "0").slice(0, 2);
  return `${negative ? "-" : ""}${grouped(whole)}.${frac}`;
}

export function money(atoms: bigint | string) {
  const text = figures(atoms);
  return text.startsWith("-") ? `-$${text.slice(1)}` : `$${text}`;
}

/** A gain keeps the plus, so profit and loss read apart from a plain balance. */
export function signedMoney(atoms: bigint) {
  if (atoms > 0n) return `+${money(atoms)}`;
  return money(atoms);
}

/** Open profit in USDC atoms. A long profits when the live mark is above the entry. */
export function positionPnl(
  lots: number,
  entryAtoms: string | undefined,
  markTicks: number,
  tickSize: string,
) {
  const entry = BigInt(entryAtoms || "0");
  const mark = markTicks > 0 ? BigInt(markTicks) * BigInt(tickSize || "0") : 0n;
  const base = BigInt(Math.round(lots * 1_000_000));
  if (base === 0n || entry === 0n || mark === 0n) return null;
  return ((mark - entry) * base) / 1_000_000n;
}

export function price(ticks: number, tickSize: string) {
  return money(BigInt(ticks) * BigInt(tickSize));
}

export function openInterest(lots: number, ticks: number, tickSize: string) {
  const unit = BigInt(ticks) * BigInt(tickSize);
  const atoms = (BigInt(Math.round(lots * 1_000_000)) * unit) / BigInt(1_000_000);
  return money(atoms);
}

export function fundingWords(bps: number) {
  if (bps === 0) return "None";
  const percent = (Math.abs(bps) / 100).toFixed(2);
  return bps > 0 ? `Longs pay ${percent}%` : `Shorts pay ${percent}%`;
}

export function quote(atoms: string) {
  const scale = BigInt(1000000);
  const value = BigInt(atoms);
  const whole = value / scale;
  const frac = (value % scale).toString().padStart(2, "0").slice(0, 2);
  return `${grouped(whole)}.${frac}`;
}

export function atomsFromDollars(text: string): bigint | null {
  const trimmed = text.trim().replace(/[$,\s]/g, "");
  if (!/^\d+(\.\d*)?$/.test(trimmed)) return null;
  const [whole = "0", frac = ""] = trimmed.split(".");
  const digits = `${frac}000000`.slice(0, 6);
  return BigInt(whole) * BigInt(1000000) + BigInt(digits);
}

export function ticksFromDollars(
  text: string,
  tickSize: string,
): bigint | null {
  const atoms = atomsFromDollars(text);
  const tick = BigInt(tickSize);
  if (atoms === null || tick <= BigInt(0)) return null;
  const ticks = atoms / tick;
  return ticks > BigInt(0) ? ticks : null;
}

export function liquidationPrice(
  collateral: bigint,
  baseLots: bigint,
  entry: bigint,
  maintenanceBps: number,
) {
  if (baseLots === BigInt(0) || maintenanceBps >= 10_000 || entry <= BigInt(0))
    return null;
  const maintenance = BigInt(maintenanceBps);
  const numerator = (collateral - baseLots * entry) * BigInt(10_000);
  const denominator =
    baseLots > BigInt(0)
      ? baseLots * (maintenance - BigInt(10_000))
      : -baseLots * (maintenance + BigInt(10_000));
  if (denominator === BigInt(0)) return null;
  const price = numerator / denominator;
  return price > BigInt(0) ? price : null;
}

/** One contract is 1_000_000 of these, so a fraction of a contract still has an exact size. */
export function microOf(contracts: number) {
  if (!Number.isFinite(contracts)) return BigInt(0);
  return BigInt(Math.round(contracts * 1_000_000));
}

/** Liquidation price in dollars. The size may be a fraction of a contract. */
export function liquidationDollars(
  collateral: bigint,
  contracts: number,
  entryAtoms: bigint,
  maintenanceBps: number,
) {
  if (!contracts || entryAtoms <= BigInt(0) || maintenanceBps >= 10_000)
    return null;
  const coll = Number(collateral) / 1_000_000;
  const entry = Number(entryAtoms) / 1_000_000;
  const mm = maintenanceBps / 10_000;
  const denom =
    contracts > 0 ? contracts * (mm - 1) : -contracts * (mm + 1);
  if (denom === 0) return null;
  const next = (coll - contracts * entry) / denom;
  return next > 0 ? next : null;
}

export function sizedOrder(amount: string, ticks: bigint, tickSize: string) {
  const atoms = atomsFromDollars(amount);
  const per = ticks * BigInt(tickSize);
  if (atoms === null || ticks <= BigInt(0) || per <= BigInt(0)) return null;
  const lots = atoms / per;
  return { lots, cost: lots * per, margin: (lots * per) / BigInt(10) };
}
