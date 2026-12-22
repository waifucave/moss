// Bar and line charts, drawn as plain SVG (no chart library). A series draws in `currentColor`, which styles.css sets:
// by series class (`cl-conv-ui__s0` … `s4`) to neutral shades, or, when the series has a colour (`data-accent`: the bot's
// for the first series, the next palette names for the rest, or the agent's own pick), to that colour. Colour is never
// the only difference: a line has its own dash and marker shape, a bar its own shade step, so the series stay apart for a
// person who cannot tell hues apart.
import { useContext } from "react";
import { AccentContext } from "./block-context";
import { seriesColours, type ColourName } from "./palette";
import { UI } from "./strings";

export interface ChartSeries {
  name: string;
  values: number[];
  /** The colour the series asked for, by name. */
  color?: ColourName;
}

const W = 560;
const H = 220;
const PAD = { left: 44, right: 8, top: 12, bottom: 28 };
/** How many looks a series has before they begin again: its dash and marker (lines), its neutral shade. */
const SERIES_CLASSES = 5;
/** How many shade steps a coloured bar series cycles through. */
const SHADE_STEPS = 3;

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

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function axisLabel(label: string, room: number) {
  const max = Math.max(3, Math.floor(room / 6.5));
  if (label.length <= max) return label;
  const shown: string[] = [];
  for (const { segment } of graphemes.segment(label)) {
    if (shown.length === max) {
      // Only the two edge glyphs fade. The chart summary retains the whole name.
      return <>{shown.slice(0, -2).join("")}<tspan fillOpacity={0.65}>{shown.at(-2)}</tspan><tspan fillOpacity={0.25}>{shown.at(-1)}</tspan></>;
    }
    shown.push(segment);
  }
  return label;
}

function tickText(v: number): string {
  const a = Math.abs(v);
  if (a >= 1e9) return `${Number((v / 1e9).toPrecision(3))}B`;
  if (a >= 1e6) return `${Number((v / 1e6).toPrecision(3))}M`;
  if (a >= 1e4) return `${Number((v / 1e3).toPrecision(3))}k`;
  return String(Number(v.toPrecision(6)));
}

/** A line's marker for series `kind`: a circle, a square, a triangle, a diamond or a cross. */
function Marker({ kind, x, y }: { kind: number; x: number; y: number }) {
  switch (kind % SERIES_CLASSES) {
    case 0:
      return <circle className="cl-conv-ui__dot" cx={x} cy={y} r={2.5} />;
    case 1:
      return <rect className="cl-conv-ui__dot" x={x - 2.5} y={y - 2.5} width={5} height={5} />;
    case 2:
      return <polygon className="cl-conv-ui__dot" points={`${x},${y - 3.4} ${x + 3.2},${y + 2.4} ${x - 3.2},${y + 2.4}`} />;
    case 3:
      return <polygon className="cl-conv-ui__dot" points={`${x},${y - 3.4} ${x + 3.4},${y} ${x},${y + 3.4} ${x - 3.4},${y}`} />;
    default:
      return (
        <polygon
          className="cl-conv-ui__dot"
          points={`${x - 1.2},${y - 3.4} ${x + 1.2},${y - 3.4} ${x + 1.2},${y - 1.2} ${x + 3.4},${y - 1.2} ${x + 3.4},${y + 1.2} ${x + 1.2},${y + 1.2} ${x + 1.2},${y + 3.4} ${x - 1.2},${y + 3.4} ${x - 1.2},${y + 1.2} ${x - 3.4},${y + 1.2} ${x - 3.4},${y - 1.2} ${x - 1.2},${y - 1.2}`}
        />
      );
  }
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
  const accent = useContext(AccentContext);
  const hues = seriesColours(accent, series.map((s) => s.color));
  /** What a series' group and legend entry carry: its look (dash, neutral shade), and, with a colour, the colour and its shade step. */
  const looks = (si: number) => ({ className: `cl-conv-ui__s${si % SERIES_CLASSES}`, "data-accent": hues[si], "data-step": hues[si] !== undefined ? si % SHADE_STEPS : undefined });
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
            {axisLabel(label, band)}
          </text>
        ))}
        {kind === "bar"
          ? series.map((s, si) => {
              const group = band * 0.7;
              const w = group / Math.max(1, series.length);
              return (
                <g key={`s${si}`} {...looks(si)}>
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
                <g key={`s${si}`} {...looks(si)}>
                  <polyline className="cl-conv-ui__line" points={points.map(([px, py]) => `${px},${py}`).join(" ")} />
                  {points.map(([px, py], i) => (
                    <Marker key={i} kind={si} x={px} y={py} />
                  ))}
                </g>
              );
            })}
      </svg>
      {series.length > 1 ? (
        <ul className="cl-conv-ui__legend">
          {series.map((s, si) => (
            <li key={si} {...looks(si)}>
              {kind === "line" ? (
                <svg className="cl-conv-ui__swatch-line" viewBox="0 0 24 10" aria-hidden="true">
                  <line className="cl-conv-ui__line" x1={1} x2={23} y1={5} y2={5} />
                  <Marker kind={si} x={12} y={5} />
                </svg>
              ) : (
                <span className="cl-conv-ui__swatch" aria-hidden="true" />
              )}
              {s.name}
            </li>
          ))}
        </ul>
      ) : null}
    </figure>
  );
}
