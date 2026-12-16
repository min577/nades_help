// Model-based fibre width: fit a blurred projected-thickness profile to the cross-section.
//
// profile(t) = B0 + B1*t - A * (T_R ⊗ G_sigma)(t - c)
//   T_R: projected thickness of the fibre, normalised to 1 at the centre
//        cylinder: sqrt(1 - x²/R²)   ribbon (flat): 1 for |x| < R
//   G_sigma: Gaussian blur of the imaging system (estimated once per image, then fixed)
// The diameter is 2R. A, B0, B1 are solved linearly for each candidate (c, R).

import { Raster, bilinear } from './filters';

export type Shape = 'cylinder' | 'ribbon';

const RSTEP = 0.25; // radius grid (px)
const USTEP = 0.125; // lookup-table spacing (px)
const RMAX = 60;

/** Lookup tables of the blurred thickness profile f_R(u), u >= 0, per radius index. */
export class ProfileTables {
  private cache = new Map<number, Float32Array>();
  // Integration grid: x_j = -R + (j + 0.5) * DX. With R a multiple of RSTEP and u a multiple of
  // USTEP, |u - x_j| is always a multiple of DX/2, so Gaussian weights come from a lookup table.
  private static DX = USTEP / 4;
  private gauss: Float32Array;
  private sig: number;

  constructor(readonly sigma: number, readonly shape: Shape) {
    this.sig = Math.max(0.05, sigma);
    const h = ProfileTables.DX / 2;
    const n = Math.ceil((4.5 * this.sig) / h) + 1;
    this.gauss = new Float32Array(n);
    const norm = ProfileTables.DX / (Math.sqrt(2 * Math.PI) * this.sig);
    for (let i = 0; i < n; i++) this.gauss[i] = Math.exp(-((i * h) ** 2) / (2 * this.sig * this.sig)) * norm;
  }

  table(ri: number): Float32Array {
    let t = this.cache.get(ri);
    if (t) return t;
    const R = ri * RSTEP;
    const s = this.sig;
    const DX = ProfileTables.DX, h = DX / 2;
    const n = Math.ceil((R + 4.5 * s + 1) / USTEP) + 2;
    t = new Float32Array(n);
    const nJ = Math.round((2 * R) / DX);
    const th = new Float32Array(nJ);
    for (let j = 0; j < nJ; j++) {
      const x = -R + (j + 0.5) * DX;
      th[j] = this.shape === 'cylinder' ? Math.sqrt(Math.max(0, 1 - (x * x) / (R * R))) : 1;
    }
    const G = this.gauss, gMax = G.length - 1;
    for (let k = 0; k < n; k++) {
      const u = k * USTEP;
      const j0 = Math.max(0, Math.floor((u - 4.5 * s + R) / DX - 0.5));
      const j1 = Math.min(nJ - 1, Math.ceil((u + 4.5 * s + R) / DX - 0.5));
      let acc = 0;
      for (let j = j0; j <= j1; j++) {
        const gi = Math.round(Math.abs(u - (-R + (j + 0.5) * DX)) / h);
        if (gi <= gMax) acc += th[j] * G[gi];
      }
      t[k] = acc;
    }
    this.cache.set(ri, t);
    return t;
  }

  value(ri: number, u: number): number {
    const t = this.table(ri);
    const f = Math.abs(u) / USTEP;
    const k = Math.floor(f);
    if (k >= t.length - 1) return 0;
    return t[k] + (t[k + 1] - t[k]) * (f - k);
  }
}

export interface FitResult {
  diameterPx: number;
  /** centre offset along the normal, relative to the sampling origin */
  c: number;
  amplitude: number;
  /** root-mean-square residual (grey levels) */
  rms: number;
  sse: number;
}

/**
 * Cross-section sampled on the raw image, averaged along the fibre over ±halfLen px
 * (reduces noise without blurring across the fibre).
 */
export function sampleStrip(
  img: Raster, cx: number, cy: number, nx: number, ny: number, t0: number, t1: number, step = 0.5, halfLen = 4,
): { t: Float64Array; y: Float64Array } | null {
  const tx = -ny, ty = nx;
  const n = Math.floor((t1 - t0) / step) + 1;
  const t = new Float64Array(n), y = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const tt = t0 + i * step;
    let s = 0, c = 0;
    for (let a = -halfLen; a <= halfLen; a += 1) {
      const x = cx + tt * nx + a * tx, yy = cy + tt * ny + a * ty;
      if (x < 0 || yy < 0 || x >= img.w - 1 || yy >= img.h - 1) return null;
      s += bilinear(img, x, yy);
      c++;
    }
    t[i] = tt;
    y[i] = s / c;
  }
  return { t, y };
}

/** Linear least squares for y ≈ B0 + B1 t - A m. Returns SSE and A (Infinity if A <= 0). */
function solve3(t: Float64Array, y: Float64Array, m: Float64Array, pre: { n: number; st: number; stt: number; sy: number; sty: number; syy: number }) {
  let sm = 0, smm = 0, smt = 0, smy = 0;
  for (let i = 0; i < t.length; i++) {
    const v = m[i];
    sm += v; smm += v * v; smt += v * t[i]; smy += v * y[i];
  }
  // normal equations for columns [1, t, -m]
  const a11 = pre.n, a12 = pre.st, a13 = -sm, a22 = pre.stt, a23 = -smt, a33 = smm;
  const b1 = pre.sy, b2 = pre.sty, b3 = -smy;
  const det = a11 * (a22 * a33 - a23 * a23) - a12 * (a12 * a33 - a23 * a13) + a13 * (a12 * a23 - a22 * a13);
  if (Math.abs(det) < 1e-12) return { sse: Infinity, A: 0 };
  const inv = 1 / det;
  const x1 = (b1 * (a22 * a33 - a23 * a23) - a12 * (b2 * a33 - a23 * b3) + a13 * (b2 * a23 - a22 * b3)) * inv;
  const x2 = (a11 * (b2 * a33 - a23 * b3) - b1 * (a12 * a33 - a23 * a13) + a13 * (a12 * b3 - b2 * a13)) * inv;
  const x3 = (a11 * (a22 * b3 - b2 * a23) - a12 * (a12 * b3 - b2 * a13) + b1 * (a12 * a23 - a22 * a13)) * inv;
  if (x3 <= 0) return { sse: Infinity, A: x3 };
  // SSE = yᵀy - 2 xᵀb + xᵀAx
  const sse =
    pre.syy - 2 * (x1 * b1 + x2 * b2 + x3 * b3) +
    (x1 * (a11 * x1 + a12 * x2 + a13 * x3) + x2 * (a12 * x1 + a22 * x2 + a23 * x3) + x3 * (a13 * x1 + a23 * x2 + a33 * x3));
  return { sse: Math.max(0, sse), A: x3 };
}

/**
 * Fit the model to a sampled profile. c0 / r0: initial centre (on the t axis) and radius,
 * typically from the FWHM measurement.
 */
export function fitSampled(
  tab: ProfileTables, t: Float64Array, y: Float64Array, c0: number, r0: number,
): FitResult | null {
  const n = t.length;
  if (n < 8) return null;
  const pre = { n, st: 0, stt: 0, sy: 0, sty: 0, syy: 0 };
  for (let i = 0; i < n; i++) {
    pre.st += t[i]; pre.stt += t[i] * t[i]; pre.sy += y[i]; pre.sty += t[i] * y[i]; pre.syy += y[i] * y[i];
  }
  const m = new Float64Array(n);
  const evalAt = (c: number, ri: number) => {
    for (let i = 0; i < n; i++) m[i] = tab.value(ri, t[i] - c);
    return solve3(t, y, m, pre);
  };
  const riLo = Math.max(1, Math.floor((0.4 * r0 - 1) / RSTEP));
  const riHi = Math.min(Math.round(RMAX / RSTEP), Math.ceil((1.8 * r0 + 2) / RSTEP));
  let best = { sse: Infinity, c: c0, ri: riLo, A: 0 };
  // coarse grid on c, then on R, then a joint local refinement
  for (let c = c0 - 1.5; c <= c0 + 1.5 + 1e-9; c += 0.5) {
    for (let ri = riLo; ri <= riHi; ri += 2) {
      const r = evalAt(c, ri);
      if (r.sse < best.sse) best = { sse: r.sse, c, ri, A: r.A };
    }
  }
  if (!isFinite(best.sse)) return null;
  for (let it = 0; it < 2; it++) {
    const cb = best.c, rb = best.ri;
    for (let c = cb - 0.5; c <= cb + 0.5 + 1e-9; c += 0.125) {
      for (let ri = Math.max(1, rb - 3); ri <= Math.min(riHi + 4, rb + 3); ri++) {
        const r = evalAt(c, ri);
        if (r.sse < best.sse) best = { sse: r.sse, c, ri, A: r.A };
      }
    }
  }
  // parabolic refinement of R between grid points
  let R = best.ri * RSTEP;
  if (best.ri > 1) {
    const sm = evalAt(best.c, best.ri - 1).sse, sp = evalAt(best.c, best.ri + 1).sse;
    const den = sm - 2 * best.sse + sp;
    if (isFinite(den) && den > 0) R += (RSTEP * 0.5 * (sm - sp)) / den;
  }
  // radius at the search boundary means the fit did not converge on a minimum
  if (best.ri <= riLo || best.ri >= riHi + 4) return null;
  return { diameterPx: 2 * R, c: best.c, amplitude: best.A, rms: Math.sqrt(best.sse / n), sse: best.sse };
}

/** Sample around a point and fit. t-window [tL, tR] is relative to (cx, cy) along the normal. */
export function fitAt(
  tab: ProfileTables, img: Raster, cx: number, cy: number, nx: number, ny: number,
  tL: number, tR: number, c0: number, r0: number,
): FitResult | null {
  const pad = r0 + 3 * tab.sigma + 3;
  const a = Math.min(tL, c0 - pad), b = Math.max(tR, c0 + pad);
  const s = sampleStrip(img, cx, cy, nx, ny, a, b);
  if (!s) return null;
  return fitSampled(tab, s.t, s.y, c0, r0);
}

export interface FitCandidate {
  cx: number;
  cy: number;
  nx: number;
  ny: number;
  tL: number;
  tR: number;
  fwhmPx: number;
}

export const DEFAULT_SIGMA = 1.2;

export interface ModelEstimate {
  /** shape whose fits leave the smaller residual on well-resolved fibres */
  shape: Shape;
  sigma: Record<Shape, number>;
  /** false when too few wide fibres: defaults are used */
  estimated: boolean;
  /** number of fibres used */
  n: number;
  /** total residual of ribbon / cylinder at their best sigma (>1 favours cylinder) */
  ratio: number;
}

/**
 * Estimate imaging blur and cross-section shape from well-resolved fibres (FWHM >= 10 px):
 * for each shape, the blur sigma minimising the total residual; then the shape with the lower one.
 * Narrow fibres cannot separate width from blur, so they are not used.
 */
export function estimateModel(img: Raster, cands: FitCandidate[]): ModelEstimate {
  const grid = [0.25, 0.4, 0.6, 0.8, 1.0, 1.25, 1.5, 1.75, 2.0, 2.5, 3.0, 3.5];
  const use = cands.filter((c) => c.fwhmPx >= 10).slice(0, 160);
  const fallback: ModelEstimate = {
    shape: 'cylinder', sigma: { cylinder: DEFAULT_SIGMA, ribbon: DEFAULT_SIGMA }, estimated: false, n: use.length, ratio: NaN,
  };
  if (use.length < 15) return fallback;
  const samples = use.map((c) => {
    const pad = c.fwhmPx / 2 + 12;
    return sampleStrip(img, c.cx, c.cy, c.nx, c.ny, Math.min(c.tL, -pad), Math.max(c.tR, pad));
  });
  const shapes: Shape[] = ['cylinder', 'ribbon'];
  const sse = shapes.map((shape) =>
    grid.map((sg) => {
      const tab = new ProfileTables(sg, shape);
      return use.map((c, i) => {
        const s = samples[i];
        return s ? fitSampled(tab, s.t, s.y, 0, c.fwhmPx / 2)?.sse ?? Infinity : Infinity;
      });
    }),
  );
  // compare on the same fibres: those every (shape, sigma) fit succeeded on
  const ok = use.map((_, i) => sse.every((bySig) => bySig.every((row) => isFinite(row[i]))));
  if (ok.filter(Boolean).length < 10) return fallback;
  const best = sse.map((bySig) => {
    const tot = bySig.map((row) => row.reduce((a, v, i) => (ok[i] ? a + v : a), 0));
    let gi = 0;
    for (let g = 1; g < grid.length; g++) if (tot[g] < tot[gi]) gi = g;
    let sigma = grid[gi];
    if (gi > 0 && gi < grid.length - 1) {
      const [x0, x1, x2] = [grid[gi - 1], grid[gi], grid[gi + 1]];
      const [y0, y1, y2] = [tot[gi - 1], tot[gi], tot[gi + 1]];
      const d = (x0 - x1) * (x0 - x2) * (x1 - x2);
      const A = (x2 * (y1 - y0) + x1 * (y0 - y2) + x0 * (y2 - y1)) / d;
      const B = (x2 * x2 * (y0 - y1) + x1 * x1 * (y2 - y0) + x0 * x0 * (y1 - y2)) / d;
      if (A > 0) sigma = Math.min(x2, Math.max(x0, -B / (2 * A)));
    }
    return { sigma, tot: tot[gi] };
  });
  return {
    shape: best[0].tot <= best[1].tot ? 'cylinder' : 'ribbon',
    sigma: { cylinder: best[0].sigma, ribbon: best[1].sigma },
    estimated: true,
    n: ok.filter(Boolean).length,
    ratio: best[1].tot / best[0].tot,
  };
}
