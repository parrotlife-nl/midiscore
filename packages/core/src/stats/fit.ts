import { assertSamples } from './basic';

export interface LineFit {
  /** Change in y per unit of x. */
  slope: number;
  /** y at x = 0. */
  intercept: number;
  /** y − fitted y, per point, in input order. */
  residuals: number[];
  /**
   * Coefficient of determination, 0–1. When every y is equal the line fits
   * exactly and r² is 1.
   */
  r2: number;
}

/**
 * Ordinary least-squares line y = slope · x + intercept.
 *
 * Sums are taken around the means, so large timestamps (performance.now() after
 * hours, ~10⁷ ms) over long runs (86,000 clock pulses) keep their precision.
 * Throws when fewer than two points are given or when every x is equal (the
 * slope is then undefined).
 */
export function lineFit(x: readonly number[], y: readonly number[]): LineFit {
  if (x.length !== y.length) throw new RangeError(`lineFit: x has ${x.length} points, y has ${y.length}`);
  assertSamples(x, 'lineFit x');
  assertSamples(y, 'lineFit y');
  const n = x.length;
  if (n < 2) throw new RangeError('lineFit: needs at least two points');
  let mx = 0;
  let my = 0;
  for (let i = 0; i < n; i++) {
    mx += x[i]!;
    my += y[i]!;
  }
  mx /= n;
  my /= n;
  let sxx = 0;
  let sxy = 0;
  let syy = 0;
  for (let i = 0; i < n; i++) {
    const dx = x[i]! - mx;
    const dy = y[i]! - my;
    sxx += dx * dx;
    sxy += dx * dy;
    syy += dy * dy;
  }
  if (sxx === 0) throw new RangeError('lineFit: every x is equal, the slope is undefined');
  const slope = sxy / sxx;
  const intercept = my - slope * mx;
  const residuals = new Array<number>(n);
  let ssRes = 0;
  for (let i = 0; i < n; i++) {
    const r = y[i]! - (my + slope * (x[i]! - mx));
    residuals[i] = r;
    ssRes += r * r;
  }
  const r2 = syy === 0 ? 1 : Math.max(0, 1 - ssRes / syy);
  return { slope, intercept, residuals, r2 };
}
