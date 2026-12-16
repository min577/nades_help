// Detect a TEM scale bar: a dark horizontal bar inside a bright label box near the bottom of the image.

export interface ScaleBar {
  x0: number;
  x1: number;
  y: number;
  lengthPx: number;
}

export function detectScaleBar(img: { w: number; h: number; data: ArrayLike<number> }): ScaleBar | null {
  const { w, h, data } = img;
  const y0 = Math.floor(h * 0.8);
  const minLen = Math.max(30, Math.floor(w * 0.03));
  let best: ScaleBar | null = null;
  for (let y = y0 + 3; y < h - 3; y++) {
    let x = 0;
    while (x < w) {
      if (data[y * w + x] >= 80) { x++; continue; }
      const s = x;
      while (x < w && data[y * w + x] < 80) x++;
      const e = x - 1;
      const len = e - s + 1;
      if (len < minLen || len > w * 0.6) continue;
      // vertical extent of the bar over its middle 80%
      const a = s + Math.floor(len * 0.1), b = e - Math.floor(len * 0.1);
      const rowDark = (yy: number) => {
        if (yy < 0 || yy >= h) return false;
        let dark = 0;
        for (let xx = a; xx <= b; xx++) if (data[yy * w + xx] < 80) dark++;
        return dark > 0.9 * (b - a + 1);
      };
      const rowBright = (yy: number) => {
        if (yy < 0 || yy >= h) return false;
        let br = 0;
        for (let xx = a; xx <= b; xx++) if (data[yy * w + xx] > 200) br++;
        return br > 0.9 * (b - a + 1);
      };
      let top = y, bot = y;
      while (rowDark(top - 1) && y - top < 60) top--;
      while (rowDark(bot + 1) && bot - y < 60) bot++;
      if (bot - top + 1 < 2) continue;
      if (!rowBright(top - 3) || !rowBright(bot + 3)) continue;
      if (!best || len > best.lengthPx) best = { x0: s, x1: e + 1, y: (top + bot) / 2, lengthPx: len };
    }
  }
  return best;
}
