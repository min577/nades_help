// Usage: tsx scripts/bench.ts <raw uint8 file> <width> <height> [out.json]
import { readFileSync, writeFileSync } from 'node:fs';
import { analyze, defaultParams } from '../src/core/analyze';
import { gaussian } from '../src/core/filters';
import { detectScaleBar } from '../src/core/scalebar';

const [file, ws, hs, out] = process.argv.slice(2);
const w = +ws, h = +hs;
const buf = readFileSync(file);
const img = { w, h, data: Float32Array.from(buf) };
let t = performance.now();
const bar = detectScaleBar(img);
console.log('scalebar', bar, (performance.now() - t).toFixed(0), 'ms');
const nmPerPx = bar ? 500 / bar.lengthPx : 1;
t = performance.now();
const sm = gaussian(img, 1.5);
const res = analyze(img, sm, defaultParams);
console.log('analyze', (performance.now() - t).toFixed(0), 'ms');
const m = res.model;
console.log(`model: shape ${m.shape} (ribbon/cylinder residual ${m.ratio.toFixed(3)}, n ${m.n}) sigma cyl ${m.sigma.cylinder.toFixed(2)} rib ${m.sigma.ribbon.toFixed(2)} px`);
for (const k of ['widthPx', 'cylPx', 'ribPx'] as const) {
  const wn = res.measurements.map((q) => q[k]).filter((v): v is number => v !== undefined).map((v) => v * nmPerPx).sort((a, b) => a - b);
  const mean = wn.reduce((a, b) => a + b, 0) / wn.length;
  const sd = Math.sqrt(wn.reduce((a, b) => a + (b - mean) ** 2, 0) / (wn.length - 1));
  const q = (p: number) => wn[Math.round(p * (wn.length - 1))].toFixed(1);
  console.log(`${k.padEnd(7)} n ${wn.length} mean ${mean.toFixed(2)} sd ${sd.toFixed(2)} nm | p5 ${q(0.05)} p25 ${q(0.25)} p50 ${q(0.5)} p75 ${q(0.75)} p95 ${q(0.95)}`);
}
if (out) writeFileSync(out, JSON.stringify(res.measurements));
