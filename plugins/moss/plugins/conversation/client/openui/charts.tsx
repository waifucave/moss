// Bar and line charts, drawn as plain SVG (no chart library). Every colour is a theme token, set in styles.css by
// series class (`cl-conv-ui__s0` … `s3`): neutral shades, told apart by shade and, for lines, by dash.
import { UI } from "./strings";

export interface ChartSeries {
  name: string;
  values: number[];
}

const W = 560;
const H = 220;
const PAD = { left: 44, right: 8, top: 12, bottom: 28 };
const SERIES_CLASSES = 4;

/** A round step for about `count` gridlines over `span`. */
function niceStep(span: number, count: number): number {
  const raw = span / Math.max(1, count);
  const mag = 10 ** Math.floor(Math.log10(raw));
  const norm = raw / mag;
  return (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10) * mag;
}

/** The y range, from zero (or below it) to a round top, and its gridlines. */
function scale(values: readonly number[]): { lo: number; hi: number; ticks: number[] } {
  const finite = values.filter((v) => Number.isFinite(v));
  let lo = Math.min(0, ...finite);
  let hi = Math.max(0, ...finite);
  if (lo === hi) hi = lo + 1;
  const step = niceStep(hi - lo, 4);
  lo = Math.floor(lo / step) * step;
  hi = Math.ceil(hi / step) * step;
  const ticks: number[] = [];
  for (let t = lo; t <= hi + step / 2; t += step) ticks.push(Number(t.toPrecision(12)));
  return { lo, hi, ticks };
}

function short(label: string, room: number): string {
  const max = Math.max(3, Math.floor(room / 6.5));
  return label.length > max ? `${label.slice(0, max - 1)}…` : label;
}

function tickText(v: number): string {
  const a = Math.abs(v);
  if (a >= 1e9) return `${Number((v / 1e9).toPrecision(3))}B`;
  if (a >= 1e6) return `${Number((v / 1e6).toPrecision(3))}M`;
  if (a >= 1e4) return `${Number((v / 1e3).toPrecision(3))}k`;
  return String(Number(v.toPrecision(6)));
}

export function Chart({ kind, labels, series, title }: { kind: "bar" | "line"; labels: readonly string[]; series: readonly ChartSeries[]; title?: string }) {
  const count = Math.max(labels.length, ...series.map((s) => s.values.length), 0);
  const names = labels.length > 0 ? labels : Array.from({ length: count }, (_, i) => String(i + 1));
  const { lo, hi, ticks } = scale(series.flatMap((s) => s.values));
  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;
  const y = (v: number) => PAD.top + plotH - ((v - lo) / (hi - lo)) * plotH;
  const band = count > 0 ? plotW / count : plotW;
  const x = (i: number) => PAD.left + band * i + band / 2;
  const summary = UI.chart(kind, title, series.map((s) => s.name), names);
  return (
    <figure className="cl-conv-ui__chart" data-kind={kind}>
      {title ? <figcaption className="cl-conv-ui__chart-title">{title}</figcaption> : null}
      <svg className="cl-conv-ui__chart-svg" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={summary} preserveAspectRatio="xMidYMid meet">
        <title>{summary}</title>
        {ticks.map((t) => (
          <g key={`t${t}`}>
            <line className={t === 0 ? "cl-conv-ui__axis-zero" : "cl-conv-ui__grid"} x1={PAD.left} x2={W - PAD.right} y1={y(t)} y2={y(t)} />
            <text className="cl-conv-ui__tick" x={PAD.left - 6} y={y(t)} textAnchor="end" dominantBaseline="middle">
              {tickText(t)}
            </text>
          </g>
        ))}
        {names.slice(0, count).map((label, i) => (
          <text key={`l${i}`} className="cl-conv-ui__tick" x={x(i)} y={H - PAD.bottom + 16} textAnchor="middle">
            {short(label, band)}
          </text>
        ))}
        {kind === "bar"
          ? series.map((s, si) => {
              const group = band * 0.7;
              const w = group / Math.max(1, series.length);
              return (
                <g key={`s${si}`} className={`cl-conv-ui__s${si % SERIES_CLASSES}`}>
                  {s.values.slice(0, count).map((v, i) =>
                    Number.isFinite(v) ? (
                      <rect key={i} className="cl-conv-ui__bar" x={PAD.left + band * i + (band - group) / 2 + w * si} y={Math.min(y(v), y(0))} width={Math.max(1, w - 2)} height={Math.abs(y(v) - y(0))} rx={2} />
                    ) : null,
                  )}
                </g>
              );
            })
          : series.map((s, si) => {
              const points = s.values.slice(0, count).flatMap((v, i) => (Number.isFinite(v) ? [[x(i), y(v)] as const] : []));
              return (
                <g key={`s${si}`} className={`cl-conv-ui__s${si % SERIES_CLASSES}`}>
                  <polyline className="cl-conv-ui__line" points={points.map(([px, py]) => `${px},${py}`).join(" ")} />
                  {points.map(([px, py], i) => (
                    <circle key={i} className="cl-conv-ui__dot" cx={px} cy={py} r={2.5} />
                  ))}
                </g>
              );
            })}
      </svg>
      {series.length > 1 ? (
        <ul className="cl-conv-ui__legend">
          {series.map((s, si) => (
            <li key={si} className={`cl-conv-ui__s${si % SERIES_CLASSES}`}>
              <span className="cl-conv-ui__swatch" aria-hidden="true" />
              {s.name}
            </li>
          ))}
        </ul>
      ) : null}
    </figure>
  );
}
