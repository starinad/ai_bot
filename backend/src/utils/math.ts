import Decimal from 'decimal.js';

Decimal.set({ precision: 28, rounding: Decimal.ROUND_HALF_UP });

export function toDecimal(value: string | number): Decimal {
  return new Decimal(value);
}

export function add(a: string | number, b: string | number): string {
  return new Decimal(a).plus(new Decimal(b)).toString();
}

export function sub(a: string | number, b: string | number): string {
  return new Decimal(a).minus(new Decimal(b)).toString();
}

export function mul(a: string | number, b: string | number): string {
  return new Decimal(a).times(new Decimal(b)).toString();
}

export function div(a: string | number, b: string | number): string {
  return new Decimal(a).div(new Decimal(b)).toString();
}

export function abs(a: string | number): string {
  return new Decimal(a).abs().toString();
}

export function gt(a: string | number, b: string | number): boolean {
  return new Decimal(a).gt(new Decimal(b));
}

export function gte(a: string | number, b: string | number): boolean {
  return new Decimal(a).gte(new Decimal(b));
}

export function lt(a: string | number, b: string | number): boolean {
  return new Decimal(a).lt(new Decimal(b));
}

export function lte(a: string | number, b: string | number): boolean {
  return new Decimal(a).lte(new Decimal(b));
}

export function eq(a: string | number, b: string | number): boolean {
  return new Decimal(a).eq(new Decimal(b));
}

export function toFixed(value: string | number, decimals: number): string {
  return new Decimal(value).toFixed(decimals);
}

export function toNumber(value: string | number): number {
  return new Decimal(value).toNumber();
}

export function percentChange(from: string | number, to: string | number): string {
  const f = new Decimal(from);
  if (f.isZero()) return '0';
  return new Decimal(to).minus(f).div(f).times(100).toString();
}

export function clamp(value: string | number, min: string | number, max: string | number): string {
  const v = new Decimal(value);
  const lo = new Decimal(min);
  const hi = new Decimal(max);
  if (v.lt(lo)) return lo.toString();
  if (v.gt(hi)) return hi.toString();
  return v.toString();
}
