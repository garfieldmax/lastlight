/**
 * Seeded value noise. Dependency-free and deterministic: the same seed and the
 * same coordinate always give the same number, on any machine, so a run's
 * landscape reloads identically.
 *
 * Value noise rather than simplex because it is a dozen lines, and at the
 * octave counts used here the difference is invisible under a stylised palette.
 */

/** Hash of an integer lattice point to 0..1. */
function hash2(ix: number, iy: number, seed: number): number {
  let h = (seed ^ Math.imul(ix | 0, 374761393) ^ Math.imul(iy | 0, 668265263)) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

/** Hash used for scatter decisions: one integer pair to one 0..1 draw. */
export function hash01(ix: number, iy: number, seed: number): number {
  return hash2(ix, iy, seed);
}

function smooth(t: number): number {
  return t * t * (3 - 2 * t);
}

export class Noise2D {
  constructor(private seed: number) {
    this.seed = seed >>> 0 || 1;
  }

  /** Value noise in 0..1. */
  at(x: number, y: number): number {
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const fx = smooth(x - x0);
    const fy = smooth(y - y0);
    const a = hash2(x0, y0, this.seed);
    const b = hash2(x0 + 1, y0, this.seed);
    const c = hash2(x0, y0 + 1, this.seed);
    const d = hash2(x0 + 1, y0 + 1, this.seed);
    const top = a + (b - a) * fx;
    const bottom = c + (d - c) * fx;
    return top + (bottom - top) * fy;
  }

  /** Value noise in -1..1. */
  signed(x: number, y: number): number {
    return this.at(x, y) * 2 - 1;
  }

  /** Sum of octaves, normalised back to 0..1. */
  fbm(x: number, y: number, octaves = 4, lacunarity = 2, gain = 0.5): number {
    let amp = 1;
    let freq = 1;
    let sum = 0;
    let norm = 0;
    for (let i = 0; i < octaves; i++) {
      sum += this.at(x * freq, y * freq) * amp;
      norm += amp;
      amp *= gain;
      freq *= lacunarity;
    }
    return sum / norm;
  }

  /**
   * Ridged noise: creases instead of blobs. Used for the rocky spine so the map
   * has one readable high side rather than uniform lumps.
   */
  ridge(x: number, y: number, octaves = 3): number {
    let amp = 1;
    let freq = 1;
    let sum = 0;
    let norm = 0;
    for (let i = 0; i < octaves; i++) {
      sum += (1 - Math.abs(this.signed(x * freq, y * freq))) * amp;
      norm += amp;
      amp *= 0.5;
      freq *= 2;
    }
    return sum / norm;
  }
}
