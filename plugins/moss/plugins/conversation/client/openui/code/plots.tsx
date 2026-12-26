import { windowText } from "../../window-text";
import { useContext, useState } from "react";
import { BlockContext } from "../block-context";
import { type RenderProps, words } from "../components";
import { button, entries, group, input, row, texts } from "./common";
import { expression, trajectory } from "./expression";

const finite = (n: unknown) => typeof n === "number" && Number.isFinite(n) ? n : NaN;
const tick = (n: number) => Number(n.toPrecision(4));
type Pair = [number, number];

export function Plot({ props }: RenderProps) {
  const [selected, select] = useState(0);
  const points = entries(props.points).map(p => ({ x: finite(p.x), y: finite(p.y), label: words(p.label) }));
  return <Coordinates title={words(props.title)} series={[points.map(p => [p.x, p.y])]} connect={props.kind === "line"} selected={selected}
    xLabel={words(props.xLabel)} yLabel={words(props.yLabel)} select={select} labels={points.map(p => p.label)} />;
}

export function Coordinates({ title, series, connect = true, selected, select, labels, xLabel, yLabel, radius, bounds }: {
  title: string; series: Pair[][]; connect?: boolean; selected?: number; select?: (i: number) => void; labels?: string[];
  xLabel?: string; yLabel?: string; radius?: number; bounds?: Pair;
}) {
  const { live } = useContext(BlockContext);
  const all = series.flat();
  const xs = all.map(p => p[0]).filter(Number.isFinite), ys = all.map(p => p[1]).filter(Number.isFinite);
  const left = radius ? -radius : Math.min(...xs), bottom = radius ? -radius : Math.min(...ys);
  const right = radius || bounds?.[0] || Math.max(...xs), top = radius || bounds?.[1] || Math.max(...ys);
  const width = right - left || 1, height = top - bottom || 1;
  const x = (n: number) => 50 + 450 * (n - left) / width;
  const y = (n: number) => 196 - 176 * (n - bottom) / height;
  const valid = ([a, b]: Pair) => Number.isFinite(a) && Number.isFinite(b) && b >= bottom && b <= top;
  const pair = selected === undefined ? undefined : all[selected];
  if (!xs.length || !ys.length || !Number.isFinite(width + height)) return <>{windowText("moss.conversation.ui.noReadingsAvailable")}</>;
  return <div className={group}>
    <strong>{title}</strong>
    <svg className="cl-code-plot" viewBox="0 0 550 226" role="img" aria-label={[title, xLabel, yLabel].filter(Boolean).join(" · ")}>
      {[0, .25, .5, .75, 1].map(t => <g key={t}>
        <line x1="50" x2="500" y1={196 - 176*t} y2={196 - 176*t} stroke="currentColor" strokeOpacity=".15" />
        <text x="43" y={200 - 176*t} textAnchor="end">{tick(bottom + height*t)}</text>
        <text x={50 + 450*t} y="216" textAnchor="middle">{tick(left + width*t)}</text>
      </g>)}
      {left < 0 && right > 0 && <line x1={x(0)} x2={x(0)} y1="20" y2="196" stroke="currentColor" strokeOpacity=".45" />}
      {bottom < 0 && top > 0 && <line x1="50" x2="500" y1={y(0)} y2={y(0)} stroke="currentColor" strokeOpacity=".45" />}
      {series.map((points, k) => <g key={k}>
        {connect && <path fill="none" stroke="currentColor" strokeWidth="2" strokeDasharray={[undefined, "7 4", "2 4"][k]}
          d={points.map((p, i) => valid(p) ? ((i && valid(points[i-1]!)) ? "L" : "M") + x(p[0]) + " " + y(p[1]) : "").join(" ")} />}
        {select && points.map((p, i) => valid(p) && <circle key={i} cx={x(p[0])} cy={y(p[1])} r={i === selected ? 6 : 3.5}
          fill="currentColor" onClick={() => !live && select(i)}><title>{labels?.[i]} {p.join(", ")}</title></circle>)}
      </g>)}
    </svg>
    {select && pair && <div className={row}>
      <input type="range" min={0} max={all.length - 1} aria-label={windowText("moss.conversation.ui.inspectPoint")} disabled={live} value={selected} onChange={e => select(Number(e.target.value))} />
      <output>{labels?.[selected!]} {xLabel || "x"} {words(pair[0]) || windowText("moss.conversation.ui.unavailable")} · {yLabel || "y"} {words(pair[1]) || windowText("moss.conversation.ui.unavailable")}</output>
      {all.some(p => !valid(p)) && <small>{all.filter(p => !valid(p)).length} {windowText("moss.conversation.ui.missing")}</small>}
    </div>}
  </div>;
}

export function Breakdown({ props }: RenderProps) {
  const [sort, setSort] = useState(false);
  const { live } = useContext(BlockContext);
  const parts = entries(props.parts).map(p => ({ label: words(p.label), n: finite(p.amount) }));
  const values = parts.map(p => p.n).filter(Number.isFinite);
  const total = values.reduce((a,b) => a+b, 0);
  const pie = props.kind === "pie";
  const lo = Math.min(0,...values), hi = Math.max(0,...values);
  const pos = (v: number) => 100 * (v - lo) / (hi - lo || 1);
  if (pie && (lo < 0 || !Number.isFinite(total) || total <= 0)) return <>{windowText("moss.conversation.ui.noPositiveBreakdownAvailable")}</>;
  if (sort) parts.sort((a,b) => (Number.isFinite(b.n) ? b.n : -Infinity) - (Number.isFinite(a.n) ? a.n : -Infinity));
  let offset = 0;
  return <div className={group}>
    <div className={row}><strong>{words(props.title)}</strong>
      {!pie && <button type="button" className={button} disabled={live} onClick={() => setSort(!sort)}>{sort ? windowText("moss.conversation.ui.originalOrder") : windowText("moss.conversation.ui.largestFirst")}</button>}
    </div>
    <div className={pie ? "cl-code-grid" : group}>
      {pie && <svg className="cl-code-ring" viewBox="0 0 110 110" role="img" aria-label={words(props.title)}>
        {parts.map(({ n, label }, i) => {
          if (!(n > 0)) return null;
          const start = offset;
          const share = 100 * (n / total);
          offset += share;
          return <circle key={i} cx="55" cy="55" r="44" pathLength="100" strokeDasharray={share + " " + (100 - share)}
            strokeDashoffset={-start} transform="rotate(-90 55 55)" fill="none" stroke="currentColor" strokeWidth="18" strokeOpacity={1 - .16 * (i % 5)}>
            <title>{label} {n}</title>
          </circle>;
        })}
        <text x="55" y="59" textAnchor="middle">{tick(total)}</text>
      </svg>}
      <div className={group}>{parts.map(({ label, n }, i) => <div key={i} className="cl-code-bar">
        <span>{label}</span>
        {!pie && <svg width="100%" height="16" viewBox="0 0 100 16" preserveAspectRatio="none" aria-hidden="true">
          {Number.isFinite(n) && <rect x={Math.min(pos(n), pos(0))} width={Math.abs(pos(n) - pos(0))} y="2" height="12" rx="1" fill="currentColor" />}
        </svg>}
        <span>{words(n) || windowText("moss.conversation.ui.unavailable")}{pie && Number.isFinite(n) && " · " + (100 * (n / total)).toFixed(1) + "%"}</span>
      </div>)}</div>
    </div>
  </div>;
}

export function Grapher({ props }: RenderProps) {
  const [equations, set] = useState(() => texts(props.expressions).slice(0, 3));
  const [radius, zoom] = useState(10);
  const { live } = useContext(BlockContext);
  const fns = equations.map(expression);
  return <div className={group}>
    {equations.map((eq, i) => <label key={i} className={row}>
      {[windowText("moss.conversation.dynamic.solid"), windowText("moss.conversation.dynamic.dashed"), windowText("moss.conversation.dynamic.dotted")][i]} · y =
      <input className={input} value={eq} disabled={live} aria-invalid={!fns[i]} onChange={e => set(equations.map((s, j) => i === j ? e.target.value : s))} />
      {!fns[i] && <small>{windowText("moss.conversation.ui.checkExpression")}</small>}
    </label>)}
    <Coordinates title={windowText("moss.conversation.ui.functions")} radius={radius} series={fns.map(fn => Array.from({ length: 501 }, (_, i) => {
      const x = radius * (i - 250) / 250;
      return [x, fn?.(x) ?? NaN];
    }))} />
    <div className={row}>
      <button type="button" className={button} disabled={live || equations.length >= 3} onClick={() => set([...equations, "x"])}>{windowText("moss.conversation.ui.addFunction")}</button>
      <button type="button" className={button} disabled={live || radius <= .1} onClick={() => zoom(radius/2)}>{windowText("moss.conversation.ui.zoomIn")}</button>
      <button type="button" className={button} disabled={live || radius >= 1000} onClick={() => zoom(radius*2)}>{windowText("moss.conversation.ui.zoomOut")}</button>
    </div>
  </div>;
}

export function Trajectory({ props }: RenderProps) {
  const [speed, setSpeed] = useState(Math.min(100, Math.max(1, finite(props.speed) || 20)));
  const [angle, setAngle] = useState(Math.min(89, Math.max(1, finite(props.angle) || 45)));
  const { live } = useContext(BlockContext);
  const { distance, height, duration } = trajectory(speed, angle);
  return <div className={group}>
    <div className={row}>
      <label>{windowText("moss.conversation.ui.speed")} <input type="range" disabled={live} min={1} max={100} value={speed} onChange={e => setSpeed(Number(e.target.value))} /> {speed} m/s</label>
      <label>{windowText("moss.conversation.ui.angle")} <input type="range" disabled={live} min={1} max={89} value={angle} onChange={e => setAngle(Number(e.target.value))} /> {angle}°</label>
    </div>
    <Coordinates title={windowText("moss.conversation.ui.heightByDistanceM")} bounds={[Math.max(distance, speed ** 2 / 9.81), speed ** 2 / 19.62]} series={[Array.from({ length: 101 }, (_, i) => [distance*i/100, 4*height*(i/100)*(1-i/100)])]} />
    <output>{windowText("moss.conversation.ui.range")} {distance.toFixed(2)} {windowText("moss.conversation.ui.mPeak")} {height.toFixed(2)} {windowText("moss.conversation.ui.mFlight")} {duration.toFixed(2)} s</output>
  </div>;
}
