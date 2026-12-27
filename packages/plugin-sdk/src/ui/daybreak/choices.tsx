import { kitText } from "../kit-text";
import { windowList } from "../strings";
import { MossIcon } from "../icons";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { modelEnds } from "../../session-words";
import { orderProviders, providerIdOf, type Orderable } from "@waifucave/moss-protocol/provider-order";

// Only installed entries are offered. The catalog order fills gaps in this short list. MOSS's own is there for somebody who has none of the others.
const preferred = ["moss-cloud", "codex-oauth", "anthropic", "opencode-go"];
export function recommendations<T extends Orderable>(rows: readonly T[]): T[] {
  const ordered = orderProviders(rows, "");
  const first = preferred.flatMap(id => ordered.filter(row => providerIdOf(row.id) === id));
  return [...new Set([...first, ...ordered])].slice(0, first.some(row => providerIdOf(row.id) === "moss-cloud") ? 4 : 3);
}

/** Only what a person can use is listed: a provider with a way in, a server on their computer, or one they have already. */
export function ProviderChoices<T extends Orderable>({ rows: all, added, renderRow, repair }: {
  rows: T[]; added(row: T): boolean; renderRow(row: T, alone: boolean): ReactNode; repair?: string;
}) {
  const [more, expand] = useState(false);
  const [query, search] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const rows = all.filter(r => r.auth.length > 0 || r.local !== undefined || added(r));
  const featured = recommendations(rows);
  const extra = rows.filter(r => added(r) && !featured.includes(r));
  const visible = more ? orderProviders(rows, query) : featured;
  useLayoutEffect(() => {
    if (repair) { expand(true); search(repair); }
  }, [repair]);
  useLayoutEffect(() => { if (more) input.current?.focus(); }, [more]);
  const close = () => { expand(false); search(""); requestAnimationFrame(() => trigger.current?.focus()); };
  return <div className="day-providers" onKeyDown={e => {
    if (more && e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); }
  }}>
    {more && <div className="day-search">
      <input type="search" autoComplete="off" ref={input} aria-label={kitText("moss.kit.setup.search")} placeholder={kitText("moss.kit.setup.search")} value={query} onChange={e => search(e.target.value)} />
      <button type="button" className="day-quiet" onClick={close}>{kitText("moss.kit.setup.close")}</button>
    </div>}
    <ul className="day-results" aria-label={kitText(more ? "moss.kit.setup.all" : "moss.kit.setup.suggested")}>
      {visible.map(r => renderRow(r, visible.length === 1))}
      {!visible.length && <li>{kitText("moss.kit.setup.noMatch")}</li>}
    </ul>
    {!more && extra.length > 0 && <small>{kitText("moss.kit.setup.added", { names: windowList(extra.map(r => r.name), extra.map(r => r.name).join(", ")) })}</small>}
    {!more && rows.length > featured.length && <button type="button" className="day-quiet" data-more-providers ref={trigger} onClick={() => expand(true)}>{kitText("moss.kit.setup.more")}</button>}
  </div>;
}

export interface GuideModel { id: string; title: string; provider: string; efforts?: string[]; defaultEffort?: string; endsOn?: string }
export function ModelChoice({ models, initial, initialEffort, scope, onPick }: {
  models: GuideModel[]; initial: string; initialEffort?: string; scope: "Bot" | "First session";
  onPick(model: string, effort?: string): void;
}) {
  const [id, choose] = useState(initial);
  const [effort, setEffort] = useState<string>();
  const [opened, open] = useState(false);
  const [advanced, reveal] = useState(false);
  const summary = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const model = models.find(m => m.id === id);
  const effortLabel = kitText(scope === "Bot" ? "moss.kit.setup.botEffort" : "moss.kit.setup.sessionEffort");
  const shown = effort ?? (id === initial ? initialEffort : undefined) ?? model?.defaultEffort;
  const groups = new Map<string, GuideModel[]>();
  if (opened) for (const m of models) {
    if (!groups.has(m.provider)) groups.set(m.provider, []);
    groups.get(m.provider)!.push(m);
  }
  useLayoutEffect(() => {
    if (opened) (list.current?.querySelector<HTMLButtonElement>('[aria-pressed=true]') ?? list.current?.querySelector("button"))?.focus();
  }, [opened]);
  const close = () => { open(false); summary.current?.focus(); };
  return <div className="day-model" onKeyDown={e => {
    if (opened && e.key === "Escape") { e.stopPropagation(); e.preventDefault(); close(); }
  }}>
    <button type="button" className="setup__chosen day-summary" ref={summary} aria-expanded={opened}
      data-setup-model-picker data-moss-model-picker data-setup-default={model?.id} data-moss-default={model?.id}
      onClick={() => { open(!opened); reveal(false); }}>
      {model ? <span><strong>{model.title}{shown && " · " + shown}</strong><span className="muted"> · {model.provider}</span></span> : kitText("moss.kit.setup.choose")}
      <MossIcon name={opened ? "chevron-up" : "chevron-down"} size={14} />
    </button>
    {opened && <div className="day-options" ref={list} aria-label={kitText("moss.kit.setup.models")} role="group">
      {[...groups].map(([provider, group]) => <section key={provider}>
        <h3>{provider}</h3>
        {group.map(row => <button key={row.id} type="button" data-guide-model={row.id} aria-pressed={id === row.id}
          onClick={() => {
            if (id !== row.id) { choose(row.id); setEffort(undefined); onPick(row.id); }
            close();
          }}>{row.title}{row.endsOn && ` · ${modelEnds(row.endsOn)}`}{id === row.id && <MossIcon name="check" size={16} />}</button>)}
      </section>)}
    </div>}
    {!opened && !!model?.efforts?.length && <>
      <button type="button" className="day-quiet" data-advanced aria-expanded={advanced} onClick={() => reveal(!advanced)}>{kitText("moss.kit.setup.advanced")}</button>
      {advanced && <div className="day-options" role="group" aria-label={effortLabel}>
        <h3>{effortLabel}</h3>
        {model.efforts.map(level => <button type="button" key={level} data-guide-effort={level} aria-pressed={shown === level}
          onClick={() => { setEffort(level); onPick(id, level); }}>{level}{shown === level && <MossIcon name="check" size={16} />}</button>)}
      </div>}
    </>}
  </div>;
}
