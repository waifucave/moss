import { kitText } from "../kit-text";
import { windowList } from "../strings";
// A connector's or a plugin's tools in two groups, "Read only" and "Can change things", each tool with Always allow, Ask and Always block, and one
// control for a whole group (the owner, 2026-12-25). One part for every page that shows them, in both apps: the connector's own page, its page in
// Settings, and Settings' Tools tab. Which group a tool stands in, and what it may do, is the engine's word (`tool.permissions`); nothing is worked
// out here. Its look: tool-groups.css, `--moss-*` tokens only.
import type { ReactNode } from "react";

export type ToolPermission = "allow" | "ask" | "deny";

export interface GroupedTool {
  name: string;
  title?: string;
  permission: ToolPermission;
  /** The server's own mark. Absent from an engine that doesn't say it: its tools stand in one list with no groups. */
  readOnly?: boolean;
  isNew?: boolean;
  /** What a card's "Always allow" kept, for one bot or (no bot) for the person's coding sessions. */
  cardRules: readonly ToolRule[];
}
export interface ToolRule { bot?: string; botName: string; computers: readonly string[] }

export const TOOL_WORDS = {
  get title() { return kitText("moss.kit.tool_words.title"); },
  get readOnly() { return kitText("moss.kit.tool_words.readOnly"); },
  get changes() { return kitText("moss.kit.tool_words.changes"); },
  get allow() { return kitText("moss.kit.tool_words.allow"); }, get ask() { return kitText("moss.kit.tool_words.ask"); }, get deny() { return kitText("moss.kit.tool_words.deny"); },
  get isNew() { return kitText("moss.kit.tool_words.isNew"); },
  get codingSessions() { return kitText("moss.kit.tool_words.codingSessions"); },
  /** A connector's page before it is connected. */
  get unconnected() { return kitText("moss.kit.tool_words.unconnected"); },
  /** Under the heading of a connector whose server marks none of its tools. */
  unmarked: (name: string) => kitText("moss.kit.tool_words.unmarked", { name }),
  get help() { return kitText("moss.kit.tool_words.help"); },
  /** A plugin that brings its own program: the level decides Ask, and no tool starts allowed. */
  get ownHelp() { return kitText("moss.kit.tool_words.ownHelp"); },
  groupFor: (group: string, name: string) => kitText("moss.kit.tool_words.groupFor", { group, name }),
  toolFor: (tool: string) => kitText("moss.kit.tool_words.toolFor", { tool }),
  rule: (who: string, computers: readonly string[]) => computers.length === 0 ? kitText("moss.kit.tool_words.rule", { who })
    : kitText("moss.kit.tool_words.ruleOn", { who, places: windowList(computers, computers.join(", ")) }),
  get takeBack() { return kitText("moss.kit.tool_words.takeBack"); },
  takeBackFor: (who: string, tool: string) => kitText(who.endsWith("s") ? "moss.kit.tool_words.revokePlural" : "moss.kit.tool_words.revoke", { who, tool }),
} as const;

const VALUES = ["allow", "ask", "deny"] as const;

/** The three choices side by side; none is on where a group's tools differ. */
export function PermissionChoice({ label, value, onPick }: { label: string; value: ToolPermission | undefined; onPick?: ((v: ToolPermission) => void) | undefined }) {
  return (
    <span className="cl-tools__choice" role="radiogroup" aria-label={label} data-setting="permission" data-mixed={value === undefined ? "" : undefined}>
      {VALUES.map((v) => (
        <button key={v} type="button" role="radio" aria-checked={value === v} data-value={v} disabled={onPick === undefined} onClick={() => { if (v !== value) onPick?.(v); }}>{TOOL_WORDS[v]}</button>
      ))}
    </span>
  );
}

const shared = (tools: readonly GroupedTool[]): ToolPermission | undefined => (tools.every((t) => t.permission === tools[0]!.permission) ? tools[0]!.permission : undefined);

export interface ToolGroupsProps {
  /** The connector's or plugin's name, for what a screen reader says of each control. */
  name: string;
  tools: readonly GroupedTool[];
  /** Its server says of none of them whether it only reads: a line says why they all stand in one group. */
  unmarked?: boolean | undefined;
  /** One tool, or each tool of a group. */
  onSet?: ((tools: readonly string[], permission: ToolPermission) => void) | undefined;
  onTakeBack?: ((tool: string, bot: string | undefined) => void) | undefined;
  /** Another control before a tool's (whether bots are offered it). */
  before?: (tool: GroupedTool) => ReactNode;
  /** After a tool's name: a question mark with what is useful to know of it. */
  mark?: (tool: GroupedTool) => ReactNode;
}

export function ToolGroups({ name, tools, unmarked, onSet, onTakeBack, before, mark }: ToolGroupsProps) {
  const marked = tools.every((t) => t.readOnly !== undefined);
  const groups = marked
    ? [{ id: "read-only", title: TOOL_WORDS.readOnly, tools: tools.filter((t) => t.readOnly) }, { id: "can-change", title: TOOL_WORDS.changes, tools: tools.filter((t) => !t.readOnly) }]
    : [{ id: "all", title: undefined, tools }];
  return (
    <div className="cl-tools">
      {groups.filter((g) => g.tools.length > 0).map((g) => (
        <section key={g.id} className="cl-tools__group" data-group={g.id} aria-label={g.title ?? name}>
          {g.title !== undefined && (
            <div className="cl-tools__head">
              <h4 className="cl-tools__title">{g.title} <span className="cl-tools__count">{g.tools.length}</span></h4>
              <PermissionChoice label={TOOL_WORDS.groupFor(g.title, name)} value={shared(g.tools)} onPick={onSet && ((v) => onSet(g.tools.map((t) => t.name), v))} />
            </div>
          )}
          {unmarked === true && g.id === "can-change" && <p className="cl-tools__unmarked">{TOOL_WORDS.unmarked(name)}</p>}
          <ul className="cl-tools__list">
            {g.tools.map((t) => (
              <li key={t.name} className="cl-tools__tool" data-tool={t.name}>
                <span className="cl-tools__name" title={t.title === undefined || t.title === t.name ? undefined : t.name}>
                  <span>{t.title ?? t.name}</span>
                  {mark?.(t)}
                  {t.isNew === true && <span className="cl-tools__new">{TOOL_WORDS.isNew}</span>}
                </span>
                <span className="cl-tools__controls">
                  {before?.(t)}
                  <PermissionChoice label={TOOL_WORDS.toolFor(t.title ?? t.name)} value={t.permission} onPick={onSet && ((v) => onSet([t.name], v))} />
                </span>
                {t.cardRules.map((r) => (
                  <span key={r.bot ?? ""} className="cl-tools__rule">
                    {TOOL_WORDS.rule(r.bot === undefined ? TOOL_WORDS.codingSessions : r.botName, r.computers)}
                    {onTakeBack !== undefined && (
                      <button type="button" className="cl-tools__take-back" aria-label={TOOL_WORDS.takeBackFor(r.bot === undefined ? TOOL_WORDS.codingSessions : r.botName, t.title ?? t.name)} onClick={() => onTakeBack(t.name, r.bot)}>{TOOL_WORDS.takeBack}</button>
                    )}
                  </span>
                ))}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

/** What `tool.permissions` says, with each kept rule's bot named. */
export interface ToolsOfPlugins {
  plugins: readonly { pluginId: string; name: string; server: string; connector?: boolean; unmarked?: boolean; tools: readonly GroupedTool[] }[];
  /** The connectors that list no tools yet. */
  unconnected?: readonly { pluginId: string; name: string }[];
}

/** Whether a plugin has a tools part of its own to show: its tools, or the line of a connector that isn't connected yet. */
export const hasToolGroups = (view: ToolsOfPlugins | undefined, pluginId: string): boolean =>
  view !== undefined && (view.plugins.some((p) => p.pluginId === pluginId) || view.unconnected?.some((p) => p.pluginId === pluginId) === true);

/** What stands behind the question mark of that part: a connector's tools have a rule of their own. */
export const toolGroupsHelp = (view: ToolsOfPlugins | undefined, pluginId: string): string =>
  view?.plugins.some((p) => p.pluginId === pluginId && p.connector !== true) === true ? TOOL_WORDS.ownHelp : TOOL_WORDS.help;

/** The tools part of one connector's or plugin's own page: its groups, service by service where it has several, and the line of what isn't connected. */
export function PluginTools({ view, pluginId, onSet, onTakeBack }: {
  view: ToolsOfPlugins; pluginId: string;
  onSet?: ((server: string, tools: readonly string[], permission: ToolPermission) => void) | undefined;
  onTakeBack?: ((server: string, tool: string, bot: string | undefined) => void) | undefined;
}) {
  const servers = view.plugins.filter((p) => p.pluginId === pluginId);
  const waiting = view.unconnected?.filter((p) => p.pluginId === pluginId) ?? [];
  const several = servers.length + waiting.length > 1;
  return (
    <>
      {servers.map((p) => (
        <section key={p.server} className="cl-tools__service" aria-label={p.name}>
          {several && <h3 className="cl-tools__service-name">{p.name}</h3>}
          <ToolGroups name={p.name} tools={p.tools} unmarked={p.unmarked} onSet={onSet && ((tools, v) => onSet(p.server, tools, v))} onTakeBack={onTakeBack && ((tool, bot) => onTakeBack(p.server, tool, bot))} />
        </section>
      ))}
      {waiting.map((p) => (
        <section key={p.name} className="cl-tools__service" aria-label={p.name} data-unconnected="">
          {several && <h3 className="cl-tools__service-name">{p.name}</h3>}
          <p className="cl-tools__waiting">{TOOL_WORDS.unconnected}</p>
        </section>
      ))}
    </>
  );
}
