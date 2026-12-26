import { windowText } from "../../window-text";
import { useStateField } from "@openuidev/react-lang";
import { MossIcon } from "@waifucave/moss-plugin-sdk/ui";
import { useContext, useId, useState } from "react";
import { BlockContext, FieldLabel } from "../block-context";
import { useField, useNaming, words, type RenderProps } from "../components";
import { InlineText } from "../inline";
import { Ask, Carousel, CopyText, Source, button, entries, group, input, list, row, texts } from "./common";

function field(kind: string) {
  return function Field({ props }: RenderProps) {
    const { live } = useContext(BlockContext);
    const label = useContext(FieldLabel);
    const name = words(props.name);
    const naming = useNaming(name);
    const id = useId();
    const options = entries(props.options);
    const state = useStateField(name, props.value);
    const set = state.setValue as (v: unknown) => void;
    const value = words(state.value);
    const checked = state.value === true;
    useField(name, () => kind === "switch" ? (checked ? "Yes" : "No") :
      words(options.find(o => o.value === value)?.label) || value);
    if (kind === "switch") return <input {...naming} type="checkbox" role="switch" checked={checked} disabled={live} onChange={e => set(e.target.checked)} />;
    if (kind === "segments") return <div className="cl-code-segments" role="radiogroup"
      {...(label ? { "aria-labelledby": label.id + "-label" } : { "aria-label": name })}>
      {options.map((o, i) => <label key={i}>
        <input type="radio" name={id} disabled={live} checked={value === o.value} onChange={() => set(o.value)} />
        {words(o.label)}
      </label>)}
    </div>;
    return <>
      <input {...naming} className={input} type={kind} value={value} disabled={live} list={kind === "search" ? id : undefined} onChange={e => set(e.target.value)} />
      {kind === "search" && <datalist id={id}>{texts(props.suggestions).map((s, i) => <option key={i} value={s} />)}</datalist>}
    </>;
  };
}

function Checklist({ props }: RenderProps) {
  const { live } = useContext(BlockContext);
  const steps = texts(props.steps);
  const [done, set] = useState(() => new Set(texts(props.done)));
  const count = steps.filter(s => done.has(s)).length;
  if (!steps.length) return <>{windowText("moss.conversation.ui.noStepsYet")}</>;
  return <div className={group}>
    <div className={row}><progress value={count} max={steps.length} aria-label={windowText("moss.conversation.ui.progress")} /><output>{count} {windowText("moss.conversation.ui.of")} {steps.length}</output></div>
    {steps.map((s, i) => <label key={i} className={row}>
      <input type="checkbox" checked={done.has(s)} disabled={live} onChange={e => {
        const next = new Set(done);
        if (e.target.checked) next.add(s);
        else next.delete(s);
        set(next);
      }} />{s}
    </label>)}
  </div>;
}

function Draft({ props }: RenderProps) {
  const { live } = useContext(BlockContext);
  const [title, setTitle] = useState(words(props.title));
  const [to, setTo] = useState(words(props.recipient));
  const [body, setBody] = useState(words(props.body));
  const code = props.kind === "code";
  const email = props.kind === "email";
  const text = email ? "To: " + to + "\nSubject: " + title + "\n\n" + body : body;
  return <div className={group}>
    {email ? <>
      <input className={input} aria-label={windowText("moss.conversation.ui.to")} placeholder={windowText("moss.conversation.ui.to")} value={to} disabled={live} onChange={e => setTo(e.target.value)} />
      <input className={input} aria-label={windowText("moss.conversation.ui.subject")} placeholder={windowText("moss.conversation.ui.subject")} value={title} disabled={live} onChange={e => setTitle(e.target.value)} />
    </> : <strong>{title}</strong>}
    <textarea className={input} data-code={code || undefined} rows={Math.min(14, Math.max(4, body.split("\n").length))}
      aria-label={code ? windowText("moss.conversation.ui.code") : windowText("moss.conversation.ui.draft")} spellCheck={!code} disabled={live} value={body} onChange={e => setBody(e.target.value)} />
    <div className={row}>
      <CopyText text={text} />
      {code && <Ask label={windowText("moss.conversation.ui.askToRun")} message={body.trim() && "Run this code:\n" + body} />}
      {!email && <details><summary>{windowText("moss.conversation.ui.preview")}</summary>{code ? <pre>{body}</pre> : <InlineText text={body} />}</details>}
    </div>
  </div>;
}

export function Explorer({ props }: RenderProps) {
  const { live } = useContext(BlockContext);
  const [query, search] = useState("");
  const [category, filter] = useState("");
  const [choice, choose] = useState("");
  const items = entries(props.items);
  const groups = [...new Set(items.map(i => words(i.group)).filter(Boolean))];
  const shown = items.filter(i => (!category || category === i.group) &&
    [i.title, i.summary, i.detail].map(words).join(" ").toLowerCase().includes(query.trim().toLowerCase()));
  const grid = props.mode === "grid";
  const carousel = props.mode === "carousel";
  const results = shown.map(i => {
    const title = words(i.title);
    return <div key={title} className={group}>
      {grid ? <button type="button" className={button} aria-pressed={choice === title} disabled={live} onClick={() => choose(title)}>{title}</button> : <strong>{title}</strong>}
      <span>{words(i.summary)}</span>
      {!!i.detail && <details><summary>{windowText("moss.conversation.ui.details")}</summary><InlineText text={words(i.detail)} /></details>}
      <Source url={i.url} />
    </div>;
  });
  return <div className={group}>
    <strong>{words(props.title)}</strong>
    {!carousel && <div className={row}>
      <input className={input} type="search" aria-label={windowText("moss.conversation.ui.search")} placeholder={windowText("moss.conversation.ui.search")} value={query} disabled={live} onChange={e => search(e.target.value)} />
      {groups.length > 0 && <select className={input} aria-label={windowText("moss.conversation.ui.group")} value={category} disabled={live} onChange={e => filter(e.target.value)}>
        <option value="">{windowText("moss.conversation.ui.allGroups")}</option>{groups.map(g => <option key={g}>{g}</option>)}
      </select>}
    </div>}
    {!shown.length ? windowText("moss.conversation.ui.noMatches") : carousel ? <Carousel slides={results} /> : <div className={grid ? "cl-code-grid" : "cl-code-list"}>{results}</div>}
    {choice && <output>{windowText("moss.conversation.ui.selected")} {choice}</output>}
  </div>;
}

function DataTable({ props }: RenderProps) {
  const [query, search] = useState("");
  const [order, sort] = useState({ column: -1, sign: 1 });
  const { live } = useContext(BlockContext);
  const rows = list(props.rows).map(list).filter(r => texts(r).join(" ").toLowerCase().includes(query.trim().toLowerCase()));
  if (order.column >= 0) rows.sort((a, b) => {
    const x = a[order.column], y = b[order.column];
    if (x == null || y == null) return Number(x == null) - Number(y == null);
    return order.sign * (typeof x === "number" && typeof y === "number" ? x - y : words(x).localeCompare(words(y), undefined, { numeric: true }));
  });
  const headers = texts(props.headers);
  return <div className={group}>
    <input className={input} type="search" aria-label={windowText("moss.conversation.ui.filterRows")} placeholder={windowText("moss.conversation.ui.filterRows")} disabled={live} value={query} onChange={e => search(e.target.value)} />
    <div className="cl-conv-ui__table"><table>
      <thead><tr>{headers.map((h, i) => <th key={i} aria-sort={order.column !== i ? "none" : order.sign > 0 ? "ascending" : "descending"}>
        <button type="button" className={button} disabled={live} onClick={() => sort({ column: i, sign: order.column === i ? -order.sign : 1 })}>
          {h}{order.column === i && <> <MossIcon className="cl-code-direction" name={order.sign > 0 ? "arrow-up" : "arrow-down"} size={14} /></>}
        </button>
      </th>)}</tr></thead>
      <tbody>{rows.map((r, i) => <tr key={i}>{headers.map((_, j) => <td key={j}>{words(r[j]) || windowText("moss.conversation.ui.unavailable")}</td>)}</tr>)}</tbody>
    </table></div>
    {!rows.length && windowText("moss.conversation.ui.noMatches")}
  </div>;
}

export const localTools = {
  Toggle: field("switch"), DatePicker: field("date"), Segments: field("segments"), Suggest: field("search"),
  Badge: ({ props }: RenderProps) => <span className="cl-code-badge">{words(props.label)}</span>,
  Help: ({ props }: RenderProps) => <details><summary>{words(props.label)}</summary><InlineText text={words(props.detail)} /></details>,
  Copy: ({ props }: RenderProps) => <div className={group}><pre>{words(props.text)}</pre><CopyText text={words(props.text)} /></div>,
  Checklist, Draft, Explorer, DataTable, Item: () => null,
};
