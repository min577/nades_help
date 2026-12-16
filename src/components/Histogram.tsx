import { useMemo, useState } from 'react';

interface Props {
  values: number[];
  /** bin width in nm; 0 = automatic */
  binWidth: number;
  mean?: number;
  median?: number;
}

const W = 320, H = 170, PL = 34, PR = 8, PT = 10, PB = 28;

function niceStep(raw: number): number {
  const steps = [0.25, 0.5, 1, 2, 2.5, 5, 10, 20, 50];
  return steps.find((s) => s >= raw) ?? 100;
}

export default function Histogram({ values, binWidth, mean, median }: Props) {
  const [hover, setHover] = useState<number | null>(null);
  const bins = useMemo(() => {
    if (!values.length) return null;
    const s = [...values].sort((a, b) => a - b);
    const lo = s[0], hi = s[s.length - 1];
    let bw = binWidth;
    if (!bw) {
      const iqr = s[Math.floor(s.length * 0.75)] - s[Math.floor(s.length * 0.25)];
      bw = niceStep(Math.max(0.25, (2 * iqr) / Math.cbrt(s.length)));
    }
    const start = Math.floor(lo / bw) * bw;
    const n = Math.max(1, Math.ceil((hi - start) / bw + 1e-9));
    const counts = new Array(n).fill(0);
    for (const v of s) counts[Math.min(n - 1, Math.floor((v - start) / bw))]++;
    return { start, bw, counts, max: Math.max(...counts) };
  }, [values, binWidth]);

  if (!bins) return <div className="hist-empty">측정값이 없습니다</div>;
  const { start, bw, counts, max } = bins;
  const xEnd = start + counts.length * bw;
  const X = (v: number) => PL + ((v - start) / (xEnd - start)) * (W - PL - PR);
  const Y = (c: number) => PT + (1 - c / max) * (H - PT - PB);
  const barW = (W - PL - PR) / counts.length;
  const yTicks = [0, Math.round(max / 2), max].filter((v, i, a) => a.indexOf(v) === i);
  const xTickStep = niceStep((xEnd - start) / 6);
  const xTicks: number[] = [];
  for (let v = Math.ceil(start / xTickStep) * xTickStep; v <= xEnd + 1e-9; v += xTickStep) xTicks.push(+v.toFixed(4));

  return (
    <div className="hist">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="섬유 폭 분포 히스토그램">
        {yTicks.map((t) => (
          <g key={t}>
            <line x1={PL} x2={W - PR} y1={Y(t)} y2={Y(t)} className="grid" />
            <text x={PL - 5} y={Y(t) + 3} className="tick" textAnchor="end">{t}</text>
          </g>
        ))}
        {counts.map((c, i) => {
          const h = H - PB - Y(c);
          const x = PL + i * barW + 1;
          const w = Math.max(1, barW - 2);
          return (
            <g key={i} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
              <rect x={PL + i * barW} y={PT} width={barW} height={H - PT - PB} fill="transparent" />
              {c > 0 && (
                <path
                  className={'bar' + (hover === i ? ' hover' : '')}
                  d={h > 4
                    ? `M${x},${H - PB} V${Y(c) + 2} Q${x},${Y(c)} ${x + 2},${Y(c)} H${x + w - 2} Q${x + w},${Y(c)} ${x + w},${Y(c) + 2} V${H - PB} Z`
                    : `M${x},${H - PB} V${Y(c)} H${x + w} V${H - PB} Z`}
                />
              )}
            </g>
          );
        })}
        {mean !== undefined && isFinite(mean) && (
          <line x1={X(mean)} x2={X(mean)} y1={PT} y2={H - PB} className="ref mean" />
        )}
        {median !== undefined && isFinite(median) && (
          <line x1={X(median)} x2={X(median)} y1={PT} y2={H - PB} className="ref median" />
        )}
        <line x1={PL} x2={W - PR} y1={H - PB} y2={H - PB} className="axis" />
        {xTicks.map((t) => (
          <text key={t} x={X(t)} y={H - PB + 13} className="tick" textAnchor="middle">{t}</text>
        ))}
        <text x={(PL + W - PR) / 2} y={H - 2} className="axis-label" textAnchor="middle">폭 (nm)</text>
        {hover !== null && (
          <g pointerEvents="none">
            {(() => {
              const label = `${(start + hover * bw).toFixed(2)}–${(start + (hover + 1) * bw).toFixed(2)} nm · ${counts[hover]}개`;
              const tw = label.length * 5.6 + 12;
              const cx = Math.min(W - PR - tw, Math.max(PL, PL + hover * barW + barW / 2 - tw / 2));
              return (
                <>
                  <rect x={cx} y={PT} width={tw} height={18} rx={4} className="tip-bg" />
                  <text x={cx + 6} y={PT + 12.5} className="tip">{label}</text>
                </>
              );
            })()}
          </g>
        )}
      </svg>
      <div className="hist-legend">
        <span><i className="sw bar-sw" />빈도</span>
        <span><i className="sw mean-sw" />평균</span>
        <span><i className="sw median-sw" />중앙값</span>
        <span className="muted">구간 {bw} nm</span>
      </div>
    </div>
  );
}
