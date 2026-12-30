import { shownText } from "@waifucave/moss-plugin-sdk/shift-jis";
import { useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { windowLanguage, MossIcon, openChannel, usePluginApi } from "@waifucave/moss-plugin-sdk/ui";
import type { EditProps } from "../../../vendor/craft/edit";
import type { ViewProps } from "../../../vendor/craft/view";
import { readFromPage } from "../../creative/client/large";
import { base, CHANNEL, decode, extension, type PageProps } from "../shared/files";
import { charts, comparisons, dataPage, emptyPage, fromBytes, fromText, numeric, query, refreshed, sources, whetherBehind, type DataPage, type Source } from "../shared/data";
import { L } from "../locales/words";
import { Open, Preview, usePage, type Props } from "./page";

const format = { ext: "datapage", get title() { return L.data; }, get untitled() { return L.unnamed; }, empty: emptyPage, parse: dataPage };
const digits = new Map<string, Intl.NumberFormat>();
function number(v: number | null) {
  if (v === null) return "—";
  const lang = windowLanguage();
  if (!digits.has(lang)) digits.set(lang, new Intl.NumberFormat(lang, { maximumFractionDigits: 3 }));
  return digits.get(lang)!.format(v);
}
const PAGE = 50;

export function DataPanel({ props }: { props?: PageProps }) { return <Editor {...props} />; }
export function DataEdit({ props }: { props: EditProps }) { return <Editor key={props.id} edit={props} />; }
export function DataOpen({ props }: { props: { path: string } }) { return <Open path={props.path} kind="datapage" title={L.data} />; }
export function DataView({ props }: { props: ViewProps }) {
  if (["csv", "json"].includes(extension(props.name))) {
    return <Preview key={props.id} props={props} parse={bytes => shownText(bytes)}>{text => {
      try { return <Report d={fromText({ name: props.name }, String(text))} />; }
      catch { return <pre>{String(text)}</pre>; }
    }}</Preview>;
  }
  return <Preview key={props.id} props={props}>{v => <Report d={dataPage(v)} />}</Preview>;
}

function Editor(props: Props) {
  const api = usePluginApi();
  const [input, paste] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  // A native pick's grant stays only in this frame. A project tree path can travel with the page.
  const picks = useRef(new WeakMap<Source, string>());
  const load = async (path: string, name: string, bytes: Uint8Array, table?: string) => {
    const source: Source = { name, ...(!path.startsWith("grant:") ? { path } : {}) };
    let next: DataPage;
    if (["json", "csv"].includes(extension(name))) next = fromBytes(source, bytes);
    else {
      await api.host.call("hello", {});
      const ch = await openChannel(api, CHANNEL, { kind: "table" });
      try {
        const response = await ch.request({ op: "table", name, table }, bytes);
        next = dataPage(decode(response.bytes!));
        next.source = { ...next.source, ...source };
        next = await whetherBehind(next, p => page.files().stat(p));
      } finally { void ch.close(); }
    }
    if (next.source && !source.path) picks.current.set(next.source, path);
    return next;
  };
  const page = usePage({ ...format, fromSource: (path, bytes) => load(path, base(path), bytes) }, props);
  const d = page.value;
  const read = (again = false, table?: string) => page.run(L.rereading, async () => {
    const files = page.files();
    let path = again && d.source ? d.source.path ?? picks.current.get(d.source) : undefined;
    let name = d.source?.name;
    if (!path) {
      if (!files.pickOpen) throw new Error(L.picker);
      const pick = await files.pickOpen({ filters: [{ name: L.sourceTypes, extensions: sources }] });
      if ("cancelled" in pick || !pick.grants[0]) return false;
      const g = pick.grants[0];
      if (again && name && name !== g.name) throw new Error(L.sourceAgain);
      name = g.name; path = g.token;
    }
    const next = await load(path, name ?? base(path), await readFromPage(files, path), table ?? (again ? d.source?.table : undefined));
    page.commit(again ? refreshed(d, next) : next);
    return true;
  });
  const use = () => {
    try {
      const text = field.current!.value;
      const next = fromText({ name: /^\s*(?:\[|\{)/.test(text) ? "table.json" : "table.csv" }, text);
      page.commit({ ...next, source: undefined });
      paste(false);
    } catch (e) { page.fail(e); }
  };
  const key = (e: KeyboardEvent) => {
    if (!e.metaKey && !e.ctrlKey) return;
    if (e.key.toLowerCase() === "s") void page.save(e.shiftKey && !props.edit);
    else if (e.key.toLowerCase() === "z" && !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)) page.history(e.shiftKey);
    else return;
    e.preventDefault(); e.stopPropagation();
  };
  return <div className="work-page dp" data-datapage="" data-kept={page.held} onKeyDown={key}>
    {page.top([{ id: "change", label: L.change, run: () => read() }, { id: "paste", label: L.enter, run: () => paste(true) }])}
    {input ? <div className="dp-empty">
      <textarea ref={field} autoFocus aria-label={L.paste} placeholder={L.paste} onKeyDown={e => { if (e.key === "Escape") paste(false); }} />
      <div><button onClick={() => paste(false)}>{L.cancel}</button> <button className="dp-primary" onClick={use}>{L.use}</button></div>
    </div> : !d.columns.length ? <div className="dp-empty">
      <MossIcon name="chart" size={38} />
      <button className="dp-primary" disabled={!!page.busy} onClick={() => void read()}>{L.chooseFile}</button>
      <span>{L.sourceTypes}</span>
      <button onClick={() => paste(true)}>{L.enter}</button>
    </div> : <Report d={d} commit={page.commit} busy={!!page.busy} read={t => void read(true, t)} />}
    {page.offer}
  </div>;
}

interface ReportProps { d: DataPage; commit?(d: DataPage): void; busy?: boolean; read?(table?: string): void }
/** Let a long column name wrap while keeping a native selector for mouse, keyboard and accessibility. */
function Column({ label, value, options, onChange }: { label: string; value: string; options: ReactNode; onChange(value: string): void }) {
  return <div className="dp-column">
    <span aria-hidden="true">{value || L.count}</span><MossIcon name="chevron-down" size={14} />
    <select aria-label={label} title={label} value={value} onChange={e => onChange(e.target.value)}>{options}</select>
  </div>;
}
function Report({ d, commit, read, busy }: ReportProps) {
  const { rows, count, sum, average, groups } = useMemo(() => query(d), [d]);
  const numbers = useMemo(() => d.columns.map((_, n) => d.rows.some(row => numeric(row[n]) !== undefined)
    && d.rows.every(row => row[n] == null || row[n] === "" || numeric(row[n]) !== undefined)), [d.rows, d.columns]);
  const [start, offset] = useState(0);
  const first = Math.min(start, Math.max(0, Math.floor((count - 1) / PAGE) * PAGE));
  const set = (patch: Partial<DataPage>) => { offset(0); commit?.({ ...d, ...patch }); };
  const cols = d.columns.map(col => <option key={col} value={col}>{col}</option>);
  const f = d.filter, sort = d.sort;
  const figures = d.measure ? [[L.rows, count], [L.total, sum], [L.average, average]] as const : [[L.rows, count], [L.groups, groups.length]] as const;
  const sortBy = (column: string) => set({ sort: sort?.column !== column ? { column } : sort.descending ? null : { column, descending: true } });
  return <div className="dp-report">
    <fieldset disabled={busy} className="dp-header">
      {d.source && <div className="dp-source">
        <span title={d.source.path ?? d.source.name}>{d.source.name}</span>
        {d.source.encoding && <span role="note">{L.asShiftJis}</span>}
        {d.source.behind && <span role="note">{d.source.behind === true ? L.behind : L.maybeBehind}</span>}
        {d.source.tables && <select disabled={!commit} aria-label={L.table} value={d.source.table} onChange={e => read?.(e.target.value)}>
          {d.source.tables.map(t => <option key={t}>{t}</option>)}
        </select>}
        {read && <button title={L.refresh} aria-label={L.refresh} onClick={() => read()}><MossIcon name="refresh" size={16} /></button>}
      </div>}
      {commit ? <input className="dp-question" aria-label={L.question} placeholder={L.question} value={d.question ?? ""} onChange={e => set({ question: e.target.value })} /> : d.question && <h3>{d.question}</h3>}
      <dl>{figures.map(([title, n]) => <div key={title}><dt>{title}</dt><dd title={String(n ?? "")}>{number(n)}</dd></div>)}</dl>
      {commit && <div className="dp-line">
        <select aria-label={L.chart} value={d.chart ?? "none"} onChange={e => set({ chart: e.target.value as DataPage["chart"] })}>{charts.map(c => <option key={c} value={c}>{L.charts[c]}</option>)}</select>
        <Column label={L.labelBy} value={d.label ?? d.columns[0]!} options={cols} onChange={label => set({ label })} />
        <Column label={L.measure} value={d.measure ?? ""} options={<><option value="">{L.count}</option>{cols}</>} onChange={measure => set({ measure: measure || undefined })} />
      </div>}
      {d.chart && d.chart !== "none" && <Chart groups={groups} d={d} />}
      {commit && <div className="dp-line">
        <input type="search" placeholder={L.search} aria-label={L.search} value={d.search ?? ""} onChange={e => set({ search: e.target.value })} />
        <button aria-pressed={!!f} onClick={() => set({ filter: f ? null : { column: d.columns[0]!, op: "contains", value: "" } })}><MossIcon name="filter-lines" size={15} />{L.filter}</button>
      </div>}
      {commit && f && <div className="dp-line">
        <Column label={L.column} value={f.column} options={cols} onChange={column => set({ filter: { ...f, column } })} />
        <select aria-label={L.comparison} value={f.op} onChange={e => set({ filter: { ...f, op: e.target.value as typeof f.op } })}>{comparisons.map(op => <option key={op} value={op}>{L.comparisons[op]}</option>)}</select>
        <input aria-label={L.value} placeholder={L.value} value={f.value} onChange={e => set({ filter: { ...f, value: e.target.value } })} />
        <button aria-label={L.clear} onClick={() => set({ filter: null })}><MossIcon name="close" size={15} /></button>
      </div>}
    </fieldset>
    <div className="dp-table" role="region" aria-label={L.table} tabIndex={0}>
      <table><thead><tr>{d.columns.map((col, i) => <th key={col} data-number={numbers[i] || undefined} scope="col" aria-sort={sort?.column === col ? sort.descending ? "descending" : "ascending" : "none"}>
        {commit ? <button disabled={busy} aria-label={L.sort(col)} onClick={() => sortBy(col)}><span>{col}</span><MossIcon name={sort?.column === col ? sort.descending ? "arrow-down" : "arrow-up" : "chevrons-vertical"} size={14} /></button> : col}
      </th>)}</tr></thead>
      <tbody>{rows.slice(first, first + PAGE).map((row, i) => <tr key={i}>{row.map((v, j) => <td data-number={numbers[j] || undefined} key={j}>{String(v ?? "")}</td>)}</tr>)}</tbody></table>
      {!count && <p role="status">{L.noRows}</p>}
    </div>
    {count > PAGE && <div className="dp-nav">
      <button aria-label={L.before} disabled={!first} onClick={() => offset(first - PAGE)}><MossIcon name="chevron-left" size={16} /></button>
      <span>{L.showing(first + 1, Math.min(first + PAGE, count), count)}</span>
      <button aria-label={L.after} disabled={first + PAGE >= count} onClick={() => offset(first + PAGE)}><MossIcon name="chevron-right" size={16} /></button>
    </div>}
  </div>;
}

function Chart({ groups, d }: { groups: ReturnType<typeof query>["groups"]; d: DataPage }) {
  const [from, show] = useState(0);
  const start = from >= groups.length ? 0 : from;
  const visible = groups.slice(start, start + 8);
  if (!visible.length) return <p>{L.noNumbers}</p>;
  const amounts = visible.map(g => g.amount);
  const low = Math.min(0, ...amounts), high = Math.max(0, ...amounts);
  const y = (v: number) => 87 - 67 * (v - low) / (high - low || 1);
  const slot = 440 / visible.length, x = (n: number) => (n + .5) * slot;
  const width = Math.min(44, slot * .57);
  const name = (g: typeof visible[number]) => (g.label || L.blank) + " " + number(g.amount);
  return <div className="dp-chart">
    <svg viewBox="0 0 440 104" role="img" aria-label={[d.label, d.measure || L.count, ...visible.map(name)].join(", ")}>
      <path d={`M0 ${y(0)}H440`} stroke="currentColor" opacity=".24" />
      {d.chart === "line" && <polyline strokeWidth="2" fill="none" stroke="currentColor" points={visible.map((g, n) => [x(n), y(g.amount)].join(",")).join(" ")} />}
      {visible.map((g, i) => <g key={g.label} fill="currentColor" textAnchor="middle" fontSize="12">
        <title>{name(g)}</title>
        {d.chart === "bar" ? <rect x={x(i) - width / 2} width={width} rx={3} y={Math.min(y(0), y(g.amount))} height={Math.abs(y(0) - y(g.amount))} opacity=".82" /> :
          <circle cx={x(i)} cy={y(g.amount)} r="3.5" />}
        <text x={x(i)} y={y(g.amount) + (g.amount < 0 ? 13 : -7)}>{number(g.amount)}</text>
      </g>)}
    </svg>
    <div className="dp-labels" aria-hidden="true">{visible.map(g => <span key={g.label}>{g.label || L.blank}</span>)}</div>
    {groups.length > 8 && <div className="dp-nav">
      <button aria-label={L.before} disabled={!start} onClick={() => show(start - 8)}><MossIcon name="chevron-left" size={16} /></button>
      {L.showing(start + 1, start + visible.length, groups.length)}
      <button aria-label={L.after} disabled={start + 8 >= groups.length} onClick={() => show(start + 8)}><MossIcon name="chevron-right" size={16} /></button>
    </div>}
  </div>;
}
