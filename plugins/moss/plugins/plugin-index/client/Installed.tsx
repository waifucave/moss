import { chip } from "./chip";
// The Plugins page's front: what needs the person first, then their plugins, a few of them and the rest behind "Show all", narrowed by the
// search and by what a plugin brings. And one plugin opened: what it is, where it came from, what its OK lets it do, the tools it gives, its
// settings (a key only as saved or not, entered in the app's own key dialog), its sign-ins and its log. Removing it and
// signing out ask on a sealed card the core raises; the page says so.
import { GUIDE_WORDS, GuideSteps } from "@waifucave/moss-plugin-sdk/guide-steps";
import { hasToolGroups, toolGroupsHelp, PluginTools, TOOL_WORDS } from "@waifucave/moss-plugin-sdk/tool-groups";
import { useEffect, useState, type ReactNode } from "react";
import { HelpMark, useKept } from "@waifucave/moss-plugin-sdk/ui";
import { PageButton, PageHead, PageIconButton, PageRow, PageSearch } from "@waifucave/moss-plugin-sdk/page";
import type { MenuItem } from "@waifucave/moss-plugin-sdk/choice-menu";
import { moveAmong, Segments, WithMenu } from "./controls";
import { IconArrow, IconBack, IconMore, IconPlugin, IconSort, MossMark } from "./icons";
import { withCode, withoutTicks } from "./inline-code";
import { S } from "./strings";
import type { AddPart, DetailProps, DetailSetting, InstalledGroup, InstalledPlugin, InstalledProps, PluginSort, PopularPlugin } from "./types";

const GROUP_OF: Record<InstalledPlugin["state"], InstalledGroup> = {
  found: "attention", refused: "attention", invalid: "attention", stopped: "attention",
  running: "on", waiting: "on", off: "off",
};

/** The registry's reason for a plugin whose `platforms` leave this computer out ("Not for this environment: it supports …"). */
const NOT_HERE = "Not for this environment";

/** A state in words, with its reason when the reason says more ("Waiting for your OK: waiting for your OK" doesn't), and never the state's
 *  own word twice ("Stopped after three crashes", "Stopped: it crashed three times"). */
export function stateText(state: InstalledPlugin["state"], reason: string | undefined): string {
  const words = S.stateWords[state];
  const said = reason?.trim().replace(/^plugin (?=stopped\b)/i, "") ?? "";
  if (said === "" || said.toLowerCase() === words.toLowerCase()) return words;
  return said.toLowerCase().startsWith(words.toLowerCase()) ? said.charAt(0).toUpperCase() + said.slice(1) : `${words}: ${said}`;
}

/** The kinds the head row shows, by the label a plugin has for each (`contributionLabels`); the others are in the menu beside them. */
const KINDS = ["Tools", "Skills", "Theme"] as const;
/** What the plugins here bring, most common first: what the page can be narrowed to. */
export function kindsOf(plugins: readonly InstalledPlugin[]): string[] {
  const count = new Map<string, number>();
  for (const p of plugins) for (const l of p.labels ?? []) count.set(l, (count.get(l) ?? 0) + 1);
  return [...count].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0])).map(([l]) => l);
}
const SORTS: readonly PluginSort[] = ["mine", "name"];

/** The plugins that match a search (name or id, any case) and bring `kind`: those that need the person, and the rest, in order. */
export function arrange(plugins: readonly InstalledPlugin[], { query = "", kind, sort = "mine" }: { query?: string; kind?: string | undefined; sort?: PluginSort } = {}): { needs: InstalledPlugin[]; rest: InstalledPlugin[] } {
  const q = query.trim().toLowerCase();
  const hit = (p: InstalledPlugin) => (q === "" || p.name.toLowerCase().includes(q) || p.id.toLowerCase().includes(q) || p.children.some((c) => c.toLowerCase().includes(q)))
    && (kind === undefined || p.labels?.includes(kind) === true);
  const all = plugins.filter(hit).sort((a, b) => (sort === "mine" ? Number(a.bundled === true) - Number(b.bundled === true) : 0) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  return { needs: all.filter((p) => GROUP_OF[p.state] === "attention"), rest: all.filter((p) => GROUP_OF[p.state] !== "attention") };
}

/** A plugin's picture: its own (an image of its files), MOSS's mark for the app's tree, else the puzzle. */
export function PluginIcon({ icon }: { icon: InstalledPlugin["icon"] }) {
  // A picture that doesn't load (none to show, or not a picture the app serves) is the puzzle.
  const [failed, setFailed] = useState<string | undefined>(undefined);
  const url = icon !== undefined && icon !== "moss" ? icon.url : undefined;
  const mayFail = icon !== undefined && icon !== "moss" && icon.mayFail === true;
  return (
    <span className="cl-plugin-index__icon" data-sign={icon !== "moss" && (url === undefined || failed === url) ? "" : undefined}>
      {icon === "moss" ? <MossMark /> : url !== undefined && failed !== url ? <img src={url} alt="" {...(mayFail ? { onError: () => setFailed(url) } : {})} /> : <IconPlugin />}
    </span>
  );
}

/** The state as a badge, in the list groups' words. */
function StateBadge({ state }: { state: InstalledPlugin["state"] }) {
  const group = GROUP_OF[state];
  return (
    <span className="cl-plugin-index__badge" data-state={state} data-tone={group === "attention" ? "attention" : group === "on" ? "accent" : undefined}>
      {S.groups[group]}
    </span>
  );
}

/** What a plugin brings, as small labels (derived from its contributions by the plugin SDK's `contributionLabels`). */
function Labels({ labels, plain }: { labels: readonly string[] | undefined; /** In one quiet line, as a row has them. */ plain?: boolean }) {
  if (labels === undefined || labels.length === 0) return null;
  return (
    <span className={plain ? "cl-plugin-index__labels cl-plugin-index__line" : "cl-plugin-index__labels"} data-plain={plain || undefined} role="group" aria-label={S.brings}>
      {labels.map((l) => <span key={l} className="cl-plugin-index__label">{chip(l)}</span>)}
    </span>
  );
}

export const PART_WORDS: Readonly<Record<string, string>> = {
  "sidebar.app": "App page", main: "App page", "settings.section": "Settings section",
  status: "Status line", "pill.target": "Pill target", "bot.editor.section": "Editor section", mcpServers: "Tools", skills: "Skills",
  agents: "Agent", hooks: "Hooks", commands: "Commands", locales: "Translation", "app.surface": "App page", "app.background": "Background", panel: "Panel",
};
export function partWords(has: readonly string[]): string[] {
  return [...new Set(has.flatMap((k) => (PART_WORDS[k] !== undefined ? [PART_WORDS[k]!] : [])))];
}

/** The second switch of a plugin with a bot and parts beside it: only those parts, the bot kept. */
function AppPartsSwitch({ p, onChange }: { p: InstalledPlugin; onChange: ((on: boolean) => void) | undefined }) {
  if (p.appParts === undefined) return null;
  const label = S.appParts(p.appParts.bot ?? p.name);
  const words = partWords(p.appParts.has);
  return (
    <span className="cl-plugin-index__app-parts">
      <span className="cl-plugin-index__line">{label}{words.length > 0 ? S.appPartsHas(words.map(chip).join(", ")) : ""}</span>
      <button type="button" role="switch" aria-checked={p.appParts.enabled} aria-label={label} className="cl-plugin-index__switch" disabled={onChange === undefined || !p.enabled} onClick={() => onChange?.(!p.appParts!.enabled)}>
        <span className="cl-plugin-index__knob" />
      </button>
    </span>
  );
}

/** The row's one quiet line: what the plugin is waiting for or why it isn't there, or else what it brings. */
function RowLine({ p }: { p: InstalledPlugin }) {
  if (p.partlyRemoved) return <span className="cl-plugin-index__line" data-tone="attention" data-partly-removed="">{S.partlyRemoved}</span>;
  if (p.notYet) return <span className="cl-plugin-index__line" data-not-yet="">{S.notYet}</span>;
  if (p.state === "off" && p.reason !== undefined && p.reason.startsWith(NOT_HERE)) return <span className="cl-plugin-index__line" data-tone="attention" data-not-here="">{p.reason}</span>;
  if (GROUP_OF[p.state] === "attention" || p.state === "waiting") return <span className="cl-plugin-index__line" data-tone={p.state === "invalid" ? "danger" : "attention"} title={stateText(p.state, p.reason)}>{stateText(p.state, p.reason)}</span>;
  if (p.notYetParts !== undefined && p.notYetParts.length > 0) return <span className="cl-plugin-index__line" data-not-yet-parts="">{S.notYetPartsLine(p.notYetParts.length)}</span>;
  return p.labels !== undefined && p.labels.length > 0 ? <Labels labels={p.labels} plain /> : <span className="cl-plugin-index__line">{p.source}</span>;
}

function Row({ p, props }: { p: InstalledPlugin; props: InstalledProps }) {
  const { onSwitch, onAppParts, onRemove } = props;
  const chips = [p.bundled ? S.included : undefined, p.dev ? S.dev : undefined, p.state === "off" && !p.notYet ? S.stateWords.off : undefined].filter((c): c is string => c !== undefined);
  const items: MenuItem[] = [
    { id: "open", label: S.openButton, action: true, onPick: () => props.onOpen(p.id) },
    ...(onSwitch !== undefined && p.state !== "found" && p.state !== "invalid" && !p.notYet ? [{ id: "switch", label: p.enabled ? S.turnOff : S.turnOn, action: true, onPick: () => onSwitch(p.id, !p.enabled) }] : []),
    ...(onAppParts !== undefined && p.appParts !== undefined && p.enabled ? [{ id: "parts", label: S.appParts(p.appParts.bot ?? p.name), checked: p.appParts.enabled, onPick: () => onAppParts(p.id, !p.appParts!.enabled) }] : []),
  ];
  return (
    <li className="cl-plugin-index__result cl-plugin-index__plugin" data-state={p.state} data-plugin={p.id}>
      {/* The whole row opens it: the button lies over its picture and words, its menu beside them. */}
      <button type="button" className="cl-plugin-index__open" aria-label={S.open(p.name)} title={p.description === undefined ? undefined : withoutTicks(p.description)} onClick={() => props.onOpen(p.id)}>
        <PluginIcon icon={p.icon} />
        <span className="cl-plugin-index__text">
          <span className="cl-plugin-index__name">{p.name}</span>
          <span className="cl-plugin-index__under">
            {chips.map((c) => <span key={c} className="cl-plugin-index__chip">{c}</span>)}
            <RowLine p={p} />
          </span>
        </span>
      </button>
      <WithMenu label={p.name} sections={[{ items }, ...(onRemove !== undefined && !p.notYet ? [{ items: [{ id: "remove", label: S.remove, action: true, danger: true, onPick: () => onRemove(p.id) }] }] : [])]}>
        {(opener) => <PageIconButton {...opener} label={S.more(p.name)} icon={<IconMore />} />}
      </WithMenu>
    </li>
  );
}

/** How many of the person's plugins stand on the page before "Show all"; one more than that is shown instead of the button. */
export const FEW = 4;
/** How many of the rest the line under them names. */
const NAMED = 3;

/** How many connectors stand under "Popular plugins" before its "Show all". */
export const FEW_POPULAR = 8;
/** What a connector is, by the label its plugin has. */
const CONNECTOR = "Tools";

/** Those a search finds, by name or by what they are for; none where the page is narrowed to another kind. */
export function popularFor(popular: readonly PopularPlugin[], query: string, kind: string | undefined): PopularPlugin[] {
  if (kind !== undefined && kind !== CONNECTOR) return [];
  const q = query.trim().toLowerCase();
  return popular.filter((c) => q === "" || c.name.toLowerCase().includes(q) || c.about.toLowerCase().includes(q));
}

/** A connector MOSS knows by itself: a tile with its first letter, or its server's own picture once it is connected, what it is for, its maker's address and the one next step. */
function Popular({ c, props }: { c: PopularPlugin; props: InstalledProps }) {
  const [failed, setFailed] = useState<string | undefined>(undefined);
  const plugin = c.plugin;
  const next = c.step === undefined || c.step === "asking" ? (
    <button type="button" className="cl-plugin-index__button" aria-label={S.connectName(c.name)} disabled={c.step === "asking" || props.onConnect === undefined} onClick={() => props.onConnect?.(c.id)}>{S.connect}</button>
  ) : c.step === "set-up" && plugin !== undefined ? (
    <button type="button" className="cl-plugin-index__button" aria-label={S.setUpName(c.name)} onClick={() => props.onOpen(plugin)}>{S.setUp}</button>
  ) : c.step === "sign-in" || c.step === "signing-in" ? (
    <button type="button" className={c.step === "sign-in" ? "cl-plugin-index__install" : "cl-plugin-index__button"} aria-label={S.signInName(c.name)} onClick={() => props.onSignIn?.(c.id)}>{S.signIn}</button>
  ) : plugin !== undefined && (
    <button type="button" className="cl-plugin-index__button" aria-label={S.open(c.name)} onClick={() => props.onOpen(plugin)}>{S.openButton}</button>
  );
  return (
    <li className="cl-plugin-index__known" data-connector={c.id} data-step={c.step}>
      {c.icon !== undefined && failed !== c.icon
        ? <span className="cl-plugin-index__letter" data-picture=""><img src={c.icon} alt="" onError={() => setFailed(c.icon)} /></span>
        : <span className="cl-plugin-index__letter" aria-hidden="true">{c.name.charAt(0).toUpperCase()}</span>}
      <span className="cl-plugin-index__text">
        <span className="cl-plugin-index__first">
          <span className="cl-plugin-index__name">{c.name}{c.limit !== undefined && <HelpMark text={c.limit} />}</span>
          {next}
        </span>
        {c.failed !== undefined
          ? <span className="cl-plugin-index__why" data-tone="danger" role="alert">{c.failed}</span>
          : <span className="cl-plugin-index__line cl-plugin-index__about" title={c.about}>{c.about}</span>}
        <span className="cl-plugin-index__under">
          {c.step === "ok" ? <span className="cl-plugin-index__line" data-tone="attention" role="status">{S.stateWords.found}</span>
            : c.step === "signing-in" ? <span className="cl-plugin-index__line" role="status">{S.signInRuns}</span>
            : <span className="cl-plugin-index__line">{c.site}</span>}
        </span>
      </span>
    </li>
  );
}

/** The head row's main button: where a plugin can come from. */
export function AddMenu({ onAdd }: { onAdd: (part: AddPart) => void }) {
  const item = (part: AddPart): MenuItem => ({ id: part, label: S.addFrom[part], action: true, onPick: () => onAdd(part) });
  return (
    <WithMenu label={S.addPlugin} sections={[{ items: [item("folder"), item("mcp"), item("npm"), item("index")] }, { items: [item("dev")] }]}>
      {(opener) => <PageButton {...opener} main menu>{S.add}</PageButton>}
    </WithMenu>
  );
}

export function Installed(props: InstalledProps) {
  const [picked, setPicked] = useKept<string>("plugins.kind", "");
  const kinds = kindsOf(props.plugins);
  // One that nothing here brings any more (its plugin was removed) narrows nothing.
  const kind = kinds.includes(picked) || (KINDS as readonly string[]).includes(picked) ? picked : undefined;
  const others = kinds.filter((k) => !(KINDS as readonly string[]).includes(k));
  const [sort, setSort] = useKept<PluginSort>("plugins.sort", "mine");
  const [all, setAll] = useKept<boolean>("plugins.all", false);
  const query = props.query.trim();
  const { needs, rest } = arrange(props.plugins, { query, kind, sort });
  const narrowed = query !== "" || kind !== undefined;
  const folds = !narrowed && rest.length > FEW + 1;
  const shown = folds && !all ? rest.slice(0, FEW) : rest;
  const hidden = rest.slice(shown.length);
  const [allPopular, setAllPopular] = useKept<boolean>("plugins.popular.all", false);
  const popular = popularFor(props.popular ?? [], query, kind);
  const popularFolds = !narrowed && popular.length > FEW_POPULAR;
  const list = (title: string, plugins: readonly InstalledPlugin[], end?: ReactNode, foot?: ReactNode) => plugins.length > 0 && (
    <section aria-label={title}>
      <div className="cl-plugin-index__section-head">
        <h2 className="cl-plugin-index__subhead">{title}</h2>
        {end}
      </div>
      <ul className="cl-plugin-index__results" aria-label={title}>
        {plugins.map((p) => <Row key={p.id} p={p} props={props} />)}
      </ul>
      {foot}
    </section>
  );
  return (
    <>
      <PageRow start={<PageSearch wide label={S.installedSearch} value={props.query} onChange={props.onQuery} />}>
        <Segments label={S.kindsLabel} options={[{ id: "", title: S.kindAll }, ...KINDS.map((id) => ({ id, title: S.kinds[id] }))]} on={kind ?? ""} onPick={setPicked} />
        <WithMenu label={S.sort} sections={[
          { items: SORTS.map((id) => ({ id, label: S.sorts[id], checked: sort === id, onPick: () => setSort(id) })) },
          ...(others.length > 0 ? [{ title: S.only, items: others.map((k) => ({ id: `kind:${k}`, label: k, checked: kind === k, onPick: () => setPicked(kind === k ? "" : k) })) }] : []),
        ]}>
          {(opener) => <PageIconButton {...opener} label={S.sort} aria-pressed={kind !== undefined && others.includes(kind)} icon={<IconSort />} />}
        </WithMenu>
        {props.onAdd && <AddMenu onAdd={props.onAdd} />}
      </PageRow>
      {props.status && (
        <p className="cl-plugin-index__status" data-tone={props.status.tone} role="status">
          {props.status.text}
        </p>
      )}
      {props.loading ? (
        <p className="cl-plugin-index__note" role="status">
          {S.loading}
        </p>
      ) : props.plugins.length === 0 ? (
        <p className="cl-plugin-index__note">{S.installedEmpty}</p>
      ) : needs.length + rest.length === 0 ? popular.length === 0 && (
        <p className="cl-plugin-index__note">{query !== "" ? S.installedNone(query) : S.kindNone(kind === undefined ? "" : (S.kinds as Record<string, string>)[kind] ?? kind)}</p>
      ) : (
        <>
          {list(S.groups.attention, needs)}
          {list(S.yours, shown, folds && (
            <button type="button" className="cl-plugin-index__show-all" aria-expanded={all} onClick={() => setAll((a) => !a)}>{all ? S.showFewer : S.showAll}{!all && <IconArrow />}</button>
          ), hidden.length > 0 && <p className="cl-plugin-index__rest">{S.andMore(hidden.slice(0, NAMED).map((p) => p.name), hidden.length - Math.min(NAMED, hidden.length))}</p>)}
        </>
      )}
      {!props.loading && popular.length > 0 && (
        <section aria-label={S.popular}>
          <div className="cl-plugin-index__section-head">
            <h2 className="cl-plugin-index__subhead">{S.popular}</h2>
            {popularFolds && (
              <button type="button" className="cl-plugin-index__more-popular" aria-label={allPopular ? S.showFewerPopular : S.showAllPopular} aria-expanded={allPopular} onClick={() => setAllPopular((a) => !a)}>{allPopular ? S.showFewer : S.showAll}{!allPopular && <IconArrow />}</button>
            )}
          </div>
          <ul className="cl-plugin-index__popular" aria-label={S.popular}>
            {(popularFolds && !allPopular ? popular.slice(0, FEW_POPULAR) : popular).map((c) => <Popular key={c.id} c={c} props={props} />)}
          </ul>
        </section>
      )}
    </>
  );
}

function Section({ title, help, children }: { title: string; /** What is useful but not needed: behind a question mark. */ help?: string; children: React.ReactNode }) {
  return (
    <section className="cl-plugin-index__section" aria-label={title}>
      <h2 className="cl-plugin-index__subhead">{title}{help !== undefined && <HelpMark text={help} />}</h2>
      {children}
    </section>
  );
}

/** A plain setting's control. A switch or a choice is saved on the user's click (a choice is a row of buttons in the page, never a native menu: its pick would not be a press in this page); text and a number on Save or Enter.
 *  What shows is what the core holds: after a save the page reads again, so a refused one goes back, with why on the
 *  page's status line (a card's no or failed yes too, by `plugin_card_note`). */
function SettingEditor({ s, onSetting }: { s: DetailSetting; onSetting: NonNullable<DetailProps["onSetting"]> }) {
  const c = s.control!;
  const held = c.kind === "number" ? (c.value === undefined ? "" : String(c.value)) : c.kind === "text" ? c.value : "";
  const [draft, setDraft] = useState(held);
  useEffect(() => setDraft(held), [held, s]);
  const asks = s.asks === true;
  if (c.kind === "switch") {
    return (
      <button type="button" role="switch" aria-checked={c.value} aria-label={s.title} className="cl-plugin-index__button" onClick={() => onSetting(s.key, !c.value, asks)}>
        {c.value ? S.settingOn : S.settingOff}
      </button>
    );
  }
  if (c.kind === "select") {
    return (
      <div className="cl-plugin-index__options" role="radiogroup" aria-label={s.title} onKeyDown={moveAmong}>
        {c.options.some((o) => o.value === c.value) ? null : (
          <button type="button" role="radio" aria-checked="true" disabled className="cl-plugin-index__option">{c.value}</button>
        )}
        {c.options.map((o) => (
          <button key={o.value} type="button" role="radio" aria-checked={o.value === c.value} className="cl-plugin-index__option" onClick={() => o.value !== c.value && onSetting(s.key, o.value, asks)}>
            {o.title}
          </button>
        ))}
      </div>
    );
  }
  const value = c.kind === "number" ? (draft.trim() === "" ? null : Number(draft)) : draft;
  const changed = draft !== held;
  return (
    <form className="cl-plugin-index__setting-edit" onSubmit={(e) => {
      e.preventDefault();
      if (changed) onSetting(s.key, value, asks);
    }}>
      <input
        className="cl-plugin-index__field"
        aria-label={s.title}
        spellCheck={false}
        {...(c.kind === "number" ? { type: "number", inputMode: "decimal" as const, ...(c.min !== undefined ? { min: c.min } : {}), ...(c.max !== undefined ? { max: c.max } : {}), step: "any" } : {})}
        {...(c.kind === "text" && c.color ? { placeholder: "#rrggbb" } : {})}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
      />
      <button type="submit" className="cl-plugin-index__button" disabled={!changed}>
        {S.settingSave}
      </button>
    </form>
  );
}

export function Detail(props: DetailProps) {
  const p = props.plugin;
  const on = p.state === "running" || p.state === "waiting";
  const grouped = p.notYet !== true && hasToolGroups(p.toolGroups, p.id);
  return (
    <div className="cl-plugin-index__detail" data-plugin={p.id}>
      <PageHead title={p.name} mark={<><PageIconButton label={S.back} icon={<IconBack />} onClick={props.onBack} /><PluginIcon icon={p.icon} /></>} actions={<StateBadge state={p.state} />} />
      <div className="cl-plugin-index__actions">
        <div className="cl-plugin-index__action-group">
          {
            // Not available in this build yet: no switch, no restart, pin or remove (the state line says why).
            p.state !== "found" && p.state !== "invalid" && !p.notYet && (
              <button type="button" className="cl-plugin-index__button" onClick={() => props.onSwitch(!p.enabled)}>
                {p.enabled ? S.turnOff : S.turnOn}
              </button>
            )
          }
          {
            // Off, it keeps its place and does nothing: the page is drawn again a moment after Turn off, and what stands beside it would move from
            // under a press on its way (one on Remove then reached neither button, or the one that deletes the plugin's data too).
            (on || p.state === "stopped" || (p.state === "off" && !p.notYet)) && (
              <button type="button" className="cl-plugin-index__button" disabled={p.state === "off"} onClick={props.onRestart}>
                {S.restart}
              </button>
            )
          }
          {p.updates && props.onPin && !p.notYet && (
            <button type="button" className="cl-plugin-index__button" onClick={() => props.onPin!(!p.pinned)}>
              {p.pinned ? S.letThrough : S.holdBack}
            </button>
          )}
        </div>
        {!p.notYet && !p.id.includes("/") && (
          <div className="cl-plugin-index__action-group" data-destructive="">
            <button type="button" className="cl-plugin-index__button" data-tone="danger" onClick={props.onRemove}>
              {S.remove}
            </button>
            {props.onRemoveWithData && (
              <button type="button" className="cl-plugin-index__button" data-tone="danger" onClick={props.onRemoveWithData}>
                {S.removeWithData}
              </button>
            )}
          </div>
        )}
      </div>
      <p className="cl-plugin-index__meta">{[p.id, p.version, p.source, p.pinned ? S.pinned : undefined].filter(Boolean).join(" · ")}</p>
      <Labels labels={p.labels} />
      <AppPartsSwitch p={p} onChange={props.onAppParts} />
      <p className="cl-plugin-index__intro">{p.provenance}</p>
      {p.okFrom !== undefined && <p className="cl-plugin-index__intro" data-ok-from="">{S.okdOn(p.okFrom)}</p>}
      {p.description && <p className="cl-plugin-index__intro">{withCode(p.description)}</p>}
      {p.partlyRemoved && <p className="cl-plugin-index__state-line" data-state={p.state} data-partly-removed="" role="status">{S.partlyRemoved}</p>}
      {p.notYet ? (
        <p className="cl-plugin-index__state-line" data-state={p.state} data-not-yet="" role="status">{S.notYet}</p>
      ) : (GROUP_OF[p.state] === "attention" || p.state === "waiting" || p.reason) && (
        <p className="cl-plugin-index__state-line" data-state={p.state} role="status">
          {stateText(p.state, p.reason)}
        </p>
      )}
      {p.notYetParts !== undefined && p.notYetParts.length > 0 && (
        <Section title={S.notYetParts}>
          <ul className="cl-plugin-index__facts" data-not-yet-parts="">
            {p.notYetParts.map((n) => <li key={n}>{n}</li>)}
          </ul>
        </Section>
      )}
      {props.status && (
        <p className="cl-plugin-index__status" data-tone={props.status.tone} role="status">
          {props.status.text}
        </p>
      )}

      {p.parts !== undefined && p.parts.some((c) => c.labels.length > 0) && (
        <Section title={S.parts}>
          <ul className="cl-plugin-index__facts" data-parts="">
            {p.parts.map((c) => <li key={c.name}>{c.name}<Labels labels={c.labels} /></li>)}
          </ul>
        </Section>
      )}

      <Section title={S.what}>
        {p.oks.length === 0 ? <p className="cl-plugin-index__note">{S.whatNone}</p> : (
          <ul className="cl-plugin-index__facts">
            {p.oks.map((o) => <li key={o}>{o}</li>)}
          </ul>
        )}
      </Section>

      {p.agents.length > 0 && (
        <Section title={S.agents}>
          <ul className="cl-plugin-index__facts">
            {p.agents.map((a) => <li key={a}>{S.agentLine(a)}</li>)}
          </ul>
        </Section>
      )}

      {p.notifies && props.onMute && !p.notYet && (
        <Section title={S.notifications}>
          <div className="cl-plugin-index__index cl-plugin-index__setting">
            <span className="cl-plugin-index__name">{p.muted ? S.muted : S.notMuted}</span>
            <button type="button" role="switch" aria-checked={!p.muted} aria-label={S.notificationsFor(p.name)} className="cl-plugin-index__button" onClick={() => props.onMute!(!p.muted)}>
              {p.muted ? S.unmute : S.mute}
            </button>
          </div>
        </Section>
      )}

      {!grouped && <Section title={S.tools}>
        {p.tools.length === 0 && p.servers.length === 0 ? <p className="cl-plugin-index__note">{S.toolsNone}</p> : (
          <>
            {p.tools.length > 0 && (
              <ul className="cl-plugin-index__facts" aria-label={S.tools}>
                {p.tools.map((t) => <li key={t} className="cl-plugin-index__tool">{t}</li>)}
              </ul>
            )}
            {p.servers.length > 0 && <p className="cl-plugin-index__note">{S.servers(p.servers.join(", "))}</p>}
          </>
        )}
      </Section>}

      {p.commandKeys !== undefined && p.commandKeys.length > 0 && (
        <Section title={S.keysTitle}>
          <ul className="cl-plugin-index__facts" aria-label={S.keysTitle}>
            {p.commandKeys.map((k) => (
              <li key={k.name} className="cl-plugin-index__tool" data-key-bound={k.bound ? "" : undefined}>
                <kbd>{k.key}</kbd> {k.name}: {k.note}
              </li>
            ))}
          </ul>
        </Section>
      )}

      {!p.notYet && p.adult === true && props.adultConfirmed === false && props.onConfirmAdult && (
        <Section title={S.adultTitle}>
          <div className="cl-plugin-index__index cl-plugin-index__setting" data-adult="">
            <span className="cl-plugin-index__name">{S.adultNeeds}</span>
            <button type="button" className="cl-plugin-index__button" onClick={props.onConfirmAdult}>
              {S.adultConfirm}
            </button>
          </div>
        </Section>
      )}

      {!p.notYet && p.grants !== undefined && props.onGrantRemove && (
        <Section title={S.grants}>
          <p className="cl-plugin-index__note">{S.grantsDetail}</p>
          {p.grants.length === 0 ? <p className="cl-plugin-index__note">{S.grantsNone}</p> : (
            <ul className="cl-plugin-index__indexes" aria-label={S.grants}>
              {p.grants.map((g) => (
                <li key={g.token} className="cl-plugin-index__index cl-plugin-index__setting" data-grant={g.token}>
                  <span className="cl-plugin-index__name">{g.path}</span>
                  <span className="cl-plugin-index__meta">{`${g.kind === "folder" ? S.grantFolder : S.grantFile}, ${g.access === "write" ? S.grantWrite : S.grantRead}`}</span>
                  <button type="button" className="cl-plugin-index__button" data-tone="danger" aria-label={S.grantTakeBackName(g.path)} onClick={() => props.onGrantRemove!(g.token)}>
                    {S.grantTakeBack}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Section>
      )}

      {p.guide !== undefined && (
        <Section title={GUIDE_WORDS.title}>
          <GuideSteps steps={p.guide} onOpen={props.onOpenLink} className="cl-plugin-index__facts" linkClassName="cl-plugin-index__link" />
        </Section>
      )}

      {!p.notYet && <Section title={S.settings}>
        {p.settings.length === 0 && p.place === undefined ? <p className="cl-plugin-index__note">{S.settingsNone}</p> : (
          <ul className="cl-plugin-index__indexes">
            {p.place !== undefined && props.onPlace && (
              <li className="cl-plugin-index__index cl-plugin-index__setting" data-place={p.place}>
                <span className="cl-plugin-index__name">{S.runsOn}</span>
                <SettingEditor
                  s={{ key: "place", title: S.runsOn, secret: false, control: { kind: "select", value: p.place, options: [{ value: "attached", title: S.runsAttached }, { value: "home", title: S.runsHome }] } }}
                  onSetting={(_key, value) => props.onPlace!(value as "attached" | "home")}
                />
                <span className="cl-plugin-index__setting-note">{S.runsOnDetail}</span>
              </li>
            )}
            {p.settings.map((s) => (
              <li key={s.key} className="cl-plugin-index__index cl-plugin-index__setting" data-setting={s.key}>
                <span className="cl-plugin-index__name">{s.title}</span>
                {s.secret ? (
                  <>
                    <span className="cl-plugin-index__meta">{s.set ? S.keySet : S.keyUnset}</span>
                    <button type="button" className="cl-plugin-index__button" onClick={() => props.onKey({ key: s.key })}>
                      {s.set ? S.keyReplace : S.keyEnter}
                    </button>
                  </>
                ) : s.control && props.onSetting ? (
                  <SettingEditor s={s} onSetting={props.onSetting} />
                ) : (
                  <span className="cl-plugin-index__meta">{s.value ?? ""}</span>
                )}
                {!s.secret && !s.control && <span className="cl-plugin-index__setting-note">{S.settingPerBot}</span>}
                {s.asks && s.control && props.onSetting && <span className="cl-plugin-index__setting-note">{S.settingAsks}</span>}
              </li>
            ))}
          </ul>
        )}
      </Section>}

      {!p.notYet && p.local !== undefined && (
        <Section title={S.localTitle}>
          <p className="cl-plugin-index__setting-note" data-local-server={p.local.running ? "running" : "stopped"}>{p.local.running ? S.localRunning(p.local.models) : S.localStopped}</p>
        </Section>
      )}

      {!p.notYet && p.signIns.length > 0 && (
        <Section title={S.signIns}>
          <ul className="cl-plugin-index__indexes">
            {p.signIns.map((a) => (
              <li key={a.index} className="cl-plugin-index__index" data-sign-in={a.index}>
                {a.name !== undefined && <span className="cl-plugin-index__name">{a.name}</span>}
                <span className={a.name === undefined ? "cl-plugin-index__name" : "cl-plugin-index__meta"}>{a.signedIn ? S.signedIn(a.account) : a.state === "refreshing" ? S.signInRuns : a.state === "expired" ? S.signInEnded : S.signedOut}</span>
                {a.signedIn ? (
                  <button type="button" className="cl-plugin-index__button" onClick={() => props.onSignOut(a.index)}>
                    {S.signOut}
                  </button>
                ) : (
                  <button type="button" className="cl-plugin-index__button" {...(a.name === undefined || a.method === "api-key" ? {} : { "aria-label": S.signInName(a.name) })} onClick={() => (a.method === "api-key" ? props.onKey({ index: a.index }) : props.onSignIn(a.index))}>
                    {a.method === "api-key" ? S.keyEnter : a.state === "expired" ? S.signInAgain : S.signIn}
                  </button>
                )}
              </li>
            ))}
          </ul>
        </Section>
      )}

      {/* After its settings and its sign-in: there may be many, and a connector's sign-in comes first. */}
      {grouped && (
        <Section title={TOOL_WORDS.title} help={toolGroupsHelp(p.toolGroups, p.id)}>
          <PluginTools view={p.toolGroups!} pluginId={p.id} onSet={props.onSetTools} onTakeBack={props.onTakeBackRule} />
        </Section>
      )}

      {!p.notYet && (
        <Section title={S.log}>
          {p.log.length === 0 ? <p className="cl-plugin-index__note">{S.logNone}</p> : <pre className="cl-plugin-index__log">{p.log.join("\n")}</pre>}
        </Section>
      )}
    </div>
  );
}
