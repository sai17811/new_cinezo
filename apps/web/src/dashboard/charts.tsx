/**
 * Dashboard charts — hand-built SVG/HTML, no chart library.
 * Single-series charts use the brand series colour (--series-1); the one
 * two-part chart (seat vs pickup) uses the validated pair --series-1/--series-2.
 * Text always uses text tokens, never the series colour.
 */
import React, { useId, useLayoutEffect, useRef, useState } from "react";

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => setWidth(Math.round(entry.contentRect.width)));
    ro.observe(el);
    setWidth(Math.round(el.getBoundingClientRect().width));
    return () => ro.disconnect();
  }, []);
  return [ref, width] as const;
}

/** Clean axis ticks: 0 … max rounded to 1/2/2.5/5 × 10^n. */
function niceTicks(max: number, count = 4) {
  if (max <= 0) return [0, 1];
  const raw = max / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  const ticks = [];
  for (let v = 0; v <= max + step * 0.001; v += step) ticks.push(v);
  if (ticks[ticks.length - 1] < max) ticks.push(ticks[ticks.length - 1] + step);
  return ticks;
}

/** Decorative trend line inside a stat tile (the tile carries the number). */
export function Sparkline({ values, height = 40 }: { values: number[]; height?: number }) {
  const id = useId().replace(/:/g, "");
  const [ref, width] = useWidth<HTMLDivElement>();
  const max = Math.max(...values, 1);
  const step = values.length > 1 ? width / (values.length - 1) : width;
  const pts = values.map((v, i) => [i * step, height - 3 - (v / max) * (height - 8)] as const);
  const line = pts.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`).join("");
  return (
    <div ref={ref} className="spark" aria-hidden="true">
      {width > 0 && values.length > 1 && (
        <svg width={width} height={height} aria-hidden="true">
          <defs>
            <linearGradient id={`sg${id}`} x1="0" x2="0" y1="0" y2="1">
              <stop offset="0" stopColor="var(--series-1)" stopOpacity=".28" />
              <stop offset="1" stopColor="var(--series-1)" stopOpacity="0" />
            </linearGradient>
          </defs>
          <path d={`${line}L${width},${height}L0,${height}Z`} fill={`url(#sg${id})`} />
          <path d={line} fill="none" stroke="var(--series-1)" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
        </svg>
      )}
    </div>
  );
}

export type Point = { label: string; full: string; value: number };

/** Area chart with clean y-ticks, crosshair + tooltip, and a hidden table view. */
export function TrendChart({ points, format, name, height = 260 }: { points: Point[]; format: (v: number) => string; name: string; height?: number }) {
  const id = useId().replace(/:/g, "");
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const pad = { l: 56, r: 12, t: 12, b: 28 };
  const w = Math.max(width - pad.l - pad.r, 10), h = height - pad.t - pad.b;
  const ticks = niceTicks(Math.max(...points.map((p) => p.value), 0));
  const top = ticks[ticks.length - 1] || 1;
  const x = (i: number) => pad.l + (points.length > 1 ? (i * w) / (points.length - 1) : w / 2);
  const y = (v: number) => pad.t + h - (v / top) * h;
  const line = points.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join("");
  const every = Math.max(1, Math.ceil(points.length / Math.max(2, Math.floor(w / 64))));
  const move = (e: React.PointerEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const rel = e.clientX - box.left - pad.l;
    const i = Math.round((rel / w) * (points.length - 1));
    setHover(Math.min(points.length - 1, Math.max(0, i)));
  };
  const hp = hover !== null ? points[hover] : null;
  return (
    <div ref={ref} className="trend">
      {width > 0 && points.length > 0 && (
        <svg width={width} height={height} role="img" aria-label={`${name}: ${points.map((p) => `${p.full} ${format(p.value)}`).join(", ")}`} onPointerMove={move} onPointerLeave={() => setHover(null)}>
          <defs>
            <linearGradient id={`tg${id}`} x1="0" x2="0" y1="0" y2="1">
              <stop offset="0" stopColor="var(--series-1)" stopOpacity=".26" />
              <stop offset="1" stopColor="var(--series-1)" stopOpacity="0" />
            </linearGradient>
          </defs>
          {ticks.map((t) => (
            <g key={t}>
              <line x1={pad.l} x2={pad.l + w} y1={y(t)} y2={y(t)} className="grid" />
              <text x={pad.l - 10} y={y(t)} className="axis" textAnchor="end" dominantBaseline="middle">{format(t)}</text>
            </g>
          ))}
          {points.map((p, i) => (i % every === 0 && points.length - 1 - i >= every * 0.75) || i === points.length - 1 ? (
            <text key={p.full} x={x(i)} y={height - 8} className="axis" textAnchor={i === 0 ? "start" : i === points.length - 1 ? "end" : "middle"}>{p.label}</text>
          ) : null)}
          <path d={`${line}L${x(points.length - 1)},${pad.t + h}L${x(0)},${pad.t + h}Z`} fill={`url(#tg${id})`} />
          <path d={line} fill="none" stroke="var(--series-1)" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
          {hp && hover !== null && (
            <g>
              <line x1={x(hover)} x2={x(hover)} y1={pad.t} y2={pad.t + h} className="crosshair" />
              <circle cx={x(hover)} cy={y(hp.value)} r="5" fill="var(--series-1)" stroke="var(--sf)" strokeWidth="2" />
            </g>
          )}
        </svg>
      )}
      {hp && hover !== null && (
        <div className="tip" style={{ left: Math.min(Math.max(x(hover), 70), width - 70), top: y(hp.value) - 14 }}>
          <span>{hp.full}</span>
          <strong>{format(hp.value)}</strong>
        </div>
      )}
      <table className="sr-only">
        <caption>{name}</caption>
        <thead><tr><th>Day</th><th>{name}</th></tr></thead>
        <tbody>{points.map((p) => <tr key={p.full}><td>{p.full}</td><td>{format(p.value)}</td></tr>)}</tbody>
      </table>
    </div>
  );
}

/** Ranked horizontal bars, single hue, value at the tip. */
export function BarList({ rows, format, empty = "No data yet" }: { rows: { label: string; value: number; note?: string }[]; format: (v: number) => string; empty?: string }) {
  const max = Math.max(...rows.map((r) => r.value), 1);
  if (!rows.length) return <p className="dash-muted">{empty}</p>;
  return (
    <ul className="barlist">
      {rows.map((r) => (
        <li key={r.label} title={`${r.label}: ${format(r.value)}${r.note ? ` · ${r.note}` : ""}`}>
          <div className="barlist-head">
            <span className="barlist-label">{r.label}</span>
            <span className="barlist-value">{format(r.value)}{r.note && <small> · {r.note}</small>}</span>
          </div>
          <div className="barlist-track"><div className="barlist-fill" style={{ width: `${Math.max(2, (r.value / max) * 100)}%` }} /></div>
        </li>
      ))}
    </ul>
  );
}

/** One whole split into parts (≤ 3), with legend + direct values. */
export function SplitBar({ parts }: { parts: { label: string; value: number; series: 1 | 2 | 3 }[] }) {
  const total = parts.reduce((n, p) => n + p.value, 0);
  return (
    <div className="split">
      <div className="split-bar" aria-hidden="true">
        {total > 0 ? parts.filter((p) => p.value > 0).map((p) => (
          <span key={p.label} className={`split-seg s${p.series}`} style={{ flexGrow: p.value }} title={`${p.label}: ${p.value} (${Math.round((p.value / total) * 100)}%)`} />
        )) : <span className="split-seg empty" style={{ flexGrow: 1 }} />}
      </div>
      <ul className="legend">
        {parts.map((p) => (
          <li key={p.label}>
            <i className={`key s${p.series}`} aria-hidden="true" />
            <span>{p.label}</span>
            <strong>{p.value}</strong>
            <small>{total ? Math.round((p.value / total) * 100) : 0}%</small>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Progress toward a ratio, e.g. completion rate. */
export function Meter({ label, value, total, tone = "accent" }: { label: string; value: number; total: number; tone?: "accent" | "warn" }) {
  const pct = total ? Math.round((value / total) * 100) : 0;
  return (
    <div className="meter">
      <div className="meter-head"><span>{label}</span><strong>{pct}%</strong></div>
      <div className="meter-track" aria-hidden="true">
        <div className={`meter-fill ${tone}`} style={{ width: `${pct}%` }} />
      </div>
      <small>{value} of {total}</small>
    </div>
  );
}
