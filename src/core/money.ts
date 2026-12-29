/** A whole number of US cents. All stored amounts use this unit. */
export type Cents = number;

/**
 * A unit price in millionths of a dollar. Unit prices can be smaller than one
 * cent. For example, an API call at $0.004 is 4,000 micros.
 */
export type Micros = number;

const MICROS_PER_CENT = 10_000n;

export function dollars(amount: number): Cents {
  return Math.round(amount * 100);
}

export function unitPrice(amount: number): Micros {
  return Math.round(amount * 1_000_000);
}

/** Divides two integers and rounds half away from zero. */
export function divideRounded(numerator: bigint, denominator: bigint): bigint {
  if (denominator <= 0n) throw new RangeError("The denominator must be positive.");
  const negative = numerator < 0n;
  const size = negative ? -numerator : numerator;
  const rounded = (size * 2n + denominator) / (denominator * 2n);
  return negative ? -rounded : rounded;
}

/** Calculates amount × part ÷ whole, rounded to the cent. */
export function prorate(amount: Cents, part: number, whole: number): Cents {
  return Number(divideRounded(BigInt(amount) * BigInt(part), BigInt(whole)));
}

/** Calculates quantity × unit price, rounded to the cent. */
export function extend(quantity: number, price: Micros): Cents {
  return Number(divideRounded(BigInt(quantity) * BigInt(price), MICROS_PER_CENT));
}

export function sum(amounts: readonly Cents[]): Cents {
  return amounts.reduce((total, amount) => total + amount, 0);
}

/**
 * Splits an amount in proportion to the weights. The parts always add up to
 * the amount. Leftover cents go to the parts with the largest remainders.
 */
export function allocate(amount: Cents, weights: readonly number[]): Cents[] {
  const totalWeight = sum(weights);
  if (totalWeight <= 0 || weights.some((w) => w < 0)) {
    throw new RangeError("Weights must be zero or more, and their total must be positive.");
  }
  const whole = BigInt(totalWeight);
  const shares = weights.map((weight, index) => {
    const exact = BigInt(amount) * BigInt(weight);
    return { index, cents: exact / whole, remainder: exact % whole };
  });
  const placed = shares.reduce((total, share) => total + share.cents, 0n);
  let left = BigInt(amount) - placed;
  const step = left < 0n ? -1n : 1n;
  const byRemainder = [...shares].sort((a, b) => {
    const difference = (b.remainder - a.remainder) * step;
    return difference === 0n ? a.index - b.index : difference > 0n ? 1 : -1;
  });
  for (const share of byRemainder) {
    if (left === 0n) break;
    share.cents += step;
    left -= step;
  }
  return shares.map((share) => Number(share.cents));
}

const twoDecimals = new Intl.NumberFormat("en-US", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const upToSixDecimals = new Intl.NumberFormat("en-US", { maximumFractionDigits: 6 });

export function formatCents(amount: Cents): string {
  return `${amount < 0 ? "−" : ""}$${twoDecimals.format(Math.abs(amount) / 100)}`;
}

/** Formats an amount and leaves out the cents if they are zero. */
export function formatWhole(amount: Cents): string {
  return formatCents(amount).replace(/\.00$/, "");
}

export function formatUnitPrice(price: Micros): string {
  const wholeCents = price % 10_000 === 0 && price % 1_000_000 !== 0;
  return `$${(wholeCents ? twoDecimals : upToSixDecimals).format(price / 1_000_000)}`;
}

/** Formats a count, such as 1,720,000. */
export function formatCount(count: number): string {
  return upToSixDecimals.format(count);
}
