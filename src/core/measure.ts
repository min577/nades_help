// Width measurement from an intensity profile perpendicular to a fibre (FWHM, sub-pixel).

import { Gray, bilinear } from './filters';

export interface Measurement {
  id: number;
  source: 'auto' | 'click' | 'line';
  /** fibre segment index (auto only, -1 otherwise) */
  segment: number;
  /** centre point (full-res px) */
  cx: number;
  cy: number;
  /** edge points (full-res px) */
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** FWHM width (or drawn length for line measurements) */
  widthPx: number;
  /** profile depth (grey levels); 0 for manual line measurements */
  contrast: number;
  /** unit normal across the fibre */
  nx: number;
  ny: number;
  /** model-fit diameters (px); undefined if the fit failed or was not run */
  cylPx?: number;
  ribPx?: number;
}

const STEP = 0.25;

export interface ProfileResult {
  widthPx: number;
  contrast: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  cx: number;
  cy: number;
  nx: number;
  ny: number;
  /** shoulder positions along the normal, relative to (cx, cy) */
  tL: number;
  tR: number;
}

/**
 * Sample the smoothed image along the normal (nx, ny) through (cx, cy) and measure the
 * full width at half depth of the dark dip nearest the centre.
 * Each side's baseline is the shoulder (local maximum) of the profile, so neighbouring
 * fibres in dense networks do not inflate the reference level.
 */
export function measureProfile(
  sm: Gray,
  cx: number,
  cy: number,
  nx: number,
  ny: number,
  opts: { half?: number; search?: number; minContrast?: number } = {},
): ProfileResult | null {
  const half = opts.half ?? 45;
  const search = opts.search ?? 8;
  const minContrast = opts.minContrast ?? 8;
  const n = Math.round((2 * half) / STEP) + 1;
  const xs0 = cx - half * nx;
  const ys0 = cy - half * ny;
  const xe = cx + half * nx;
  const ye = cy + half * ny;
  if (Math.min(xs0, xe) < 0 || Math.min(ys0, ye) < 0 || Math.max(xs0, xe) >= sm.w - 1 || Math.max(ys0, ye) >= sm.h - 1)
    return null;
  const raw = new Float32Array(n);
  for (let i = 0; i < n; i++) raw[i] = bilinear(sm, xs0 + i * STEP * nx, ys0 + i * STEP * ny);
  // 5-tap moving average (1.25 px)
  const p = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0, c = 0;
    for (let k = -2; k <= 2; k++) {
      const j = i + k;
      if (j >= 0 && j < n) { s += raw[j]; c++; }
    }
    p[i] = s / c;
  }
  const c = (n - 1) >> 1;
  const w = Math.round(search / STEP);
  let i0 = c - w;
  for (let i = c - w; i <= c + w; i++) if (p[i] < p[i0]) i0 = i;
  const pmin = p[i0];
  const stopGap = Math.round(2 / STEP);
  const shoulder = (dir: number): [number, number] => {
    let i = i0, best = pmin, bi = i0;
    while (i > 0 && i < n - 1) {
      i += dir;
      if (p[i] > best) { best = p[i]; bi = i; }
      else if (best - p[i] > 3 && Math.abs(i - bi) > stopGap) break;
    }
    return [best, bi];
  };
  const [sL, iL] = shoulder(-1);
  const [sR, iR] = shoulder(1);
  const depth = Math.min(sL, sR) - pmin;
  if (depth < minContrast) return null;
  const lvl = pmin + depth / 2;
  let l = i0;
  while (l > iL && p[l] < lvl) l--;
  let r = i0;
  while (r < iR && p[r] < lvl) r++;
  if (p[l] < lvl || p[r] < lvl) return null;
  const lf = l + (lvl - p[l]) / (p[l + 1] - p[l] || 1e-9);
  const rf = r - 1 + (lvl - p[r - 1]) / (p[r] - p[r - 1] || 1e-9);
  const widthPx = (rf - lf) * STEP;
  const mid = ((lf + rf) / 2) * STEP;
  return {
    widthPx,
    contrast: depth,
    x0: xs0 + lf * STEP * nx,
    y0: ys0 + lf * STEP * ny,
    x1: xs0 + rf * STEP * nx,
    y1: ys0 + rf * STEP * ny,
    cx: xs0 + mid * nx,
    cy: ys0 + mid * ny,
    nx,
    ny,
    tL: (iL - (lf + rf) / 2) * STEP,
    tR: (iR - (lf + rf) / 2) * STEP,
  };
}

/**
 * Measure at a user click: find the local fibre direction as the angle whose line through
 * the point is darkest, then take the FWHM across it. Re-centres once on the dip.
 */
export function measureAtPoint(sm: Gray, x: number, y: number, minContrast = 4): ProfileResult | null {
  const L = 14;
  const bestDir = (px: number, py: number) => {
    let bestA = 0, bestV = Infinity;
    for (let a = 0; a < 180; a += 3) {
      const t = (a * Math.PI) / 180;
      const dx = Math.cos(t), dy = Math.sin(t);
      let s = 0, cnt = 0;
      for (let k = -L; k <= L; k++) {
        const sx = px + k * dx, sy = py + k * dy;
        if (sx < 0 || sy < 0 || sx >= sm.w - 1 || sy >= sm.h - 1) continue;
        s += bilinear(sm, sx, sy);
        cnt++;
      }
      if (cnt && s / cnt < bestV) { bestV = s / cnt; bestA = t; }
    }
    return bestA;
  };
  let t = bestDir(x, y);
  let r = measureProfile(sm, x, y, -Math.sin(t), Math.cos(t), { minContrast, search: 10 });
  if (!r) return null;
  t = bestDir(r.cx, r.cy);
  return measureProfile(sm, r.cx, r.cy, -Math.sin(t), Math.cos(t), { minContrast, search: 4 }) ?? r;
}
