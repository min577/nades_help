/// <reference lib="webworker" />
import * as UTIF from 'utif';
import { analyze, fitBoth } from './core/analyze';
import { DEFAULT_SIGMA, ModelEstimate, ProfileTables } from './core/fit';
import { Gray, gaussian } from './core/filters';
import { measureAtPoint } from './core/measure';
import { detectScaleBar } from './core/scalebar';
import type { Req, Res } from './protocol';

declare const self: DedicatedWorkerGlobalScope;

// Grey images are kept as 8-bit to limit memory; the smoothed float image is cached for the active one only.
const grays = new Map<string, { w: number; h: number; data: Uint8Array }>();
let smCache: { id: string; sm: Gray } | null = null;
// per-image blur/shape estimate from the last analysis, used for click measurements
const models = new Map<string, { model: ModelEstimate; cyl: ProfileTables; rib: ProfileTables }>();
function tablesFor(id: string) {
  const m = models.get(id);
  if (m) return m;
  const d = { cyl: new ProfileTables(DEFAULT_SIGMA, 'cylinder'), rib: new ProfileTables(DEFAULT_SIGMA, 'ribbon') };
  return d;
}

const post = (m: Res, transfer: Transferable[] = []) => self.postMessage(m, transfer);

function rgbaToGray(rgba: Uint8Array | Uint8ClampedArray, n: number): Uint8Array {
  const g = new Uint8Array(n);
  for (let i = 0, j = 0; i < n; i++, j += 4) g[i] = Math.round(0.299 * rgba[j] + 0.587 * rgba[j + 1] + 0.114 * rgba[j + 2]);
  return g;
}

async function decode(file: File): Promise<{ w: number; h: number; data: Uint8Array }> {
  const name = file.name.toLowerCase();
  if (name.endsWith('.tif') || name.endsWith('.tiff')) {
    const buf = await file.arrayBuffer();
    const ifds = UTIF.decode(buf);
    const ifd = ifds[0];
    UTIF.decodeImage(buf, ifd);
    const rgba = UTIF.toRGBA8(ifd);
    return { w: ifd.width, h: ifd.height, data: rgbaToGray(rgba, ifd.width * ifd.height) };
  }
  const bmp = await createImageBitmap(file);
  const c = new OffscreenCanvas(bmp.width, bmp.height);
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(bmp, 0, 0);
  bmp.close();
  const id = ctx.getImageData(0, 0, c.width, c.height);
  return { w: c.width, h: c.height, data: rgbaToGray(id.data, c.width * c.height) };
}

function toFloat(g: { w: number; h: number; data: Uint8Array }): Gray {
  return { w: g.w, h: g.h, data: Float32Array.from(g.data) };
}

function getSmooth(id: string): Gray {
  if (smCache?.id === id) return smCache.sm;
  const g = grays.get(id);
  if (!g) throw new Error('이미지가 로드되지 않았습니다');
  smCache = null;
  const sm = gaussian(toFloat(g), 1.5);
  smCache = { id, sm };
  return sm;
}

function displayBitmap(g: { w: number; h: number; data: Uint8Array }): ImageBitmap {
  const c = new OffscreenCanvas(g.w, g.h);
  const ctx = c.getContext('2d')!;
  const im = ctx.createImageData(g.w, g.h);
  for (let i = 0, j = 0; i < g.data.length; i++, j += 4) {
    const v = g.data[i];
    im.data[j] = im.data[j + 1] = im.data[j + 2] = v;
    im.data[j + 3] = 255;
  }
  ctx.putImageData(im, 0, 0);
  return c.transferToImageBitmap();
}

self.onmessage = async (ev: MessageEvent<Req>) => {
  const m = ev.data;
  try {
    if (m.type === 'load') {
      const g = await decode(m.file);
      grays.set(m.id, g);
      const scaleBar = detectScaleBar(g);
      const bitmap = displayBitmap(g);
      post({ type: 'loaded', id: m.id, w: g.w, h: g.h, bitmap, scaleBar }, [bitmap]);
    } else if (m.type === 'analyze') {
      const t0 = performance.now();
      const g = grays.get(m.id);
      if (!g) throw new Error('이미지가 로드되지 않았습니다');
      post({ type: 'progress', id: m.id, stage: '전처리', f: 0.02 });
      const sm = getSmooth(m.id);
      const res = analyze(toFloat(g), sm, m.params, (stage, f) => post({ type: 'progress', id: m.id, stage, f }));
      models.set(m.id, {
        model: res.model,
        cyl: new ProfileTables(res.model.sigma.cylinder, 'cylinder'),
        rib: new ProfileTables(res.model.sigma.ribbon, 'ribbon'),
      });
      post({ type: 'analyzed', id: m.id, measurements: res.measurements, paths: res.paths, model: res.model, ms: performance.now() - t0 });
    } else if (m.type === 'click') {
      const sm = getSmooth(m.id);
      const r = measureAtPoint(sm, m.x, m.y);
      const g = grays.get(m.id)!;
      const t = tablesFor(m.id);
      post({ type: 'clicked', id: m.id, result: r ? { ...r, ...fitBoth(g, t.cyl, t.rib, r) } : null });
    } else if (m.type === 'unload') {
      grays.delete(m.id);
      models.delete(m.id);
      if (smCache?.id === m.id) smCache = null;
    }
  } catch (e) {
    post({ type: 'error', id: m.id, message: e instanceof Error ? e.message : String(e) });
  }
};
