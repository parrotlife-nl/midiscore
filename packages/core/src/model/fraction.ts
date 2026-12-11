/** Exact rational number, used for positions and durations in whole notes (proposal §7.1). */
export interface Fraction {
  n: number;
  d: number;
}

function gcd(a: number, b: number): number {
  a = Math.abs(a);
  b = Math.abs(b);
  while (b) [a, b] = [b, a % b];
  return a || 1;
}

export function frac(n: number, d = 1): Fraction {
  if (d === 0) throw new Error('zero denominator');
  if (d < 0) {
    n = -n;
    d = -d;
  }
  const g = gcd(n, d);
  return { n: n / g, d: d / g };
}

/** Ticks per whole note. Internal time unit is 480 per quarter (proposal §6.2). */
export const PPQ = 480;
export const WHOLE = PPQ * 4;

export const ticksToFrac = (t: number): Fraction => frac(Math.round(t), WHOLE);
export const fracToTicks = (f: Fraction): number => (f.n * WHOLE) / f.d;
export const add = (a: Fraction, b: Fraction): Fraction => frac(a.n * b.d + b.n * a.d, a.d * b.d);
export const sub = (a: Fraction, b: Fraction): Fraction => frac(a.n * b.d - b.n * a.d, a.d * b.d);
export const cmp = (a: Fraction, b: Fraction): number => a.n * b.d - b.n * a.d;
export const eq = (a: Fraction, b: Fraction): boolean => cmp(a, b) === 0;
export const toNumber = (f: Fraction): number => f.n / f.d;
