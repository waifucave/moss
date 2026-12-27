import { kitText } from "../kit-text";
import en from "../locales/en.json" with { type: "json" };
import { MossIcon } from "../icons";
import { useLayoutEffect, useMemo, useState, type CSSProperties, type ReactNode } from "react";
import { SessionIdentity } from "../SessionIdentity";
import { COLORS, MOODS, SHAPES, SessionShard, ShardProvider, shardBot, type ShardDesign, type ShardMood } from "./index";

const swatches = [
  ["Gold", COLORS.accent], ["Rose", "#E76F81"], ["Mint", "#59B98C"],
  ["Ember", "#DF8353"], ["Orchid", "#BD78BE"], ["Lime", "#A5BB4E"],
] as const;
const row: CSSProperties = { display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6 };
const control: CSSProperties = {
  color: "inherit", background: "var(--moss-color-control)", border: 0, borderRadius: 9,
  padding: "8px 3px", font: "inherit", cursor: "pointer", minHeight: 34,
};
const action: CSSProperties = { ...control, padding: "9px 18px", borderRadius: 24,
  background: "var(--moss-color-text)", color: "var(--moss-color-surface)", fontWeight: 600 };
/** In Settings the creator is a page like its others: buttons of 28, headings of the page's own size. */
const small: CSSProperties = { ...control, minHeight: 28, padding: "0 12px", borderRadius: 7, background: "var(--moss-color-selected)" };
const main: CSSProperties = { ...small, background: "var(--moss-color-text)", color: "var(--moss-color-surface)" };
const heading: CSSProperties = { fontSize: 14, fontWeight: 600 };
const shardLabels = new Map<string, keyof typeof en.strings>();
for (const key of Object.keys(en.strings) as (keyof typeof en.strings)[]) {
  const value = en.strings[key];
  if (key.startsWith("moss.kit.shard.") && typeof value === "string") shardLabels.set(value, key);
}
function name(s: string): string {
  const text = s.charAt(0).toUpperCase() + s.slice(1);
  const key = shardLabels.get(text);
  return key ? kitText(key) : text;
}

function Choice({ label, selected, pick, children }: { label: string; selected: boolean; pick: () => void; children: ReactNode }) {
  return <button type="button" aria-label={label} aria-pressed={selected} onClick={pick}
    style={{ ...control, flex: "1 0 auto", display: "grid", justifyItems: "center", gap: 5,
      boxShadow: selected ? "inset 0 0 0 1.5px currentColor" : undefined }}>{children}</button>;
}

function Example({ title, agent, environment, state, block = false }: {
  title: string; agent: string; environment: string; state: "Working" | "Ready" | "Waiting"; block?: boolean;
}) {
  return <div style={{ ...row, padding: "5px 6px", border: block ? "1px solid var(--edge)" : undefined, borderRadius: 9 }}>
    <SessionIdentity backend={{ id: agent, name: agent }} variant={block ? "block" : "list"}
      title={<b>{title}</b>} detail={<small>{name(agent)} · {environment}</small>}
      mood={state === "Working" ? "working" : "idle"} attention={state === "Waiting" ? "needs-you" : undefined} />
    <small>{name(state)}</small>
  </div>;
}

function Places({ dark, mood }: { dark: boolean; mood: ShardMood }) {
  const [hover, setHover] = useState("");
  const surface = dark ? "#1e1d1b" : "#fcfaf6";
  const strip: CSSProperties = { ...row, gap: 9, background: dark ? "#302e2a" : "#f3f0ea", borderRadius: 9, padding: "5px 9px" };
  const place = (label: string, size: number, content: ReactNode) => (
    <div data-placement={label} onMouseEnter={() => setHover(label)} onMouseLeave={() => setHover("")}>
      <small style={{ display: "block", margin: "8px 0 3px" }}>{label}</small>
      <div style={strip}>
        <SessionShard size={size} mood={mood} calm={hover === label && size >= 20 ? undefined : true} />
        {content}
      </div>
    </div>
  );
  return <div data-tone={dark ? "dark" : "light"} style={{
    flex: "1 1 175px", minWidth: 0, padding: 12, borderRadius: 16, background: surface,
    color: dark ? "#faf7ef" : "#282520", border: "1px solid var(--edge)", "--edge": dark ? "#47443e" : "#e5e0d7",
    "--moss-shard-ring": surface, fontSize: 13, lineHeight: 1.25,
  } as CSSProperties}>
    <strong style={{ fontSize: 17 }}>{name(dark ? "Dark" : "Light")}</strong>
    {place(kitText("moss.kit.shard.Sessionheader"), 32, <span><b>Garden</b><br /><small>{name("Built-in")} · Studio</small></span>)}
    {place(kitText("moss.kit.shard.Sessionlist"), 20, <><b>{kitText("moss.kit.shard.Sessions")}</b><MossIcon name="plus" style={{ marginLeft: "auto" }} /></>)}
    <Example title="Garden" agent="Built-in" environment="Studio" state="Working" />
    <Example title="Field notes" agent="Local" environment="Laptop" state="Ready" />
    <Example title="First light" agent="Built-in" environment="Studio" state="Waiting" />
    {place(kitText("moss.kit.shard.Canvas"), 20, <b>{kitText("moss.kit.shard.Workspace")}</b>)}
    <Example title="Garden" agent="Built-in" environment="Studio" state="Working" block />
    {place(kitText("moss.kit.shard.Menubar"), 18, <span style={{ marginLeft: "auto" }}><MossIcon name="moon" size={14} />　9:41</span>)}
    {place(kitText("moss.kit.shard.Phoneheader"), 26, <><b>Garden</b><MossIcon name="plus" style={{ marginLeft: "auto" }} /></>)}
    {place(kitText("moss.kit.shard.Phonetabs"), 22, <span style={{ ...row, flex: 1, justifyContent: "space-around" }}><MossIcon name="list" /><MossIcon name="plus" /><MossIcon name="gear" /></span>)}
    {place(kitText("moss.kit.shard.Appswitcher"), 40, <b>MOSS Code</b>)}
  </div>;
}

/** A local draft. Hosts decide when to close and how to persist a successful edit. */
export function ShardCreator({ value, onSave, onCancel, saveLabel, guide }: {
  value: ShardDesign; onSave: (design: ShardDesign) => Promise<void>; onCancel: () => void; saveLabel?: string;
  guide?: { preview(design: ShardDesign, mood: ShardMood): void; actions(save: ReactNode): ReactNode };
}) {
  const [initial] = useState(value);
  const [draft, setDraft] = useState(value);
  const [recent, setRecent] = useState<ShardDesign[]>([]);
  const [mood, setMood] = useState<ShardMood>("idle");
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  useLayoutEffect(() => { guide?.preview(draft, mood); }, [guide, draft, mood]);
  const bot = shardBot(draft);
  const shapes = useMemo(() => SHAPES.map((shape) => ({ ...draft, shape })), [draft]);
  const choose = (next: ShardDesign) => {
    setRecent([draft, ...recent.filter((item) => item.seed !== next.seed)].slice(0, 5));
    setDraft(next);
  };
  const save = async () => {
    if (draft === initial && !saveLabel) { onCancel(); return; }
    setSaving(true);
    setFailed(false);
    try { await onSave(draft); }
    catch { setFailed(true); }
    finally { setSaving(false); }
  };
  const submit = <button type="button" disabled={saving} style={guide ? action : main} onClick={save}
    {...(guide ? { className: "moss-page__primary", "data-moss-welcome": "start" } : {})}>{saveLabel ?? (draft === initial ? name("Done") : name("Save"))}</button>;
  return <ShardProvider value={draft} paused={!!guide}>
    <fieldset disabled={saving} aria-label={kitText("moss.kit.shard.Shardcreator")} style={{ margin: 0, border: 0, padding: 0, minWidth: 0 }}>
      {guide ? guide.actions(submit) : <div style={{ ...row, marginBottom: 16 }}>
        <h2 style={{ ...heading, margin: "0 auto 0 0" }}>{kitText("moss.kit.shard.Yourshard")}</h2>
        <button type="button" style={small} onClick={onCancel}>{kitText("moss.kit.shard.Cancel")}</button>
        {submit}
      </div>}
      {failed && <p role="alert">{kitText("moss.kit.shard.Couldntsavethe")}</p>}
      <div style={{ ...row, gap: 24, alignItems: "start" }}>
        <div style={{ flex: guide ? "2 1 340px" : "1 1 320px", minWidth: 0, display: "grid", gap: 12 }}>
          {!guide && <div style={{ display: "grid", placeItems: "center", minHeight: 156 }}>
            <SessionShard size={132} mood={mood} label={kitText("moss.kit.shard.shardName", { mood: name(mood) === mood[0]!.toUpperCase() + mood.slice(1) ? mood : name(mood) })} />
          </div>}
          <div style={row}>{MOODS.map((m) =>
            <Choice key={m} label={name(m)} selected={mood === m} pick={() => setMood(m)}>{name(m)}</Choice>)}</div>
          <div style={{ ...row, marginBlock: 5 }}>
            <button type="button" style={{ ...(guide ? action : small), marginRight: "auto" }} onClick={() => choose({ seed: crypto.randomUUID() })}>{kitText("moss.kit.shard.Shuffle")}</button>
            {recent.length === 0 && <small>{kitText("moss.kit.shard.Recentshufflesappear")}</small>}
            {recent.map((item, i) => <button key={item.seed} type="button" style={{ ...control, display: "flex", padding: 4 }}
              aria-label={kitText("moss.kit.shard.restore", { n: i + 1 })} onClick={() => choose(item)}>
              <ShardProvider value={item}><SessionShard size={28} calm /></ShardProvider>
            </button>)}
          </div>
          <b style={guide ? undefined : heading}>{kitText("moss.kit.shard.Shape")}</b>
          <div style={row}>{shapes.map((item) =>
            <Choice key={item.shape} label={name(item.shape)} selected={bot.shape === item.shape} pick={() => setDraft(item)}>
              <ShardProvider value={item}><SessionShard size={30} calm /></ShardProvider>{name(item.shape)}
            </Choice>)}</div>
          <b style={guide ? undefined : heading}>{kitText("moss.kit.shard.Pieces")}</b>
          <div style={row}>{([3, 4, 5] as const).map((pieces) =>
            <Choice key={pieces} label={String(pieces)} selected={bot.pieces.length === pieces} pick={() => setDraft({ ...draft, pieces })}>{pieces}</Choice>)}</div>
          <b style={guide ? undefined : heading}>{kitText("moss.kit.shard.Seamcolour")}</b>
          <div style={row}>{swatches.map(([label, seam]) =>
            <Choice key={label} label={name(label)} selected={bot.seam.toLowerCase() === seam.toLowerCase()} pick={() => setDraft({ ...draft, seam })}>
              <span style={{ background: seam, width: 22, height: 22, borderRadius: "50%" }} />
            </Choice>)}</div>
        </div>
        {guide ? <details style={{ width: "100%" }}>
          <summary>{kitText("moss.kit.shard.Previewinthe")}</summary>
          <div style={{ ...row, alignItems: "stretch", gap: 10 }}>
            <Places dark={false} mood={mood} /><Places dark mood={mood} />
          </div>
        </details> : <div style={{ ...row, alignItems: "stretch", flex: "1 1 400px", gap: 10 }}>
          <Places dark={false} mood={mood} /><Places dark mood={mood} />
        </div>}
      </div>
    </fieldset>
  </ShardProvider>;
}
