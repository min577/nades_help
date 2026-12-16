import type { Measurement } from './core/measure';

export interface Calibration {
  /** scale-bar length in px */
  barPx: number;
  /** scale-bar length in nm */
  barNm: number;
  source: 'auto' | 'manual' | 'none';
}

export const nmPerPx = (c: Calibration) => (c.barPx > 0 ? c.barNm / c.barPx : NaN);

export interface Filters {
  minNm: number;
  maxNm: number;
  minContrast: number;
}

export interface ImageEntry {
  id: string;
  name: string;
  /** folder path inside a dropped folder / zip, if any (used as sample group) */
  group: string;
  file: File;
  w: number;
  h: number;
  bitmap: ImageBitmap | null;
  status: 'loading' | 'ready' | 'analyzing' | 'done' | 'error';
  progress: { stage: string; f: number } | null;
  error?: string;
  calib: Calibration;
  measurements: Measurement[];
  paths: Array<Array<[number, number]>>;
  analysisMs?: number;
}

/** Whether an auto measurement passes the display/statistics filters. Manual ones always count. */
export function passes(m: Measurement, nmpp: number, f: Filters): boolean {
  if (m.source === 'line') return true;
  const nm = m.widthPx * nmpp;
  if (nm < f.minNm || nm > f.maxNm) return false;
  if (m.source === 'auto' && m.contrast < f.minContrast) return false;
  return true;
}

export type StatMode = 'point' | 'fibre';

/**
 * Widths (nm) used for statistics.
 * point: every measurement. fibre: the median of each auto-detected fibre segment,
 * plus every manual measurement as its own fibre.
 */
export function widthsOf(img: ImageEntry, f: Filters, mode: StatMode): number[] {
  const k = nmPerPx(img.calib);
  if (!isFinite(k)) return [];
  const ms = img.measurements.filter((m) => passes(m, k, f));
  if (mode === 'point') return ms.map((m) => m.widthPx * k);
  const bySeg = new Map<number, number[]>();
  const out: number[] = [];
  for (const m of ms) {
    if (m.source !== 'auto') { out.push(m.widthPx * k); continue; }
    const a = bySeg.get(m.segment) ?? [];
    a.push(m.widthPx * k);
    bySeg.set(m.segment, a);
  }
  for (const a of bySeg.values()) out.push(median(a));
  return out;
}

export function median(a: number[]): number {
  if (!a.length) return NaN;
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export interface Summary {
  n: number;
  mean: number;
  sd: number;
  median: number;
  min: number;
  max: number;
  q1: number;
  q3: number;
}

export function summarize(a: number[]): Summary {
  const n = a.length;
  if (!n) return { n: 0, mean: NaN, sd: NaN, median: NaN, min: NaN, max: NaN, q1: NaN, q3: NaN };
  const s = [...a].sort((x, y) => x - y);
  const mean = s.reduce((p, v) => p + v, 0) / n;
  const sd = n > 1 ? Math.sqrt(s.reduce((p, v) => p + (v - mean) ** 2, 0) / (n - 1)) : 0;
  const q = (p: number) => {
    const i = p * (n - 1), lo = Math.floor(i), hi = Math.ceil(i);
    return s[lo] + (s[hi] - s[lo]) * (i - lo);
  };
  return { n, mean, sd, median: q(0.5), min: s[0], max: s[n - 1], q1: q(0.25), q3: q(0.75) };
}

export function fmt(v: number, d = 2): string {
  return isFinite(v) ? v.toFixed(d) : '–';
}

// ---------- export ----------

function csvCell(v: string | number): string {
  const s = String(v);
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

export function toCsv(rows: Array<Array<string | number>>): string {
  // BOM so Excel opens Korean text correctly
  return '﻿' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n');
}

export function measurementRows(images: ImageEntry[], f: Filters): Array<Array<string | number>> {
  const rows: Array<Array<string | number>> = [
    ['group', 'image', 'id', 'source', 'fibre_segment', 'center_x_px', 'center_y_px', 'width_px', 'width_nm', 'contrast', 'nm_per_px'],
  ];
  for (const img of images) {
    const k = nmPerPx(img.calib);
    for (const m of img.measurements) {
      if (!passes(m, k, f)) continue;
      rows.push([
        img.group, img.name, m.id, m.source, m.segment, m.cx.toFixed(1), m.cy.toFixed(1),
        m.widthPx.toFixed(3), isFinite(k) ? (m.widthPx * k).toFixed(3) : '', m.contrast.toFixed(1), isFinite(k) ? k.toFixed(5) : '',
      ]);
    }
  }
  return rows;
}

export function summaryRows(images: ImageEntry[], f: Filters, mode: StatMode): Array<Array<string | number>> {
  const rows: Array<Array<string | number>> = [
    ['group', 'image', 'stat_unit', 'n', 'mean_nm', 'sd_nm', 'median_nm', 'q1_nm', 'q3_nm', 'min_nm', 'max_nm', 'nm_per_px', 'scale_source'],
  ];
  const push = (group: string, name: string, a: number[], k: number | '', src: string) => {
    const s = summarize(a);
    rows.push([group, name, mode === 'point' ? 'measurement' : 'fibre', s.n, fmt(s.mean, 3), fmt(s.sd, 3), fmt(s.median, 3), fmt(s.q1, 3), fmt(s.q3, 3), fmt(s.min, 3), fmt(s.max, 3), k === '' ? '' : fmt(k, 5), src]);
  };
  const groups = new Map<string, number[]>();
  for (const img of images) {
    const a = widthsOf(img, f, mode);
    push(img.group, img.name, a, nmPerPx(img.calib), img.calib.source);
    groups.set(img.group, [...(groups.get(img.group) ?? []), ...a]);
  }
  if (groups.size > 1 || images.length > 1) for (const [g, a] of groups) push(g, '(그룹 합계)', a, '', '');
  return rows;
}

export function download(name: string, data: BlobPart, type: string) {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
