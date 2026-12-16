// Basic image filters on single-channel Float32 images (row-major).

export interface Gray {
  w: number;
  h: number;
  data: Float32Array;
}

function gaussKernel(sigma: number): Float32Array {
  const r = Math.max(1, Math.ceil(sigma * 3));
  const k = new Float32Array(2 * r + 1);
  let s = 0;
  for (let i = -r; i <= r; i++) {
    const v = Math.exp(-(i * i) / (2 * sigma * sigma));
    k[i + r] = v;
    s += v;
  }
  for (let i = 0; i < k.length; i++) k[i] /= s;
  return k;
}

/** Separable Gaussian blur with edge clamping. */
export function gaussian(img: Gray, sigma: number): Gray {
  if (sigma > 6) return boxGaussian(img, sigma);
  const { w, h, data } = img;
  const k = gaussKernel(sigma);
  const r = (k.length - 1) >> 1;
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let i = -r; i <= r; i++) {
        let xx = x + i;
        if (xx < 0) xx = 0;
        else if (xx >= w) xx = w - 1;
        s += data[row + xx] * k[i + r];
      }
      tmp[row + x] = s;
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let i = -r; i <= r; i++) {
        let yy = y + i;
        if (yy < 0) yy = 0;
        else if (yy >= h) yy = h - 1;
        s += tmp[yy * w + x] * k[i + r];
      }
      out[y * w + x] = s;
    }
  }
  return { w, h, data: out };
}

/** Running box blur along rows (radius r), clamped edges. */
function boxRows(src: Float32Array, dst: Float32Array, w: number, h: number, r: number) {
  const norm = 1 / (2 * r + 1);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let acc = 0;
    for (let i = -r; i <= r; i++) acc += src[row + Math.min(w - 1, Math.max(0, i))];
    for (let x = 0; x < w; x++) {
      dst[row + x] = acc * norm;
      const add = Math.min(w - 1, x + r + 1);
      const sub = Math.max(0, x - r);
      acc += src[row + add] - src[row + sub];
    }
  }
}

function transpose(src: Float32Array, w: number, h: number): Float32Array {
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out[x * h + y] = src[y * w + x];
  return out;
}

/** Approximate large-sigma Gaussian with three box blurs. */
export function boxGaussian(img: Gray, sigma: number): Gray {
  const { w, h } = img;
  const n = 3;
  const wIdeal = Math.sqrt((12 * sigma * sigma) / n + 1);
  let wl = Math.floor(wIdeal);
  if (wl % 2 === 0) wl--;
  const wu = wl + 2;
  const m = Math.round((12 * sigma * sigma - n * wl * wl - 4 * n * wl - 3 * n) / (-4 * wl - 4));
  const radii = [0, 1, 2].map((i) => ((i < m ? wl : wu) - 1) / 2);
  let a: Float32Array = Float32Array.from(img.data);
  let b: Float32Array = new Float32Array(w * h);
  for (const r of radii) {
    boxRows(a, b, w, h, r);
    [a, b] = [b, a];
  }
  let t: Float32Array = transpose(a, w, h);
  let t2: Float32Array = new Float32Array(w * h);
  for (const r of radii) {
    boxRows(t, t2, h, w, r);
    [t, t2] = [t2, t];
  }
  return { w, h, data: transpose(t, h, w) };
}

/** Area-average downsample by an integer factor. */
export function downsample(img: Gray, f: number): Gray {
  const w = Math.floor(img.w / f);
  const h = Math.floor(img.h / f);
  const out = new Float32Array(w * h);
  const inv = 1 / (f * f);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let j = 0; j < f; j++) {
        const row = (y * f + j) * img.w + x * f;
        for (let i = 0; i < f; i++) s += img.data[row + i];
      }
      out[y * w + x] = s * inv;
    }
  }
  return { w, h, data: out };
}

/**
 * Multi-scale ridge response for DARK lines on a bright background.
 * At each scale: Hessian of the Gaussian-smoothed image (central differences),
 * response = (l1 - 0.5|l2|) * s^2 where l1 >= l2 are eigenvalues; kept when l1 > 0.
 */
export function ridgeResponse(img: Gray, sigmas: number[]): Float32Array {
  const { w, h } = img;
  const resp = new Float32Array(w * h);
  for (const s of sigmas) {
    const g = gaussian(img, s).data;
    const s2 = s * s;
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const i = y * w + x;
        const c = g[i];
        const hxx = g[i + 1] - 2 * c + g[i - 1];
        const hyy = g[i + w] - 2 * c + g[i - w];
        const hxy = (g[i + w + 1] - g[i + w - 1] - g[i - w + 1] + g[i - w - 1]) / 4;
        const m = (hxx + hyy) / 2;
        const d = Math.sqrt(((hxx - hyy) / 2) ** 2 + hxy * hxy);
        const l1 = m + d;
        const l2 = m - d;
        if (l1 > 0) {
          const r = (l1 - 0.5 * Math.abs(l2)) * s2;
          if (r > resp[i]) resp[i] = r;
        }
      }
    }
  }
  return resp;
}

export function percentile(arr: Float32Array, p: number, stride = 1): number {
  const n = Math.floor(arr.length / stride);
  const tmp = new Float32Array(n);
  for (let i = 0; i < n; i++) tmp[i] = arr[i * stride];
  tmp.sort();
  return tmp[Math.min(n - 1, Math.max(0, Math.round((p / 100) * (n - 1))))];
}

/** Bilinear sample (caller guarantees 0 <= x < w-1, 0 <= y < h-1). */
export interface Raster {
  w: number;
  h: number;
  data: ArrayLike<number>;
}

export function bilinear(img: Raster, x: number, y: number): number {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const i = y0 * img.w + x0;
  const d = img.data;
  return (
    d[i] * (1 - fx) * (1 - fy) + d[i + 1] * fx * (1 - fy) + d[i + img.w] * (1 - fx) * fy + d[i + img.w + 1] * fx * fy
  );
}
