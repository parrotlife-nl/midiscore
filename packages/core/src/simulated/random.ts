/** Seeded randomness for simulated ports: the same seed gives the same run, so tests are deterministic. */

export interface Random {
  /** Uniform in [0, 1). */
  next(): number;
  /** Normally distributed (Box–Muller). */
  normal(mean: number, sd: number): number;
}

/** mulberry32: small, fast and good enough for timing simulations. */
export function seededRandom(seed: number): Random {
  let a = seed >>> 0;
  let spare: number | null = null;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    normal(mean, sd) {
      if (spare !== null) {
        const z = spare;
        spare = null;
        return mean + sd * z;
      }
      let u = 0;
      while (u === 0) u = next();
      const v = next();
      const r = Math.sqrt(-2 * Math.log(u));
      spare = r * Math.sin(2 * Math.PI * v);
      return mean + sd * r * Math.cos(2 * Math.PI * v);
    },
  };
}

/** A distribution of milliseconds; a plain number is a fixed value. */
export type Distribution =
  | number
  | { kind: 'fixed'; value: number }
  | { kind: 'normal'; mean: number; sd: number }
  | { kind: 'uniform'; min: number; max: number }
  /** exp of a normal(mu, sigma): never negative, with the long right tail of real latencies. */
  | { kind: 'lognormal'; mu: number; sigma: number }
  /** The values in turn, repeating from the start when they run out. */
  | { kind: 'list'; values: number[] }
  /** One of the parts, picked by weight: a heavy tail is a narrow normal plus a rare wide one. */
  | { kind: 'mixture'; parts: { weight: number; dist: Distribution }[] };

/** A sampler for `dist`; list positions are kept per sampler. */
export function sampler(dist: Distribution, rng: Random): () => number {
  if (typeof dist === 'number') return () => dist;
  switch (dist.kind) {
    case 'fixed':
      return () => dist.value;
    case 'normal':
      return () => rng.normal(dist.mean, dist.sd);
    case 'uniform':
      return () => dist.min + (dist.max - dist.min) * rng.next();
    case 'lognormal':
      return () => Math.exp(rng.normal(dist.mu, dist.sigma));
    case 'list': {
      if (!dist.values.length) throw new RangeError('list distribution needs at least one value');
      let i = 0;
      return () => dist.values[i++ % dist.values.length];
    }
    case 'mixture': {
      const total = dist.parts.reduce((s, p) => s + p.weight, 0);
      if (!(total > 0)) throw new RangeError('mixture distribution needs a positive total weight');
      const parts = dist.parts.map((p) => ({ weight: p.weight / total, draw: sampler(p.dist, rng) }));
      return () => {
        let u = rng.next();
        for (const p of parts) {
          if ((u -= p.weight) < 0) return p.draw();
        }
        return parts[parts.length - 1].draw();
      };
    }
  }
}

/** A second stream for the same seed, for yes/no events (loss, drops), so switching them on leaves the main stream as it was. */
export function eventRandom(seed: number): Random {
  return seededRandom(seed ^ 0x5bd1e995);
}
