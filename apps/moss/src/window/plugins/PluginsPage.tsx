import { chip } from "../../../../../plugins/moss/plugins/plugin-index/client/chip";
import { Updates } from "../../../../../plugins/moss/plugins/plugin-index/client/Manage";
import { S } from "../../../../../plugins/moss/plugins/plugin-index/client/strings";
import type { DetailStatus, UpdateRow } from "../../../../../plugins/moss/plugins/plugin-index/client/types";
import { windowText } from "../window-text";
// The Plugins page (spec §6.10, §6.7, G10): the installed plugins and, for each tool, two separate settings side by side:
// whether bots have it at all (off / on demand / always on, the plugin's declared default marked) and what happens when a
// bot uses it (always allow / ask / always block). "Off" hides the tool; "Always block" leaves it in sight and refuses
// every use, and the page says so in words. A plugin is added from a file or a link; the engine raises its OK card, the
// router places it in this window and MOSS's sealed frame draws it: this page only starts the install.
//
// Every control calls the bridge straight from the person's click or Enter (main takes a change only right after a press).
// Nothing here is specific to one plugin.
import { UltraThinMaterial } from "@waifucave/moss-plugin-sdk/ui";
import { TOOL_WORDS } from "@waifucave/moss-plugin-sdk/tool-groups";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { toolChange } from "../../../../../plugins/moss/plugins/settings/client/door";
import { bridge } from "../bridge";
import type { PluginRow, ToolRow } from "../../shared/view";
import type { ToolAvailability } from "@waifucave/moss-protocol";

export const AVAILABILITY: readonly { value: ToolAvailability; label: string }[] = [
  { value: "off", get label() { return windowText("moss.bots.off"); } },
  { value: "on-demand", get label() { return windowText("moss.bots.onDemand"); } },
  { value: "always", get label() { return windowText("moss.bots.alwaysOn"); } },
];
export const PERMISSION: readonly { value: ToolRow["permission"]; label: string }[] = [
  { value: "allow", get label() { return windowText("moss.bots.alwaysAllow"); } },
  { value: "ask", get label() { return windowText("moss.bots.ask"); } },
  { value: "deny", get label() { return windowText("moss.bots.alwaysBlock"); } },
];

const PLACES: readonly { value: NonNullable<PluginRow["place"]>; label: string }[] = [
  { value: "attached", get label() { return windowText("moss.bots.runsAttached"); } },
  { value: "home", get label() { return windowText("moss.bots.runsHome"); } },
];

/** What MOSS shows of a plugin, said once for the page (MOSS can't tell a plugin's parts apart without its manifest). */
export const WHAT_MOSS_SHOWS = "Plugins add tools, models and voices to your bots. Some plugins also add windows or panels: those open in MOSS Code.";

type UpdateResult = {
  offered?: Omit<UpdateRow, "name" | "pinned">[];
  updated: { id: string; to: string }[];
  failed?: { id: string; why: string }[];
};

function PluginUpdates({ plugins, rev, reload }: { plugins: PluginRow[]; rev: number; reload(): void }) {
  const [updates, set] = useState<UpdateRow[]>([]);
  const [checking, busy] = useState(false);
  const [status, say] = useState<DetailStatus>();
  const sequence = useRef(0);
  const saving = useRef(false);
  const name = (id: string) => plugins.find(p => p.id === id)?.name ?? id;
  const failed = () => say({ tone: "danger", text: windowText("moss.bots.pluginUpdateFailed") });
  const check = async () => {
    const mine = ++sequence.current;
    busy(true);
    try {
      const result = await bridge().settingsCall?.("plugin.update", { list: true });
      if (mine !== sequence.current) return;
      if (!result?.ok) return failed();
      const offered = (result.value as UpdateResult).offered ?? [];
      set(offered.map(u => ({ ...u, name: name(u.id), pinned: /pinned|held back/i.test(u.why) })));
    } catch { if (mine === sequence.current) failed(); }
    finally { if (mine === sequence.current) busy(false); }
  };
  useEffect(() => { void check(); return () => { sequence.current++; }; }, [rev]);
  const change = async (id: string, pinned?: boolean) => {
    if (saving.current) return;
    saving.current = true;
    say(undefined);
    try {
      const result = pinned === undefined ? await bridge().settingsCall?.("plugin.update", { id })
        : await bridge().settingsCall?.("plugin.pin", { id, pinned });
      if (!result?.ok) return failed();
      if (pinned !== undefined) { await check(); return; }
      const r = result.value as UpdateResult;
      const error = r.failed?.find(u => u.id === id), offered = r.offered?.find(u => u.id === id);
      const done = r.updated.find(u => u.id === id);
      if (error) say({ tone: "danger", text: S.failed(error.why) });
      else if (offered) say({ tone: "info", text: /waiting for your yes/.test(offered.why) ? S.updateWaiting : offered.why });
      else if (done) {
        set(rows => rows.filter(u => u.id !== id));
        say({ tone: "info", text: S.updateApplied(name(id), done.to) });
        reload();
      } else await check();
    } catch { failed(); }
    finally { saving.current = false; }
  };
  return <section className="ma2-updates">
    <h2>{S.tabs.updates}</h2>
    <Updates updates={updates} checking={checking} onCheck={() => { say(undefined); void check(); }}
      onApply={id => void change(id)} onPin={(id, pinned) => void change(id, pinned)} {...(status ? { status } : {})} />
  </section>;
}

export function PluginsPage(props: { strip?: React.ReactNode; /** Moves when a setting or a plugin changed anywhere: the list is read again. */ rev?: number }) {
  const [plugins, setPlugins] = useState<PluginRow[] | "waiting" | undefined>(undefined);
  const [link, setLink] = useState("");
  const [note, setNote] = useState<{ ok: boolean; text: string } | undefined>(undefined);
  // A list that can't be read again stays as it is shown.
  const load = (): void => { void bridge().plugins().then((p) => setPlugins((now) => !("waiting" in p) ? p : Array.isArray(now) ? now : "waiting")); };
  // (The OK on a plugin's card comes after `addPlugin` has answered.)
  useEffect(load, [props.rev]);
  /** One is being added (an address can take a while to read): a second press is the same press. */
  const [adding, setAdding] = useState(false), busy = useRef(false);
  const add = async (from: { link: string } | { file: true } | { folder: true }): Promise<void> => {
    if (busy.current) return;
    busy.current = true;
    setAdding(true);
    setNote(undefined);
    try {
      const r = await bridge().addPlugin(from);
      setNote(r.ok ? { ok: true, text: windowText("moss.bots.dynamic.pluginConfirm") } : { ok: false, text: r.why });
      if (r.ok) { setLink(""); load(); }
    } finally {
      busy.current = false;
      setAdding(false);
    }
  };
  const onLinkKey = (e: KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === "Enter" && !e.nativeEvent.isComposing && e.keyCode !== 229 && link.trim() !== "") { e.preventDefault(); void add({ link: link.trim() }); }
  };
  /** The plugin whose change wasn't taken: it says so under its name. */
  const [failed, setFailed] = useState<string>();
  const changed = (of: string, ok: boolean): void => { setFailed(ok ? undefined : of); load(); };
  const availability = async (of: string, t: ToolRow, a: ToolAvailability): Promise<void> => {
    if (a !== t.availability) changed(of, await bridge().setAvailability(t.server, t.tool, a));
  };
  const permission = async (of: string, t: ToolRow, p: ToolRow["permission"]): Promise<void> => {
    if (p !== t.permission) changed(of, await bridge().setPermission(t.server, t.tool, p));
  };
  /** What one press changes in more than one tool, or takes back: Settings' own door, which main lets a change through right after a press alone. */
  const change = async (of: string, method: string, params: unknown): Promise<void> => changed(of, (await bridge().settingsCall?.(method, params))?.ok === true);
  return (
    <main className="page" data-col="conversation" data-page="plugins" aria-label={windowText("moss.bots.plugins")}>
      <UltraThinMaterial as="header" surface="bar" className="page__head"><h1>{windowText("moss.bots.plugins")}</h1></UltraThinMaterial>
      {props.strip}
      <div className="ma2-scroll"><div className="page__body ma2-body">
        <p className="ma2-lede" data-what-moss-shows>{windowText("moss.bots.toolsDescription")}</p>
        <section className="add">
          <h2>{windowText("moss.bots.addAPlugin")}</h2>
          <p className="muted">{windowText("moss.bots.toolsModelsVoicesOrSomethingThatShows")}</p>
          <div className="add__row">
            <input type="url" placeholder={windowText("moss.bots.pluginAddress")} value={link} onChange={(e) => setLink(e.target.value)} onKeyDown={onLinkKey} aria-label={windowText("moss.bots.aPluginSLink")} spellCheck={false} />
            <button type="button" className="text-button text-button--solid" disabled={adding || link.trim() === ""} onClick={() => void add({ link: link.trim() })}>{windowText("moss.bots.add")}</button>
            <button type="button" className="text-button" disabled={adding} onClick={() => void add({ folder: true })}>{windowText("moss.bots.fromAFolder")}</button>
            <button type="button" className="text-button" disabled={adding} onClick={() => void add({ file: true })}>{windowText("moss.bots.fromAFile")}</button>
          </div>
          {note !== undefined ? <p className={`add__note${note.ok ? "" : " ma2-why"}`} role="status">{note.text}</p> : null}
        </section>
        {Array.isArray(plugins) && bridge().settingsCall ? <PluginUpdates plugins={plugins} rev={props.rev ?? 0} reload={load} /> : null}
        <section className="ma2-legend" aria-label={windowText("moss.bots.whatTheTwoSettingsMean")}>
          <p><strong>{windowText("moss.bots.botsGetIt")}</strong> {windowText("moss.bots.decidesWhetherBotsSeeAToolAt")} <em>{windowText("moss.bots.off")}</em> {windowText("moss.bots.hidesAToolAndRefusesCallsTo")} <em>{windowText("moss.bots.onDemand")}</em> {windowText("moss.bots.letsBotsLookItUpWhenThey")} <em>{windowText("moss.bots.alwaysOn")}</em> {windowText("moss.bots.givesItToThemFromTheStart")} <span className="ma2-default-mark">{windowText("moss.bots.defaultOther")}</span>.</p>
          <p><strong>{windowText("moss.bots.whenABotUsesIt")}</strong> {windowText("moss.bots.decidesWhatHappensThen")} <em>{windowText("moss.bots.alwaysAllow")}</em> {windowText("moss.bots.runsAToolWithoutAsking")} <em>{windowText("moss.bots.ask")}</em> {windowText("moss.bots.followsYourEnvironmentSLevel")} <em>{windowText("moss.bots.alwaysBlock")}</em> {windowText("moss.bots.refusesEveryUseAndTheBotIs")}</p>
          <p>{windowText("moss.bots.aToolThatOnlyReadsMayRun")}</p>
          <p>{windowText("moss.bots.anAlwaysAllowedToolAlsoRunsIn")}</p>
        </section>
        {plugins === "waiting" ? <p className="muted">{windowText("moss.bots.loadingYourPlugins")}</p> : null}
        {Array.isArray(plugins) && plugins.length === 0 ? <p className="muted">{windowText("moss.bots.noPluginsYet")}</p> : null}
        {Array.isArray(plugins) ? plugins.map((p) => (
          <section key={p.id} className="plugin ma2-plugin" data-plugin={p.id}>
            <h2>{p.name}{!p.enabled ? <span className="chip chip--paused">{windowText("moss.bots.turnedOff")}</span> : null}</h2>
            {failed === p.id ? <p className="add__note ma2-why" role="alert">{windowText("moss.bots.theEngineDidnTTakeTheChange")}</p> : null}
            {p.labels?.length ? <div data-labels className="ma2-labels" aria-label={S.brings}>{p.labels.map(label => <span className="chip" key={label}>{chip(label)}</span>)}</div> : null}
            {p.place === undefined || !bridge().settingsCall ? null : (
              <div className="ma2-place">
                <span>{windowText("moss.bots.runsOn")}</span>
                <Choice label={windowText("moss.bots.named.runsOn", { name: p.name })} kind="place" value={p.place} options={PLACES} onPick={(place) => { if (place !== p.place) void change(p.id, "plugin.setPlace", { id: p.id, place }); }} />
              </div>
            )}
            {p.tools.length === 0 && !p.labels?.length && p.unconnected === undefined ? <p className="muted">{windowText("moss.bots.noToolsItsModelsVoicesOrParts")}</p> : null}
            {(p.unconnected ?? []).map((name) => <p key={name} className="muted" data-unconnected>{(p.services ?? []).length + (p.unconnected ?? []).length > 1 ? windowText("moss.bots.named.pluginParts", { name }) : windowText("moss.bots.its")} {windowText("moss.bots.toolsShowHereOnceItSConnected")}</p>)}
            {p.tools.length === 0 ? null : (
              <ul className="ma2-tools">
                <li className="ma2-tools__head" aria-hidden="true">
                  <span>{windowText("moss.bots.tool")}</span><span>{windowText("moss.bots.botsGetIt")}</span><span>{windowText("moss.bots.whenABotUsesIt")}</span>
                </li>
                {groupsOf(p).flatMap((g) => [
                  ...(g.title === undefined ? [] : [
                    <li key={`${g.server}/${g.title}`} className="ma2-tools__group" data-group={g.tools[0]!.readOnly ? "read-only" : "can-change"}>
                      <h3>{g.title}<span>{g.tools.length}</span></h3>
                      <Choice label={windowText("moss.bots.named.groupPermissions", { title: g.title })} kind="group" value={g.tools.every((t) => t.permission === g.tools[0]!.permission) ? g.tools[0]!.permission : undefined} options={PERMISSION}
                        onPick={(x) => void change(p.id, "tool.setPermission", toolChange(g.server, g.tools.map((t) => t.tool), x))} />
                    </li>,
                    ...(g.unmarked === undefined ? [] : [<li key={`${g.server}/unmarked`} className="ma2-tools__unmarked" data-unmarked>{TOOL_WORDS.unmarked(g.unmarked)}</li>]),
                  ]),
                  ...g.tools.map((t) => (
                  <li key={`${t.server}/${t.tool}`} className="ma2-tool" data-tool={t.tool} data-server={t.server}>
                    <span className="ma2-tool__name" title={t.title === undefined ? undefined : t.tool}>{t.title ?? t.tool}{t.isNew ? <span className="ma2-default-mark">{windowText("moss.bots.new")}</span> : null}</span>
                    <Choice
                      label={windowText("moss.bots.named.toolAvailability", { tool: t.tool })} kind="availability" value={t.availability} options={AVAILABILITY}
                      {...(t.declared !== undefined ? { declared: t.declared } : {})} onPick={(a) => void availability(p.id, t, a)}
                    />
                    <Choice label={windowText("moss.bots.named.toolPermission", { tool: t.tool })} kind="permission" value={t.permission} options={PERMISSION} onPick={(x) => void permission(p.id, t, x)} />
                    {(t.cardRules ?? []).map((r) => (
                      <span key={r.bot ?? ""} className="ma2-tool__rule">
                        {TOOL_WORDS.rule(r.bot === undefined ? TOOL_WORDS.codingSessions : r.botName, r.computers)}
                        <button type="button" className="text-button" aria-label={TOOL_WORDS.takeBackFor(r.bot === undefined ? TOOL_WORDS.codingSessions : r.botName, t.title ?? t.tool)} onClick={() => void change(p.id, "tool.takeBackRule", { server: t.server, tool: t.tool, ...(r.bot === undefined ? {} : { bot: r.bot }) })}>{TOOL_WORDS.takeBack}</button>
                      </span>
                    ))}
                  </li>
                  )),
                ])}
              </ul>
            )}
          </section>
        )) : null}
      </div></div>
    </main>
  );
}

/** A plugin's tools in the page's groups, server by server: "Read only" and "Can change things" as the engine marks them, each with its service's
 *  name before it where the plugin has several. An engine that marks none gives one list with no heading. */
export function groupsOf(p: PluginRow): { title: string | undefined; server: string; tools: ToolRow[]; /** The name of a connector that marks none of its tools: a line under its one group says so. */ unmarked?: string }[] {
  return [...new Set(p.tools.map((t) => t.server))].flatMap((server) => {
    const own = p.tools.filter((t) => t.server === server), service = p.services?.find((s) => s.server === server)?.name;
    if (!own.every((t) => t.readOnly !== undefined)) return [{ title: service, server, tools: own }];
    const said = (group: string) => (service === undefined ? group : `${service}: ${group.toLowerCase()}`);
    return [{ title: said(TOOL_WORDS.readOnly), server, tools: own.filter((t) => t.readOnly) }, { title: said(TOOL_WORDS.changes), server, tools: own.filter((t) => !t.readOnly), ...(p.unmarked?.includes(server) === true ? { unmarked: service ?? p.name } : {}) }].filter((g) => g.tools.length > 0);
  });
}

/** One setting as a row of choices (a radio group of buttons); the declared default, if any, carries a mark. */
function Choice<T extends string>(props: { label: string; kind: string; /** None where a group's tools differ. */ value: T | undefined; declared?: T; options: readonly { value: T; label: string }[]; onPick: (v: T) => void }) {
  return (
    <span className={`seg ma2-seg ma2-seg--${props.kind}`} role="radiogroup" aria-label={props.label} data-setting={props.kind}>
      {props.options.map((o) => {
        const on = props.value === o.value;
        const declared = props.declared === o.value;
        return (
          <button
            key={o.value} type="button" role="radio" aria-checked={on} data-value={o.value} {...(declared ? { "data-declared": "true" } : {})}
            className={`${on ? "is-on" : ""}${o.value === "deny" || o.value === "off" ? ` ma2-seg__${o.value}` : ""}`}
            title={declared ? windowText("moss.bots.named.declared", { label: o.label }) : o.label}
            onClick={() => props.onPick(o.value)}
          >
            {o.label}{declared ? <span className="ma2-default-mark" aria-label={windowText("moss.bots.thePluginSDefault")}>{windowText("moss.bots.defaultOther")}</span> : null}
          </button>
        );
      })}
    </span>
  );
}
