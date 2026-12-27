import { windowText } from "../../window-text";
import { windowLanguage } from "@waifucave/moss-plugin-sdk/ui";
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { BlockContext } from "../block-context";
import { type RenderProps, words } from "../components";
import { Ask, Source, button, entries, group, input, row, texts } from "./common";
import { Explorer } from "./local";
import { Coordinates } from "./plots";

// A source the person has given a key for in Settings refreshes live through the host half
// (`host/index.ts`), which fetches with the core's keyed fetch: only display data, never
// credentials, crosses this boundary. A kind with no lookup here keeps the agent refresh below.
export type Feed = "Reservation" | "Stock" | "Exchange" | "Weather" | "Scoreboard" | "Tracking" | "Places" | "Route" | "Offers";
export type Snapshot = { asOf: string; source?: string; fields: Record<string, unknown> };
export type LiveLookup = (subject: string, props: Record<string, unknown>, signal: AbortSignal) => Promise<Snapshot>;
export const SettingsFeed = createContext<Partial<Record<Feed, LiveLookup>> | undefined>(undefined);

function snapshot(kind: Feed, body: (p: Record<string, unknown>) => ReactNode) {
  return function SnapshotView({ props }: RenderProps) {
    const { live } = useContext(BlockContext);
    const lookup = useContext(SettingsFeed)?.[kind];
    const subject = [props.kind, props.title, props.place, props.home, props.away, props.base, props.target, props.date, props.party].map(words).filter(Boolean).join(" · ") ||
      entries(props.pins).map(p => words(p.title)).join(", ");
    return <SnapshotBody key={subject} subject={subject} props={props} lookup={lookup} live={live} />;
  };
  function SnapshotBody({ subject, props, lookup, live }: {
    subject: string; props: RenderProps["props"]; lookup: LiveLookup | undefined; live: boolean;
  }) {
    const [request, start] = useState<AbortController>();
    const [latest, set] = useState<{ subject: string; data: Snapshot }>();
    const [failed, fail] = useState(false);
    useEffect(() => () => request?.abort(), [request]);
    const data = latest?.subject === subject ? latest.data : undefined;
    const values = data ? { ...data.fields, source: data.source, asOf: data.asOf } : props;
    return <div className={group}>
      <div className={group}>{body(values)}</div>
      <div className={row}>
        <small>{failed ? windowText("moss.conversation.ui.refreshFailed") : ""}{windowText("moss.conversation.ui.snapshot")} {words(values.asOf) || windowText("moss.conversation.ui.timeUnknown")}</small>
        <Source url={values.source} />
        {lookup ?
          <button type="button" className={button} disabled={live || !!request} onClick={() => {
            const controller = new AbortController();
            start(controller);
            fail(false);
            Promise.resolve().then(() => lookup(subject, props, controller.signal)).then(result => {
              if (!controller.signal.aborted) set({ subject, data: result });
            }, () => { if (!controller.signal.aborted) fail(true); }).finally(() => {
              if (!controller.signal.aborted) start(undefined);
            });
          }}>{request ? windowText("moss.conversation.ui.refreshing") : windowText("moss.conversation.ui.refresh")}</button> :
          <Ask label={windowText("moss.conversation.ui.askForUpdate")} message={"Update the " + kind + " snapshot for " + subject + " from a public source, with the time and source. No booking or purchase."} />}
      </div>
    </div>;
  };
}

function Clock({ props }: RenderProps) {
  const instant = words(props.instant);
  const [now, set] = useState(Date.now);
  useEffect(() => {
    if (instant) return;
    const id = setInterval(() => set(Date.now()), 1000);
    return () => clearInterval(id);
  }, [instant]);
  const zones = texts(props.zones).slice(0, 12);
  return <div className="cl-code-grid">
    {zones.map((zone, i) => <Zone key={i} zone={zone} at={instant ? Date.parse(instant) : now} fixed={!!instant} />)}
  </div>;
}

function Zone({ zone, at, fixed }: { zone: string; at: number; fixed: boolean }) {
  const format = useMemo(() => {
    try {
      return new Intl.DateTimeFormat(windowLanguage(), { timeZone: zone, hour: "2-digit", minute: "2-digit", second: "2-digit", timeZoneName: "shortOffset", weekday: "short", day: "numeric", month: "short" });
    } catch { return; }
  }, [zone]);
  return <div className={group}>
    <strong>{zone.replaceAll("_"," ")}</strong>
    <time>{format && Number.isFinite(at) ? format.format(at) : windowText("moss.conversation.ui.timeUnavailable")}</time>
    {fixed && <small>{windowText("moss.conversation.ui.fixedTime")}</small>}
  </div>;
}

function Currency({ base, target, rate }: Record<string, unknown>) {
  const { live } = useContext(BlockContext);
  const [edit, change] = useState({ side: 0, raw: "1" });
  const n = Number(edit.raw.replace(",", "."));
  const valid = /^[-+]?(?:\d+[.,]?\d*|[.,]\d+)$/.test(edit.raw) && Number.isFinite(n);
  if (typeof rate !== "number" || !(rate > 0) || !Number.isFinite(rate)) return <>{windowText("moss.conversation.ui.rateUnavailable")}</>;
  const result = edit.side ? n/rate : n*rate;
  return <div className="cl-code-grid">
    {[base, target].map((unit, side) => <label key={side} className={group}>{words(unit)}
      <input className={input} inputMode="decimal" disabled={live} aria-invalid={side === edit.side && !!edit.raw && !valid}
        value={side === edit.side ? edit.raw : valid ? words(result) : ""} onChange={e => change({ side, raw: e.target.value })} />
    </label>)}
  </div>;
}

function Market({ title, prices }: Record<string, unknown>) {
  const [range, set] = useState(0);
  const [selection, select] = useState<number>();
  const { live } = useContext(BlockContext);
  const history = entries(prices).sort((a,b) => Number(a.x)-Number(b.x));
  const points = range ? history.slice(-range) : history;
  const index = Math.min(selection ?? points.length - 1, points.length - 1);
  return <>
    {history.length > 5 && <div className={row}>{[5, 0].map(n => <button key={n} type="button" className={button}
      aria-pressed={range === n} disabled={live} onClick={() => { set(n); select(undefined); }}>{n ? windowText("moss.conversation.ui.lastFive") : windowText("moss.conversation.ui.all")}</button>)}</div>}
    <Coordinates title={words(title)} series={[points.map(p => [Number(p.x), typeof p.y === "number" ? p.y : NaN])]}
      labels={points.map(p => words(p.label))} selected={index} select={select} yLabel={windowText("moss.conversation.dynamic.price")} />
  </>;
}

function Timeline({ items, order = false }: { items: unknown; order?: boolean }) {
  const rows = entries(items);
  if (order) rows.sort((a,b) => (Date.parse(words(a.when)) || 0) - (Date.parse(words(b.when)) || 0));
  return <div className="cl-code-list">
    {rows.map((r,i) => <div key={i} className={row}>
      <time>{words(r.when)}</time><strong>{words(r.status)}</strong><span>{words(r.detail)}</span>
    </div>)}
    {!rows.length && windowText("moss.conversation.ui.noUpdates")}
  </div>;
}

function Board(p: Record<string, unknown>) {
  const scores = typeof p.homeScore === "number" && typeof p.awayScore === "number";
  return <>
    <span className="cl-code-badge">{words(p.status)}</span>
    <div className="cl-code-grid">
      {[p.home,p.away].map((team,i) => <div key={i} className={group}>
        <strong>{words(team)}</strong>
        {scores && <span className="cl-conv-ui__stat-value">{words(i ? p.awayScore : p.homeScore)}</span>}
      </div>)}
    </div>
  </>;
}

function Places({ pins }: Record<string, unknown>) {
  const [index, select] = useState(0);
  const [zoom, set] = useState(1);
  const { live } = useContext(BlockContext);
  const all = entries(pins);
  const places = all.filter(p => typeof p.latitude === "number" && Math.abs(p.latitude) <= 90 && typeof p.longitude === "number" && Math.abs(p.longitude) <= 180);
  const selected = places[index] ?? places[0];
  if (!selected) return <>{windowText("moss.conversation.ui.coordinatesUnavailable")}</>;
  const lng = places.map(p => Number(p.longitude)), lat = places.map(p => Number(p.latitude));
  const midX = (Math.min(...lng) + Math.max(...lng))/2, midY = (Math.min(...lat) + Math.max(...lat))/2;
  const centerX = zoom === 1 ? midX : Number(selected.longitude);
  const centerY = zoom === 1 ? midY : Number(selected.latitude);
  const ratio = Math.cos(midY * Math.PI / 180);
  const scale = zoom / Math.max(.00001, (Math.max(...lng)-Math.min(...lng))*ratio/420, (Math.max(...lat)-Math.min(...lat))/150);
  return <>
    <div className={row}>
      <small>{windowText("moss.conversation.ui.northUpCoordinatesOnly")}</small>
      <button type="button" className={button} disabled={live || zoom >= 16} onClick={() => set(zoom*2)}>{windowText("moss.conversation.ui.zoomIn")}</button>
      <button type="button" className={button} disabled={live || zoom === 1} onClick={() => set(1)}>{windowText("moss.conversation.ui.fitAll")}</button>
    </div>
    <svg viewBox="0 0 500 210" className="cl-code-plot" role="img" aria-label={windowText("moss.conversation.ui.locationPins")}>
      {[1,2,3,4,5,6,7,8,9].map(n => <path key={n} stroke="currentColor" strokeOpacity=".12" d={"M"+50*n+" 0v210 M0 "+21*n+"h500"} />)}
      {places.map((p,i) => <g key={i} transform={"translate(" + (250 + (lng[i]!-centerX)*ratio*scale) + " " + (105 - (lat[i]!-centerY)*scale) + ")"}
        onClick={() => !live && select(i)}>
        <title>{words(p.title)}</title>
        <circle r={index === i ? 14 : 10} fill="currentColor" />
        <text y="4" textAnchor="middle" className="cl-code-pin">{i+1}</text>
      </g>)}
    </svg>
    <div className={row}>{places.map((p,i) => <button key={i} type="button" className={button} aria-pressed={index === i} disabled={live}
      onClick={() => select(i)}>{i+1} · {words(p.title)}</button>)}</div>
    <output>{words(selected.detail)} · {words(selected.latitude)}, {words(selected.longitude)} <Source url={selected.url} /></output>
    {places.length < all.length && <small>{windowText("moss.conversation.ui.missingCoordinates")} {all.filter(p => !places.includes(p)).map(p => words(p.title)).join(", ")}</small>}
  </>;
}

function Reservation(p: Record<string, unknown>) {
  const { live } = useContext(BlockContext);
  const [day, changeDay] = useState(words(p.date));
  const [party, changeParty] = useState(words(p.party));
  const [choice, choose] = useState("");
  const same = day === p.date && Number(party) === p.party;
  const slots = same ? entries(p.slots) : [];
  const selected = slots.find(s => s.title === choice);
  const valid = day && Number.isInteger(Number(party)) && Number(party) > 0;
  return <>
    <strong>{words(p.title)}</strong>
    <div className="cl-code-grid">
      <label>{windowText("moss.conversation.ui.date")}<input className={input} type="date" disabled={live} value={day} onChange={e => { changeDay(e.target.value); choose(""); }} /></label>
      <label>{windowText("moss.conversation.ui.guests")}<input className={input} type="number" min={1} disabled={live} value={party} onChange={e => { changeParty(e.target.value); choose(""); }} /></label>
    </div>
    {same ? <div className={row}>
      {!slots.length && windowText("moss.conversation.ui.noConfirmedTimes")}
      {slots.map((s, i) => <button key={i} type="button" className={button} disabled={live}
        aria-pressed={choice === s.title} onClick={() => choose(words(s.title))}>{words(s.title)}</button>)}
    </div> : <div className={row}>
      <Ask label={windowText("moss.conversation.ui.checkAvailability")} message={valid ? "Check public availability at " + words(p.title) + " on " + day + " for " + party + " guests. Do not book." : ""} />
    </div>}
    {choice && same && (selected ? <div className={row}>
      <output>{choice} · {words(selected.summary)}</output>
      <Source url={selected.url}>{windowText("moss.conversation.ui.reviewOnSite")}</Source>
      <small>{windowText("moss.conversation.ui.noReservationMade")}</small>
    </div> : <output>{windowText("moss.conversation.ui.thatTimeIsNoLongerListedChoose")}</output>)}
  </>;
}

export const connectedTools = {
  Reservation: snapshot("Reservation", p => <Reservation {...p} />),
  Clock, Pin: () => null, Reading: () => null,
  Exchange: snapshot("Exchange", p => <Currency {...p} />),
  Stock: snapshot("Stock", p => <Market {...p} />),
  Scoreboard: snapshot("Scoreboard", p => <Board {...p} />),
  Weather: snapshot("Weather", p => <><strong>{words(p.place)}</strong><span className="cl-conv-ui__stat-value">{words(p.now) || windowText("moss.conversation.ui.observationUnavailable")}</span><Timeline items={p.forecast} /></>),
  Tracking: snapshot("Tracking", p => <><strong>{words(p.title)}</strong><Timeline items={p.updates} order /></>),
  Places: snapshot("Places", p => <Places {...p} />),
  Route: snapshot("Route", p => <Explorer props={{ title: p.title, items: p.routes, mode: "grid" }} renderNode={() => null} />),
  Offers: snapshot("Offers", p => <><Explorer props={{ ...p, mode: p.kind === "flights" ? "carousel" : "list" }} renderNode={() => null} />
    <small>{windowText("moss.conversation.ui.checkCurrentAvailabilityAndTermsAtThe")}</small></>),
};
