import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { unzip } from 'fflate';
import { AnalysisClient } from './client';
import { AnalyzeParams, defaultParams } from './core/analyze';
import type { Measurement } from './core/measure';
import Viewer, { COLORS, Tool } from './components/Viewer';
import Histogram from './components/Histogram';
import {
  Calibration, Filters, ImageEntry, METHOD_LABEL, StatMode, WidthMethod, download, endpointsOf, fmt, measurementRows,
  nmPerPx, passes, shapeOf, summarize, summaryRows, toCsv, widthPxOf, widthsOf,
} from './stats';

const IMG_RE = /\.(jpe?g|png|tiff?|bmp|webp)$/i;

let uid = 0;
const newId = () => `img${++uid}`;

function groupOf(path: string): string {
  const parts = path.split('/').filter(Boolean);
  return parts.length > 1 ? parts[parts.length - 2] : '기본';
}

async function expandFiles(list: File[]): Promise<Array<{ file: File; group: string }>> {
  const out: Array<{ file: File; group: string }> = [];
  for (const f of list) {
    if (/\.zip$/i.test(f.name)) {
      const buf = new Uint8Array(await f.arrayBuffer());
      const entries = await new Promise<Record<string, Uint8Array>>((res, rej) =>
        unzip(buf, { filter: (e) => IMG_RE.test(e.name) && !e.name.startsWith('__MACOSX') }, (err, d) => (err ? rej(err) : res(d))),
      );
      for (const [path, data] of Object.entries(entries).sort(([a], [b]) => a.localeCompare(b))) {
        const name = path.split('/').pop()!;
        out.push({ file: new File([data as BlobPart], name), group: groupOf(path) });
      }
    } else if (IMG_RE.test(f.name)) {
      const rel = (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
      out.push({ file: f, group: groupOf(rel) });
    }
  }
  return out;
}

const TOOLS: Array<{ key: Tool; label: string; hint: string; kbd: string }> = [
  { key: 'select', label: '선택/이동', hint: '드래그: 이동 · 클릭: 측정선 선택 · Delete: 삭제', kbd: 'V' },
  { key: 'click', label: '클릭 측정', hint: '섬유 위를 클릭하면 방향을 찾아 FWHM 폭을 자동 측정', kbd: 'C' },
  { key: 'line', label: '직선 측정', hint: 'ImageJ처럼 섬유를 가로질러 드래그 (Shift+드래그: 이동)', kbd: 'L' },
  { key: 'erase', label: '영역 삭제', hint: '드래그한 사각형 안의 측정을 삭제 (Shift+드래그: 이동)', kbd: 'E' },
  { key: 'calib', label: '스케일 지정', hint: '스케일바 양 끝을 드래그해 길이(px)를 지정', kbd: 'S' },
];

export default function App() {
  const client = useMemo(() => new AnalysisClient(), []);
  const [images, setImages] = useState<ImageEntry[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [tool, setTool] = useState<Tool>('select');
  const [params, setParams] = useState<AnalyzeParams>(defaultParams);
  const [filters, setFilters] = useState<Filters>({ minNm: 0, maxNm: 100, minContrast: 0 });
  const [method, setMethod] = useState<WidthMethod>('model');
  const statOpts = useMemo(() => ({ filters, method }), [filters, method]);
  const [defaultBarNm, setDefaultBarNm] = useState(500);
  const [statMode, setStatMode] = useState<StatMode>('point');
  const [statScope, setStatScope] = useState<'image' | 'group' | 'all'>('image');
  const [binWidth, setBinWidth] = useState(0);
  const [showPaths, setShowPaths] = useState(false);
  const [showMeas, setShowMeas] = useState(true);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  const [batchRunning, setBatchRunning] = useState(false);
  const undo = useRef(new Map<string, Measurement[][]>());
  const imagesRef = useRef(images);
  imagesRef.current = images;

  const active = images.find((i) => i.id === activeId) ?? null;

  const patch = useCallback((id: string, fn: (img: ImageEntry) => Partial<ImageEntry>) => {
    setImages((arr) => arr.map((i) => (i.id === id ? { ...i, ...fn(i) } : i)));
  }, []);

  const flash = (msg: string) => {
    setToast(msg);
    window.clearTimeout((flash as any).t);
    (flash as any).t = window.setTimeout(() => setToast(null), 2600);
  };

  const setMeasurements = (id: string, fn: (ms: Measurement[]) => Measurement[]) => {
    setImages((arr) =>
      arr.map((i) => {
        if (i.id !== id) return i;
        const stack = undo.current.get(id) ?? [];
        stack.push(i.measurements);
        if (stack.length > 50) stack.shift();
        undo.current.set(id, stack);
        return { ...i, measurements: fn(i.measurements) };
      }),
    );
  };

  // ---------- loading ----------
  const addFiles = async (list: File[]) => {
    let expanded: Array<{ file: File; group: string }>;
    try {
      expanded = await expandFiles(list);
    } catch (e) {
      flash('파일을 읽지 못했습니다: ' + (e as Error).message);
      return;
    }
    if (!expanded.length) {
      flash('이미지 파일(jpg, png, tif) 또는 zip을 올려주세요');
      return;
    }
    const entries: ImageEntry[] = expanded.map(({ file, group }) => ({
      id: newId(), name: file.name, group, file, w: 0, h: 0, bitmap: null, status: 'loading', progress: null,
      calib: { barPx: 0, barNm: defaultBarNm, source: 'none' }, measurements: [], paths: [],
    }));
    setImages((arr) => [...arr, ...entries]);
    setActiveId((cur) => cur ?? entries[0].id);
    for (const e of entries) {
      try {
        const r = await client.load(e.id, e.file);
        patch(e.id, () => ({
          w: r.w, h: r.h, bitmap: r.bitmap, status: 'ready',
          calib: r.scaleBar
            ? { barPx: r.scaleBar.lengthPx, barNm: defaultBarNm, source: 'auto' }
            : { barPx: 0, barNm: defaultBarNm, source: 'none' },
        }));
      } catch (err) {
        patch(e.id, () => ({ status: 'error', error: (err as Error).message }));
      }
    }
  };

  const removeImage = (id: string) => {
    const img = imagesRef.current.find((i) => i.id === id);
    img?.bitmap?.close();
    client.unload(id);
    undo.current.delete(id);
    setImages((arr) => arr.filter((i) => i.id !== id));
    if (activeId === id) setActiveId(imagesRef.current.find((i) => i.id !== id)?.id ?? null);
  };

  // ---------- analysis ----------
  const runAnalysis = async (id: string) => {
    patch(id, () => ({ status: 'analyzing', progress: { stage: '대기', f: 0 } }));
    try {
      const r = await client.analyze(id, params, (stage, f) => patch(id, () => ({ progress: { stage, f } })));
      setImages((arr) =>
        arr.map((i) => {
          if (i.id !== id) return i;
          const manual = i.measurements.filter((m) => m.source !== 'auto');
          const base = manual.reduce((a, m) => Math.max(a, m.id), 0);
          const auto = r.measurements.map((m, k) => ({ ...m, id: base + k + 1 }));
          undo.current.set(id, [...(undo.current.get(id) ?? []), i.measurements]);
          return { ...i, status: 'done', progress: null, measurements: [...manual, ...auto], paths: r.paths, analysisMs: r.ms, model: r.model };
        }),
      );
    } catch (e) {
      patch(id, () => ({ status: 'error', progress: null, error: (e as Error).message }));
    }
  };

  const runAll = async () => {
    setBatchRunning(true);
    for (const img of imagesRef.current) {
      if (img.status === 'loading' || img.status === 'error') continue;
      await runAnalysis(img.id);
    }
    setBatchRunning(false);
  };

  // ---------- manual tools ----------
  const nextId = (img: ImageEntry) => img.measurements.reduce((a, m) => Math.max(a, m.id), 0) + 1;

  const onClickMeasure = async (x: number, y: number) => {
    if (!active) return;
    const id = active.id;
    const r = await client.click(id, x, y).catch(() => null);
    if (!r) { flash('이 위치에서 섬유 경계를 찾지 못했습니다. 섬유 중앙을 클릭하거나 직선 측정을 쓰세요'); return; }
    const cur = imagesRef.current.find((i) => i.id === id)!;
    const { tL, tR, ...rest } = r;
    void tL; void tR;
    const m: Measurement = { id: nextId(cur), source: 'click', segment: -1, ...rest };
    setMeasurements(id, (ms) => [...ms, m]);
    setSelectedId(m.id);
  };

  const onLineMeasure = (x0: number, y0: number, x1: number, y1: number) => {
    if (!active) return;
    const len = Math.hypot(x1 - x0, y1 - y0);
    if (len < 1) return;
    const m: Measurement = {
      id: nextId(active), source: 'line', segment: -1, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2,
      x0, y0, x1, y1, widthPx: len, contrast: 0, nx: (x1 - x0) / len, ny: (y1 - y0) / len,
    };
    setMeasurements(active.id, (ms) => [...ms, m]);
    setSelectedId(m.id);
  };

  const onEraseRect = (x0: number, y0: number, x1: number, y1: number) => {
    if (!active) return;
    const [ax, bx] = [Math.min(x0, x1), Math.max(x0, x1)];
    const [ay, by] = [Math.min(y0, y1), Math.max(y0, y1)];
    const inside = (m: Measurement) => m.cx >= ax && m.cx <= bx && m.cy >= ay && m.cy <= by;
    const n = active.measurements.filter(inside).length;
    if (!n) return;
    setMeasurements(active.id, (ms) => ms.filter((m) => !inside(m)));
    flash(`${n}개 측정을 삭제했습니다 (Ctrl+Z로 되돌리기)`);
  };

  const onCalibLine = (lengthPx: number) => {
    if (!active) return;
    patch(active.id, (i) => ({ calib: { ...i.calib, barPx: +lengthPx.toFixed(2), source: 'manual' } }));
    flash(`스케일바 길이를 ${lengthPx.toFixed(1)} px로 지정했습니다. nm 값을 확인하세요`);
    setTool('select');
  };

  const deleteSelected = () => {
    if (!active || selectedId === null) return;
    setMeasurements(active.id, (ms) => ms.filter((m) => m.id !== selectedId));
    setSelectedId(null);
  };

  const doUndo = () => {
    if (!active) return;
    const stack = undo.current.get(active.id);
    const prev = stack?.pop();
    if (prev) patch(active.id, () => ({ measurements: prev }));
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input, select, textarea')) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); doUndo(); return; }
      if (e.key === 'Delete' || e.key === 'Backspace') { deleteSelected(); return; }
      const t = TOOLS.find((t) => t.kbd.toLowerCase() === e.key.toLowerCase());
      if (t && !e.ctrlKey && !e.metaKey) setTool(t.key);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // ---------- calibration ----------
  const setCalib = (id: string, c: Partial<Calibration>) => patch(id, (i) => ({ calib: { ...i.calib, ...c } }));
  const applyCalibToAll = () => {
    if (!active) return;
    setImages((arr) => arr.map((i) => ({ ...i, calib: { ...active.calib } })));
    flash('현재 스케일을 모든 이미지에 적용했습니다');
  };

  // ---------- statistics ----------
  const scopeImages = useMemo(() => {
    if (!active || statScope === 'all') return images;
    if (statScope === 'group') return images.filter((i) => i.group === active.group);
    return [active];
  }, [images, active, statScope]);
  const values = useMemo(() => scopeImages.flatMap((i) => widthsOf(i, statOpts, statMode)), [scopeImages, statOpts, statMode]);
  const summary = useMemo(() => summarize(values), [values]);
  const groups = useMemo(() => {
    const g = new Map<string, ImageEntry[]>();
    for (const i of images) g.set(i.group, [...(g.get(i.group) ?? []), i]);
    return g;
  }, [images]);

  const selected = active?.measurements.find((m) => m.id === selectedId) ?? null;
  const k = active ? nmPerPx(active.calib) : NaN;
  const counts = useMemo(() => {
    if (!active) return null;
    const c = { auto: 0, click: 0, line: 0, filtered: 0, fitFail: 0 };
    const shape = shapeOf(active);
    for (const m of active.measurements) {
      if (widthPxOf(m, method, shape) === undefined) c.fitFail++;
      else if (isFinite(k) && !passes(m, k, filters, method, shape)) c.filtered++;
      else c[m.source]++;
    }
    return c;
  }, [active, k, filters, method]);

  // ---------- export ----------
  const stamp = () => new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
  const exportMeasurements = (all: boolean) =>
    download(`fiber_widths_${all ? 'all' : active?.name.replace(/\.[^.]+$/, '')}_${stamp()}.csv`,
      toCsv(measurementRows(all ? images : active ? [active] : [], statOpts)), 'text/csv;charset=utf-8');
  const exportSummary = () =>
    download(`fiber_summary_${stamp()}.csv`, toCsv(summaryRows(images, statOpts, statMode)), 'text/csv;charset=utf-8');
  const exportOverlay = async () => {
    if (!active?.bitmap) return;
    flash('오버레이 이미지를 만드는 중…');
    const c = new OffscreenCanvas(active.w, active.h);
    const ctx = c.getContext('2d')!;
    ctx.drawImage(active.bitmap, 0, 0);
    ctx.lineWidth = Math.max(2, active.w / 1600);
    const shape = shapeOf(active);
    for (const m of active.measurements) {
      if (isFinite(k) && !passes(m, k, filters, method, shape)) continue;
      const [a, b, c2, d] = endpointsOf(m, widthPxOf(m, method, shape));
      ctx.strokeStyle = COLORS[m.source];
      ctx.beginPath(); ctx.moveTo(a, b); ctx.lineTo(c2, d); ctx.stroke();
    }
    const blob = await c.convertToBlob({ type: 'image/png' });
    download(`overlay_${active.name.replace(/\.[^.]+$/, '')}.png`, blob, 'image/png');
  };

  // ---------- render ----------
  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    addFiles([...e.dataTransfer.files]);
  };

  const num = (v: string, d: number) => (v === '' || isNaN(+v) ? d : +v);

  return (
    <div className="app" onDragOver={(e) => { e.preventDefault(); setDragOver(true); }} onDragLeave={(e) => { if (e.currentTarget === e.target) setDragOver(false); }} onDrop={onDrop}>
      <header>
        <div className="brand">
          <span className="logo" />
          <div>
            <h1>TEM 섬유 굵기 자동 측정</h1>
            <p>릿지 검출 + 단면 모델 피팅 · 모든 처리는 브라우저 안에서 (이미지는 서버로 전송되지 않음)</p>
          </div>
        </div>
        <button className="ghost" onClick={() => setShowHelp(true)}>사용법</button>
      </header>

      <aside className="left">
        <section>
          <h2>1. 이미지</h2>
          <label className="drop">
            <input type="file" multiple accept=".jpg,.jpeg,.png,.tif,.tiff,.bmp,.webp,.zip" onChange={(e) => { addFiles([...(e.target.files ?? [])]); e.target.value = ''; }} />
            <strong>파일 선택 또는 끌어다 놓기</strong>
            <span>jpg · png · tif · zip (폴더명 = 시료 그룹)</span>
          </label>
          <div className="img-list">
            {[...groups.entries()].map(([g, list]) => (
              <div key={g} className="group">
                <div className="group-name">{g}</div>
                {list.map((i) => {
                  const kk = nmPerPx(i.calib);
                  const s = summarize(widthsOf(i, statOpts, statMode));
                  return (
                    <div key={i.id} className={'img-item' + (i.id === activeId ? ' active' : '')} onClick={() => { setActiveId(i.id); setSelectedId(null); }}>
                      <div className="img-name" title={i.name}>{i.name}</div>
                      <div className="img-meta">
                        {i.status === 'loading' && '불러오는 중…'}
                        {i.status === 'error' && <span className="err">오류: {i.error}</span>}
                        {i.status === 'analyzing' && `${i.progress?.stage ?? ''} ${Math.round((i.progress?.f ?? 0) * 100)}%`}
                        {(i.status === 'ready' || i.status === 'done') && (
                          <>
                            {!isFinite(kk) ? <span className="warn">스케일 없음</span> : i.status === 'done' || i.measurements.length ? `n=${s.n} · ${fmt(s.mean)} ± ${fmt(s.sd)} nm` : '분석 전'}
                          </>
                        )}
                      </div>
                      {i.status === 'analyzing' && <div className="bar"><div style={{ width: `${(i.progress?.f ?? 0) * 100}%` }} /></div>}
                      <button className="x" title="목록에서 제거" onClick={(e) => { e.stopPropagation(); removeImage(i.id); }}>×</button>
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
        </section>

        {active && (
          <section>
            <h2>2. 스케일</h2>
            <div className="row">
              <label>스케일바 길이</label>
              <input type="number" step="0.1" value={active.calib.barPx || ''} placeholder="px" onChange={(e) => setCalib(active.id, { barPx: num(e.target.value, 0), source: 'manual' })} />
              <span className="unit">px</span>
            </div>
            <div className="row">
              <label>스케일바 값</label>
              <input type="number" step="any" value={active.calib.barNm} onChange={(e) => { const v = num(e.target.value, 0); setCalib(active.id, { barNm: v }); setDefaultBarNm(v); }} />
              <span className="unit">nm</span>
            </div>
            <div className="calib-info">
              {isFinite(k) ? <>1 px = <b>{k.toFixed(4)} nm</b> <span className={'tag ' + active.calib.source}>{active.calib.source === 'auto' ? '자동 검출' : '수동 지정'}</span></> : <span className="warn">스케일바를 찾지 못했습니다. "스케일 지정" 도구로 그려주세요</span>}
            </div>
            <div className="btns">
              <button className="ghost small" onClick={() => setTool('calib')}>스케일바 직접 그리기</button>
              {images.length > 1 && <button className="ghost small" onClick={applyCalibToAll}>모든 이미지에 적용</button>}
            </div>
          </section>
        )}

        <section>
          <h2>3. 자동 분석</h2>
          <Slider label="검출 민감도" hint="노이즈 대비 임계값. 낮을수록 희미한 섬유까지 검출(오검출 증가)" min={0.8} max={2.5} step={0.05} value={params.threshold} onChange={(v) => setParams({ ...params, threshold: v })} fmt={(v) => `${v.toFixed(2)}σ`} />
          <Slider label="최소 대비" hint="섬유와 주변 배경의 밝기 차 최소값(회색조)" min={2} max={30} step={1} value={params.minContrast} onChange={(v) => setParams({ ...params, minContrast: v })} fmt={(v) => `${v}`} />
          <Slider label="측정 간격" hint="한 섬유를 따라 측정하는 간격" min={8} max={80} step={2} value={params.spacingPx} onChange={(v) => setParams({ ...params, spacingPx: v })} fmt={(v) => `${v} px`} />
          <Slider label="최소 섬유 길이" hint="이보다 짧은 검출 조각은 무시" min={20} max={300} step={10} value={params.minLengthPx} onChange={(v) => setParams({ ...params, minLengthPx: v })} fmt={(v) => `${v} px`} />
          <div className="btns">
            <button className="primary" disabled={!active || active.status === 'loading' || active.status === 'analyzing' || batchRunning} onClick={() => active && runAnalysis(active.id)}>현재 이미지 분석</button>
            <button disabled={!images.length || batchRunning} onClick={runAll}>전체 분석 ({images.length})</button>
          </div>
          <p className="note">재분석해도 수동 측정(클릭·직선)은 유지됩니다.</p>
        </section>

        {active?.model && <ModelInfo img={active} />}
      </aside>

      <main>
        <div className="toolbar">
          {TOOLS.map((t) => (
            <button key={t.key} className={'tool' + (tool === t.key ? ' on' : '')} title={`${t.hint} (${t.kbd})`} onClick={() => setTool(t.key)}>
              {t.label} <kbd>{t.kbd}</kbd>
            </button>
          ))}
          <span className="sep" />
          <label className="check"><input type="checkbox" checked={showMeas} onChange={(e) => setShowMeas(e.target.checked)} />측정선</label>
          <label className="check"><input type="checkbox" checked={showPaths} onChange={(e) => setShowPaths(e.target.checked)} />중심선</label>
          <button className="ghost small" onClick={doUndo} title="Ctrl+Z">되돌리기</button>
        </div>
        <div className="tool-hint">{TOOLS.find((t) => t.key === tool)?.hint} · 휠: 확대/축소 · 오른쪽 드래그: 이동</div>
        {active && active.bitmap ? (
          <Viewer
            img={active} filters={filters} method={method} tool={tool} showPaths={showPaths} showMeasurements={showMeas} selectedId={selectedId}
            onSelect={setSelectedId} onClickMeasure={onClickMeasure} onLineMeasure={onLineMeasure} onEraseRect={onEraseRect} onCalibLine={onCalibLine}
          />
        ) : (
          <div className="empty">
            {active ? '이미지를 불러오는 중…' : (
              <>
                <h3>TEM 이미지를 올려주세요</h3>
                <p>zip을 그대로 올리면 폴더별로 시료 그룹이 나뉩니다.<br />스케일바(예: 500 nm)는 자동으로 찾습니다.</p>
              </>
            )}
          </div>
        )}
        {active && counts && (
          <div className="legend">
            <span><i style={{ background: COLORS.auto }} />자동 {counts.auto}</span>
            <span><i style={{ background: COLORS.click }} />클릭 {counts.click}</span>
            <span><i style={{ background: COLORS.line }} />직선 {counts.line}</span>
            <span><i style={{ background: COLORS.filtered }} />필터 제외 {counts.filtered}</span>
            {counts.fitFail > 0 && <span className="muted" title="이 방식으로는 단면 모델이 수렴하지 않은 측정 (통계에서 제외)">피팅 실패 {counts.fitFail}</span>}
            {active.analysisMs && <span className="muted">분석 {(active.analysisMs / 1000).toFixed(1)}초</span>}
          </div>
        )}
      </main>

      <aside className="right">
        <section>
          <h2>결과</h2>
          <div className="row">
            <label>폭 계산</label>
            <select value={method} onChange={(e) => setMethod(e.target.value as WidthMethod)}>
              {(Object.keys(METHOD_LABEL) as WidthMethod[]).map((m) => <option key={m} value={m}>{METHOD_LABEL[m]}</option>)}
            </select>
          </div>
          <div className="seg">
            {(['image', 'group', 'all'] as const).map((s) => (
              <button key={s} className={statScope === s ? 'on' : ''} onClick={() => setStatScope(s)}>
                {s === 'image' ? '현재 이미지' : s === 'group' ? '현재 그룹' : '전체'}
              </button>
            ))}
          </div>
          <div className="seg">
            <button className={statMode === 'point' ? 'on' : ''} onClick={() => setStatMode('point')} title="모든 측정 지점을 하나의 값으로">측정 지점별</button>
            <button className={statMode === 'fibre' ? 'on' : ''} onClick={() => setStatMode('fibre')} title="자동 검출된 섬유 구간마다 중앙값 1개 (긴 섬유 편중 방지)">섬유별 중앙값</button>
          </div>
          <div className="hero">
            <div className="hero-num">{fmt(summary.mean)}<small> ± {fmt(summary.sd)} nm</small></div>
            <div className="hero-sub">평균 ± 표준편차 · n = {summary.n}</div>
          </div>
          <table className="stats">
            <tbody>
              <tr><td>중앙값</td><td>{fmt(summary.median)} nm</td><td>IQR</td><td>{fmt(summary.q1)}–{fmt(summary.q3)}</td></tr>
              <tr><td>최소</td><td>{fmt(summary.min)} nm</td><td>최대</td><td>{fmt(summary.max)} nm</td></tr>
            </tbody>
          </table>
          <Histogram values={values} binWidth={binWidth} mean={summary.mean} median={summary.median} />
          <div className="row">
            <label>구간 폭</label>
            <select value={binWidth} onChange={(e) => setBinWidth(+e.target.value)}>
              <option value={0}>자동</option>
              <option value={0.5}>0.5 nm</option>
              <option value={1}>1 nm</option>
              <option value={2}>2 nm</option>
              <option value={5}>5 nm</option>
            </select>
          </div>
        </section>

        <section>
          <h2>필터</h2>
          <div className="row">
            <label>폭 범위</label>
            <input type="number" step="0.5" value={filters.minNm} onChange={(e) => setFilters({ ...filters, minNm: num(e.target.value, 0) })} />
            <span className="unit">–</span>
            <input type="number" step="0.5" value={filters.maxNm} onChange={(e) => setFilters({ ...filters, maxNm: num(e.target.value, 1e9) })} />
            <span className="unit">nm</span>
          </div>
          <Slider label="자동 측정 최소 대비" hint="대비가 낮은(흐릿한) 자동 측정을 통계에서 제외" min={0} max={40} step={1} value={filters.minContrast} onChange={(v) => setFilters({ ...filters, minContrast: v })} fmt={(v) => `${v}`} />
          <p className="note">필터는 자동·클릭 측정에 적용되고 직선(수동) 측정은 항상 포함됩니다.</p>
        </section>

        {selected && (
          <section className="selected">
            <h2>선택한 측정 #{selected.id}</h2>
            {(() => {
              const w = widthPxOf(selected, method, shapeOf(active!));
              return <div className="sel-num">{isFinite(k) && w !== undefined ? `${(w * k).toFixed(2)} nm` : '피팅 실패'}</div>;
            })()}
            <div className="muted">{selected.source === 'auto' ? '자동' : selected.source === 'click' ? '클릭' : '직선'}{selected.source !== 'line' && ` · 대비 ${selected.contrast.toFixed(1)}`}</div>
            {selected.source !== 'line' && isFinite(k) && (
              <table className="stats sel-table">
                <tbody>
                  <tr><td>FWHM</td><td>{(selected.widthPx * k).toFixed(2)} nm</td></tr>
                  <tr><td>원통 모델</td><td>{selected.cylPx !== undefined ? `${(selected.cylPx * k).toFixed(2)} nm` : '실패'}</td></tr>
                  <tr><td>리본 모델</td><td>{selected.ribPx !== undefined ? `${(selected.ribPx * k).toFixed(2)} nm` : '실패'}</td></tr>
                </tbody>
              </table>
            )}
            <button className="danger small" onClick={deleteSelected}>삭제 (Delete)</button>
          </section>
        )}

        <section>
          <h2>내보내기</h2>
          <div className="btns col">
            <button disabled={!active} onClick={() => exportMeasurements(false)}>현재 이미지 측정값 CSV</button>
            <button disabled={!images.length} onClick={() => exportMeasurements(true)}>전체 측정값 CSV</button>
            <button disabled={!images.length} onClick={exportSummary}>이미지·그룹별 요약 CSV</button>
            <button disabled={!active?.bitmap} onClick={exportOverlay}>측정선 오버레이 PNG</button>
          </div>
        </section>
      </aside>

      {dragOver && <div className="drop-overlay">여기에 놓으세요</div>}
      {toast && <div className="toast">{toast}</div>}
      {showHelp && <Help onClose={() => setShowHelp(false)} />}
    </div>
  );
}

function Slider(p: { label: string; hint: string; min: number; max: number; step: number; value: number; onChange: (v: number) => void; fmt: (v: number) => string }) {
  return (
    <div className="slider" title={p.hint}>
      <div className="slider-top"><label>{p.label}</label><span>{p.fmt(p.value)}</span></div>
      <input type="range" min={p.min} max={p.max} step={p.step} value={p.value} onChange={(e) => p.onChange(+e.target.value)} />
    </div>
  );
}

function ModelInfo({ img }: { img: ImageEntry }) {
  const m = img.model!;
  const weak = m.estimated && Math.abs(m.ratio - 1) < 0.02;
  return (
    <section>
      <h2>단면 모델 (현재 이미지)</h2>
      {m.estimated ? (
        <>
          <div className="model-line">
            선택: <b>{m.shape === 'cylinder' ? '원통형' : '리본형'}</b>
            <span className="muted"> · 잔차비 {m.ratio.toFixed(3)} · 굵은 섬유 {m.n}개 기준</span>
          </div>
          <div className="model-line muted">번짐 σ: 원통 {m.sigma.cylinder.toFixed(2)} px · 리본 {m.sigma.ribbon.toFixed(2)} px</div>
          {weak && <p className="note warn">두 모양의 차이가 2% 미만이라 판별이 약합니다. 원통/리본 값을 함께 보고, 가능하면 ImageJ 측정과 비교해 정하세요.</p>}
        </>
      ) : (
        <p className="note warn">굵은 섬유(FWHM ≥ 10 px)가 {m.n}개뿐이라 번짐·모양을 추정하지 못했습니다. 기본값(원통, σ {m.sigma.cylinder} px)을 씁니다.</p>
      )}
    </section>
  );
}

function Help({ onClose }: { onClose: () => void }) {
  return (
    <div className="modal" onClick={onClose}>
      <div className="modal-body" onClick={(e) => e.stopPropagation()}>
        <h2>사용법</h2>
        <ol>
          <li><b>이미지 올리기</b>: TEM 이미지(jpg/png/tif)나 zip을 끌어다 놓습니다. zip 안의 폴더 이름이 시료 그룹이 됩니다.</li>
          <li><b>스케일 확인</b>: 우하단 스케일바를 자동으로 찾아 길이(px)를 채웁니다. 스케일바 숫자(예: 500 nm)가 다르면 값을 고치고, 못 찾았으면 "스케일 지정" 도구로 눈금 양 끝을 드래그합니다.</li>
          <li><b>자동 분석</b>: 섬유 중심선을 찾고, 일정 간격마다 섬유에 수직인 밝기 단면을 읽어 <b>반치폭(FWHM)</b>으로 폭을 잽니다. 이미지 한 장에 수 초가 걸립니다.</li>
          <li><b>검수</b>: 잘못 잡힌 측정은 선택 후 Delete, 덩어리 영역은 "영역 삭제"로 지웁니다. 놓친 섬유는 "클릭 측정"(섬유 중앙 클릭)이나 "직선 측정"(ImageJ처럼 가로질러 긋기)으로 추가합니다.</li>
          <li><b>결과</b>: 오른쪽에서 평균±SD, 분포를 보고 CSV로 내보냅니다. "섬유별 중앙값"은 긴 섬유가 통계를 독점하지 않도록 섬유 구간마다 하나의 값만 씁니다.</li>
        </ol>
        <h3>측정 원리</h3>
        <p>ImageJ에서 사람이 섬유를 가로질러 선을 긋는 작업을 자동화했습니다. 섬유에 수직인 밝기 단면을 읽은 뒤 두 가지 방식으로 폭을 계산합니다.</p>
        <ul>
          <li><b>모델 피팅 (기본)</b>: 단면을 "섬유 두께 모양 × 현미경 번짐"으로 맞춰 실제 지름을 추정합니다. 원통형·리본형 두 모양을 모두 맞춰 보고, 굵은 섬유들에서 잔차가 더 작은 쪽을 이미지별로 자동 선택합니다. 번짐 σ도 이미지마다 추정합니다.</li>
          <li><b>FWHM</b>: 가장 어두운 지점과 배경의 중간 밝기가 되는 두 점 사이 거리입니다. 원통형 섬유에서는 약 15% 작게, 번짐과 비슷한 굵기(약 5 px 이하)에서는 크게 나옵니다.</li>
        </ul>
        <p className="muted">합성 이미지 검증: 모양이 맞는 모델은 폭 11 px 이상에서 오차 ±4%, 6–8 px에서 ±10% 이내. 번짐보다 가는 섬유(약 4 px 이하)는 어느 방법으로도 정확히 잴 수 없습니다.</p>
        <p className="muted">단축키: V 선택 · C 클릭 측정 · L 직선 · E 영역 삭제 · S 스케일 · Delete 삭제 · Ctrl+Z 되돌리기</p>
        <button className="primary" onClick={onClose}>닫기</button>
      </div>
    </div>
  );
}
