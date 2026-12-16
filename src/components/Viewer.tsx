import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Measurement } from '../core/measure';
import { Filters, ImageEntry, WidthMethod, endpointsOf, nmPerPx, passes, shapeOf, widthPxOf } from '../stats';

export type Tool = 'select' | 'click' | 'line' | 'erase' | 'calib';

interface Props {
  img: ImageEntry;
  filters: Filters;
  method: WidthMethod;
  tool: Tool;
  showPaths: boolean;
  showMeasurements: boolean;
  selectedId: number | null;
  onSelect: (id: number | null) => void;
  onClickMeasure: (x: number, y: number) => void;
  onLineMeasure: (x0: number, y0: number, x1: number, y1: number) => void;
  onEraseRect: (x0: number, y0: number, x1: number, y1: number) => void;
  onCalibLine: (lengthPx: number) => void;
}

interface View { s: number; tx: number; ty: number }

export const COLORS = {
  auto: '#22d3ee',
  click: '#facc15',
  line: '#f472b6',
  filtered: 'rgba(170,170,170,0.35)',
  path: 'rgba(74,222,128,0.55)',
  selected: '#ffffff',
};

function distToSeg(px: number, py: number, [x0, y0, x1, y1]: [number, number, number, number]) {
  const vx = x1 - x0, vy = y1 - y0;
  const L = vx * vx + vy * vy || 1e-9;
  const t = Math.max(0, Math.min(1, ((px - x0) * vx + (py - y0) * vy) / L));
  return Math.hypot(px - (x0 + t * vx), py - (y0 + t * vy));
}

export default function Viewer(p: Props) {
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: 800, h: 600 });
  const [view, setView] = useState<View>({ s: 0.15, tx: 0, ty: 0 });
  const [draft, setDraft] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const [cursor, setCursor] = useState<{ x: number; y: number } | null>(null);
  const drag = useRef<{ sx: number; sy: number; v: View; mode: 'pan' | 'draw'; moved: boolean; ix: number; iy: number } | null>(null);

  const fit = useCallback(() => {
    const s = Math.min(size.w / p.img.w, size.h / p.img.h) * 0.98;
    setView({ s, tx: (size.w - p.img.w * s) / 2, ty: (size.h - p.img.h * s) / 2 });
  }, [size, p.img.w, p.img.h]);

  useLayoutEffect(() => {
    const el = wrap.current!;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // fit when switching image or first layout
  useEffect(fit, [p.img.id, p.img.w > 0, size.w > 0]); // eslint-disable-line react-hooks/exhaustive-deps

  const toImg = (sx: number, sy: number) => ({ x: (sx - view.tx) / view.s, y: (sy - view.ty) / view.s });

  // ---- draw ----
  useEffect(() => {
    const c = canvas.current!;
    const dpr = window.devicePixelRatio || 1;
    c.width = Math.round(size.w * dpr);
    c.height = Math.round(size.h * dpr);
    const ctx = c.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#111';
    ctx.fillRect(0, 0, size.w, size.h);
    const { s, tx, ty } = view;
    if (p.img.bitmap) {
      ctx.imageSmoothingEnabled = s < 1;
      ctx.drawImage(p.img.bitmap, tx, ty, p.img.w * s, p.img.h * s);
    }
    const X = (x: number) => x * s + tx;
    const Y = (y: number) => y * s + ty;
    if (p.showPaths) {
      ctx.strokeStyle = COLORS.path;
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (const path of p.img.paths) {
        for (let i = 0; i < path.length; i += 2) {
          const [x, y] = path[i];
          if (i === 0) ctx.moveTo(X(x), Y(y));
          else ctx.lineTo(X(x), Y(y));
        }
      }
      ctx.stroke();
    }
    const shape = shapeOf(p.img);
    const ends = (m: Measurement) => endpointsOf(m, widthPxOf(m, p.method, shape));
    if (p.showMeasurements) {
      const k = nmPerPx(p.img.calib);
      const lw = Math.max(1.2, Math.min(3, s * 2));
      const groups: Record<string, Measurement[]> = { filtered: [], auto: [], click: [], line: [] };
      for (const m of p.img.measurements) {
        if (m.id === p.selectedId) continue;
        groups[isFinite(k) && !passes(m, k, p.filters, p.method, shape) ? 'filtered' : m.source].push(m);
      }
      for (const key of ['filtered', 'auto', 'click', 'line'] as const) {
        ctx.strokeStyle = COLORS[key];
        ctx.lineWidth = key === 'auto' || key === 'filtered' ? lw : lw + 0.8;
        ctx.beginPath();
        for (const m of groups[key]) {
          const [a, b, c, d] = ends(m);
          ctx.moveTo(X(a), Y(b));
          ctx.lineTo(X(c), Y(d));
        }
        ctx.stroke();
      }
      const sel = p.img.measurements.find((m) => m.id === p.selectedId);
      if (sel) {
        const [a, b, c, d] = ends(sel);
        ctx.strokeStyle = '#000';
        ctx.lineWidth = lw + 4;
        ctx.beginPath(); ctx.moveTo(X(a), Y(b)); ctx.lineTo(X(c), Y(d)); ctx.stroke();
        ctx.strokeStyle = COLORS.selected;
        ctx.lineWidth = lw + 1.5;
        ctx.beginPath(); ctx.moveTo(X(a), Y(b)); ctx.lineTo(X(c), Y(d)); ctx.stroke();
      }
    }
    if (draft) {
      ctx.setLineDash([6, 4]);
      ctx.lineWidth = 1.5;
      if (p.tool === 'erase') {
        ctx.strokeStyle = '#f87171';
        ctx.fillStyle = 'rgba(248,113,113,0.12)';
        const x = Math.min(X(draft.x0), X(draft.x1)), y = Math.min(Y(draft.y0), Y(draft.y1));
        const w = Math.abs(X(draft.x1) - X(draft.x0)), h = Math.abs(Y(draft.y1) - Y(draft.y0));
        ctx.fillRect(x, y, w, h);
        ctx.strokeRect(x, y, w, h);
      } else {
        ctx.strokeStyle = p.tool === 'calib' ? '#fb923c' : COLORS.line;
        ctx.beginPath(); ctx.moveTo(X(draft.x0), Y(draft.y0)); ctx.lineTo(X(draft.x1), Y(draft.y1)); ctx.stroke();
      }
      ctx.setLineDash([]);
    }
  }, [p.img, p.filters, p.method, p.showPaths, p.showMeasurements, p.selectedId, p.tool, view, size, draft]);

  // ---- interaction ----
  const onWheel = (e: React.WheelEvent) => {
    const r = canvas.current!.getBoundingClientRect();
    const sx = e.clientX - r.left, sy = e.clientY - r.top;
    const f = Math.pow(1.0015, -e.deltaY);
    setView((v) => {
      const s = Math.max(0.02, Math.min(16, v.s * f));
      const ix = (sx - v.tx) / v.s, iy = (sy - v.ty) / v.s;
      return { s, tx: sx - ix * s, ty: sy - iy * s };
    });
  };

  const onDown = (e: React.PointerEvent) => {
    const r = canvas.current!.getBoundingClientRect();
    const sx = e.clientX - r.left, sy = e.clientY - r.top;
    const { x, y } = toImg(sx, sy);
    const drawTool = p.tool === 'line' || p.tool === 'erase' || p.tool === 'calib';
    const mode = e.button === 0 && drawTool && !e.shiftKey ? 'draw' : 'pan';
    drag.current = { sx, sy, v: view, mode, moved: false, ix: x, iy: y };
    (e.target as Element).setPointerCapture(e.pointerId);
  };

  const onMove = (e: React.PointerEvent) => {
    const r = canvas.current!.getBoundingClientRect();
    const sx = e.clientX - r.left, sy = e.clientY - r.top;
    const pt = toImg(sx, sy);
    setCursor(pt);
    const d = drag.current;
    if (!d) return;
    if (Math.hypot(sx - d.sx, sy - d.sy) > 3) d.moved = true;
    if (d.mode === 'pan' && d.moved) setView({ ...d.v, tx: d.v.tx + sx - d.sx, ty: d.v.ty + sy - d.sy });
    if (d.mode === 'draw' && d.moved) setDraft({ x0: d.ix, y0: d.iy, x1: pt.x, y1: pt.y });
  };

  const onUp = (e: React.PointerEvent) => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    const r = canvas.current!.getBoundingClientRect();
    const { x, y } = toImg(e.clientX - r.left, e.clientY - r.top);
    if (d.mode === 'draw') {
      setDraft(null);
      if (!d.moved) return;
      if (p.tool === 'line') p.onLineMeasure(d.ix, d.iy, x, y);
      else if (p.tool === 'erase') p.onEraseRect(d.ix, d.iy, x, y);
      else if (p.tool === 'calib') p.onCalibLine(Math.hypot(x - d.ix, y - d.iy));
      return;
    }
    if (d.moved || e.button !== 0) return;
    if (p.tool === 'click') {
      p.onClickMeasure(x, y);
      return;
    }
    // select nearest
    let best: Measurement | null = null, bd = 10 / view.s;
    const shape = shapeOf(p.img);
    for (const m of p.img.measurements) {
      const dd = distToSeg(x, y, endpointsOf(m, widthPxOf(m, p.method, shape)));
      if (dd < bd) { bd = dd; best = m; }
    }
    p.onSelect(best ? best.id : null);
  };

  const k = nmPerPx(p.img.calib);
  return (
    <div className="viewer" ref={wrap}>
      <canvas
        ref={canvas}
        style={{ width: size.w, height: size.h, cursor: p.tool === 'select' ? 'grab' : 'crosshair' }}
        onWheel={onWheel}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerLeave={() => setCursor(null)}
        onContextMenu={(e) => e.preventDefault()}
      />
      <div className="viewer-hud">
        <button className="ghost small" onClick={fit}>화면 맞춤</button>
        <button className="ghost small" onClick={() => setView((v) => {
          const cx = size.w / 2, cy = size.h / 2, ix = (cx - v.tx) / v.s, iy = (cy - v.ty) / v.s;
          return { s: 1, tx: cx - ix, ty: cy - iy };
        })}>1:1</button>
        <span>{Math.round(view.s * 100)}%</span>
        {cursor && cursor.x >= 0 && cursor.y >= 0 && cursor.x < p.img.w && cursor.y < p.img.h && (
          <span>
            x {cursor.x.toFixed(0)}, y {cursor.y.toFixed(0)}
            {draft && (p.tool === 'line' || p.tool === 'calib') && (
              <> · 길이 {Math.hypot(draft.x1 - draft.x0, draft.y1 - draft.y0).toFixed(1)} px
                {isFinite(k) && p.tool === 'line' && <> = {(Math.hypot(draft.x1 - draft.x0, draft.y1 - draft.y0) * k).toFixed(2)} nm</>}
              </>
            )}
          </span>
        )}
      </div>
    </div>
  );
}
