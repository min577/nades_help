// Binary morphology helpers: connected components, Zhang-Suen thinning, path tracing.

const DX = [0, 1, 1, 1, 0, -1, -1, -1];
const DY = [-1, -1, 0, 1, 1, 1, 0, -1];

/** 8-connected component labelling. Returns labels (0 = background) and component sizes (index = label). */
export function label(mask: Uint8Array, w: number, h: number): { labels: Int32Array; sizes: number[] } {
  const labels = new Int32Array(w * h);
  const sizes = [0];
  const stack: number[] = [];
  let cur = 0;
  for (let i = 0; i < w * h; i++) {
    if (!mask[i] || labels[i]) continue;
    cur++;
    let size = 0;
    labels[i] = cur;
    stack.push(i);
    while (stack.length) {
      const p = stack.pop()!;
      size++;
      const px = p % w;
      const py = (p - px) / w;
      for (let k = 0; k < 8; k++) {
        const nx = px + DX[k];
        const ny = py + DY[k];
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const q = ny * w + nx;
        if (mask[q] && !labels[q]) {
          labels[q] = cur;
          stack.push(q);
        }
      }
    }
    sizes.push(size);
  }
  return { labels, sizes };
}

export function removeSmall(mask: Uint8Array, w: number, h: number, minSize: number): Uint8Array {
  const { labels, sizes } = label(mask, w, h);
  const out = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) if (labels[i] && sizes[labels[i]] >= minSize) out[i] = 1;
  return out;
}

/** Zhang-Suen thinning (in place copy). */
export function thin(mask: Uint8Array, w: number, h: number): Uint8Array {
  const img = Uint8Array.from(mask);
  for (let x = 0; x < w; x++) img[x] = img[(h - 1) * w + x] = 0;
  for (let y = 0; y < h; y++) img[y * w] = img[y * w + w - 1] = 0;
  const del: number[] = [];
  let changed = true;
  // candidate list to avoid full scans every iteration
  let cand: number[] = [];
  for (let i = 0; i < w * h; i++) if (img[i]) cand.push(i);
  while (changed) {
    changed = false;
    for (let pass = 0; pass < 2; pass++) {
      del.length = 0;
      for (const i of cand) {
        if (!img[i]) continue;
        const p2 = img[i - w], p3 = img[i - w + 1], p4 = img[i + 1], p5 = img[i + w + 1];
        const p6 = img[i + w], p7 = img[i + w - 1], p8 = img[i - 1], p9 = img[i - w - 1];
        const b = p2 + p3 + p4 + p5 + p6 + p7 + p8 + p9;
        if (b < 2 || b > 6) continue;
        const a =
          (+(!p2 && p3)) + (+(!p3 && p4)) + (+(!p4 && p5)) + (+(!p5 && p6)) +
          (+(!p6 && p7)) + (+(!p7 && p8)) + (+(!p8 && p9)) + (+(!p9 && p2));
        if (a !== 1) continue;
        if (pass === 0) {
          if (p2 * p4 * p6 !== 0 || p4 * p6 * p8 !== 0) continue;
        } else {
          if (p2 * p4 * p8 !== 0 || p2 * p6 * p8 !== 0) continue;
        }
        del.push(i);
      }
      for (const i of del) img[i] = 0;
      if (del.length) changed = true;
    }
    cand = cand.filter((i) => img[i]);
  }
  return img;
}

function neighbours(img: Uint8Array, w: number, i: number): number[] {
  const x = i % w;
  const y = (i - x) / w;
  const out: number[] = [];
  for (let k = 0; k < 8; k++) {
    const q = (y + DY[k]) * w + (x + DX[k]);
    if (img[q]) out.push(q);
  }
  return out;
}

/**
 * Split a 1-px skeleton into simple paths: remove junction pixels (crossing number >= 3)
 * and a small neighbourhood around them, then trace each remaining piece into an ordered point list.
 */
export function tracePaths(skel: Uint8Array, w: number, h: number, junctionRadius = 2): Array<Array<[number, number]>> {
  const seg = Uint8Array.from(skel);
  const junctions: number[] = [];
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      if (!skel[i]) continue;
      let trans = 0;
      for (let k = 0; k < 8; k++) {
        const a = skel[(y + DY[k]) * w + x + DX[k]];
        const b = skel[(y + DY[(k + 1) % 8]) * w + x + DX[(k + 1) % 8]];
        if (!a && b) trans++;
      }
      if (trans >= 3) junctions.push(i);
    }
  }
  for (const j of junctions) {
    const jx = j % w;
    const jy = (j - jx) / w;
    for (let dy = -junctionRadius; dy <= junctionRadius; dy++)
      for (let dx = -junctionRadius; dx <= junctionRadius; dx++) {
        const x = jx + dx, y = jy + dy;
        if (x >= 0 && y >= 0 && x < w && y < h) seg[y * w + x] = 0;
      }
  }
  // border pixels never part of paths (neighbour lookups stay in range)
  for (let x = 0; x < w; x++) seg[x] = seg[(h - 1) * w + x] = 0;
  for (let y = 0; y < h; y++) seg[y * w] = seg[y * w + w - 1] = 0;

  const visited = new Uint8Array(w * h);
  const paths: Array<Array<[number, number]>> = [];
  const walk = (start: number) => {
    const path: Array<[number, number]> = [];
    let cur = start;
    for (;;) {
      visited[cur] = 1;
      const x = cur % w;
      path.push([x, (cur - x) / w]);
      const next = neighbours(seg, w, cur).filter((q) => !visited[q]);
      if (!next.length) break;
      // prefer 4-connected step to avoid skipping staircase pixels
      const orth = next.find((q) => Math.abs(q - cur) === 1 || Math.abs(q - cur) === w);
      cur = orth ?? next[0];
    }
    return path;
  };
  // endpoints first
  for (let i = 0; i < w * h; i++) {
    if (!seg[i] || visited[i]) continue;
    if (neighbours(seg, w, i).length <= 1) paths.push(walk(i));
  }
  // remaining are loops
  for (let i = 0; i < w * h; i++) if (seg[i] && !visited[i]) paths.push(walk(i));
  return paths;
}
