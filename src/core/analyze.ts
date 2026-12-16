// Full automatic pipeline: ridge detection on a downsampled image -> skeleton -> FWHM profiles at full res.

import { Gray, boxGaussian, downsample, gaussian, percentile, ridgeResponse } from './filters';
import { removeSmall, thin, tracePaths } from './skeleton';
import { Measurement, measureProfile } from './measure';

export interface AnalyzeParams {
  /** detection threshold in units of the image noise level (lower = more sensitive) */
  threshold: number;
  /** minimum centre-line length in full-res px */
  minLengthPx: number;
  /** minimum dip depth in grey levels */
  minContrast: number;
  /** spacing between measurements along a fibre, in full-res px */
  spacingPx: number;
  /** exclude a region (e.g. scale-bar strip) — rows from this fraction of height downward */
  excludeBottomFrac: number;
  /** upper width limit in px (larger detections are discarded) */
  maxWidthPx: number;
}

export const defaultParams: AnalyzeParams = {
  threshold: 1.3,
  minLengthPx: 50,
  minContrast: 8,
  spacingPx: 20,
  excludeBottomFrac: 0.05,
  maxWidthPx: 70,
};

export const DS = 4;

export interface AnalyzeResult {
  measurements: Measurement[];
  /** detected centre-lines (full-res px), for display */
  paths: Array<Array<[number, number]>>;
  noise: number;
}

export function analyze(img: Gray, sm: Gray, params: AnalyzeParams, progress?: (stage: string, f: number) => void): AnalyzeResult {
  progress?.('축소 영상 생성', 0.05);
  const small0 = downsample(gaussian(img, 0.8), DS);
  progress?.('배경 보정', 0.15);
  const bg = boxGaussian(small0, 25);
  const flat: Gray = { w: small0.w, h: small0.h, data: new Float32Array(small0.data.length) };
  for (let i = 0; i < flat.data.length; i++) flat.data[i] = small0.data[i] - bg.data[i];
  progress?.('섬유(릿지) 검출', 0.3);
  const resp = ridgeResponse(flat, [1.0, 1.5, 2.2, 3.2]);
  const { w, h } = flat;
  const cut = Math.floor(h * (1 - params.excludeBottomFrac));
  resp.fill(0, cut * w);
  // noise level: robust std of the high-pass residual of the flattened image
  const g1 = gaussian(flat, 1).data;
  const hp = new Float32Array(flat.data.length);
  for (let i = 0; i < hp.length; i++) hp[i] = Math.abs(flat.data[i] - g1[i]);
  const noise = percentile(hp, 50, 3) * 1.4826;
  const thr = params.threshold * noise;
  let mask: Uint8Array = new Uint8Array(w * h);
  for (let i = 0; i < resp.length; i++) if (resp[i] > thr) mask[i] = 1;
  mask = removeSmall(mask, w, h, 30);
  progress?.('중심선 추출', 0.5);
  const skel = thin(mask, w, h);
  const paths = tracePaths(skel, w, h, 2);

  progress?.('폭 측정', 0.65);
  const step = Math.max(1, Math.round(params.spacingPx / DS));
  const measurements: Measurement[] = [];
  const fullPaths: Array<Array<[number, number]>> = [];
  let id = 1;
  const off = DS / 2 - 0.5;
  paths.forEach((path, si) => {
    if (path.length * DS < params.minLengthPx) return;
    fullPaths.push(path.map(([x, y]) => [x * DS + off, y * DS + off]));
    for (let i = 3; i < path.length - 3; i += step) {
      const dx = path[i + 3][0] - path[i - 3][0];
      const dy = path[i + 3][1] - path[i - 3][1];
      const nrm = Math.hypot(dx, dy);
      if (nrm < 3) continue;
      const tx = dx / nrm, ty = dy / nrm;
      const r = measureProfile(sm, path[i][0] * DS + off, path[i][1] * DS + off, -ty, tx, {
        minContrast: params.minContrast,
      });
      if (r && r.widthPx > 2 && r.widthPx < params.maxWidthPx) {
        measurements.push({ id: id++, source: 'auto', segment: si, ...r });
      }
    }
  });
  progress?.('완료', 1);
  return { measurements, paths: fullPaths, noise };
}
