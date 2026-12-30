import { windowText } from "./window-text";
// Settings' one way to the engine for what the pages draw from the settings list and its neighbours: the same calls in both apps,
// over each app's own gate (MOSS Code: apps/desktop/src/main/ui/tree-calls.ts; MOSS: apps/moss/src/main/settings-calls.ts), which
// takes a change only right after the person's press. Nothing is kept here: a change goes to the engine and the list is read again.
import { guideSteps, type GuideStep } from "@waifucave/moss-plugin-sdk/guide-steps";
import { label } from "./listed-words";
import { plain } from "./local";
import { S } from "./strings";
import type { PluginState, SettingsPlugin, ToolPermission, ToolsView } from "./types";

/** `tool.permissions`' answer, as the pages draw it: a kept rule names its bot by its name. */
export interface ToolsAnswer { plugins: (Omit<ToolsView["plugins"][number], "tools"> & { tools: (Omit<ToolsView["plugins"][number]["tools"][number], "cardRules"> & { cardRules: { bot?: string; computers: string[] }[] })[] })[]; unconnected?: ToolsView["unconnected"] }
export function toolsView(raw: ToolsAnswer, nameOf: (bot: string) => string): ToolsView {
  return {
    plugins: raw.plugins.map((p) => ({ ...p, tools: p.tools.map((t) => ({ ...t, cardRules: t.cardRules.map((r) => ({ ...r, botName: r.bot === undefined ? "" : nameOf(r.bot) })) })) })),
    ...(raw.unconnected !== undefined ? { unconnected: raw.unconnected } : {}),
  };
}
/** `tool.setPermission`'s params: one tool as `tool`, several as `tools`, every one as neither. */
export const toolChange = (server: string, tool: string | readonly string[] | undefined, permission: ToolPermission) =>
  ({ server, ...(tool === undefined ? {} : typeof tool === "string" ? { tool } : tool.length === 1 ? { tool: tool[0]! } : { tools: [...tool] }), permission });

export type SettingsCall = (method: string, params: unknown) => Promise<unknown>;

/** One entry of the engine's settings list, as this caller reads it (protocol `SettingsEntry`). */
export interface ListedSetting {
  id: string;
  section: string;
  title: string;
  help?: string;
  apps?: string[];
  kind: string;
  choices?: { value: string | number | boolean; title: string; confirm?: true }[];
  choicesFrom?: string;
  min?: number;
  max?: number;
  value?: unknown;
  set?: boolean;
  belongs?: unknown;
  change: string;
  hereLine?: string;
}
/** One of a list's choices (protocol `SettingChoice`): a few words beside its title, a sentence about it, why it can't be chosen now, what holds unchosen. */
export interface ListedChoice { value: string; title: string; detail?: string; help?: string; off?: string; needsKey?: string; now?: true; confirm?: true }
export interface ListedEnvironment { computer: string; device?: string; self: boolean; online?: boolean; older?: true; entries: ListedSetting[] }
export type SettingInput = string | number | boolean | null;
/** One project: its folder, the instruction file that counts there, and the names of its notes. */
export interface CodingProjectRow { project: string; name: string; file?: string; notes: string[] }
/** No project: the person's own instructions. No note: the project's instruction file. */
export interface CodingTextOf { project?: string; note?: string }
export interface SavedSecretRow { name: string; purpose: string; lastUsedHere: number | null }

/** `others.look`'s answer for one agent, and one thing's of `others.take`. */
export interface OtherAgentFoundRow {
  agent: "claude-code" | "codex" | "opencode";
  items: { id: string; kind: "instructions" | "connector" | "rule" | "skill" | "command" | "agent"; name: string; about?: string; asksForKey?: true; here?: true }[];
  not: { kind: "deny" | "ask" | "other"; what: string; why: string }[];
  mode?: { was: string; near?: string };
}
export interface TakenRow { id: string; ok: boolean; card?: string; why?: string }

/** One of a plugin's sign-ins, as the engine lists it. */
export interface SetUpSignIn { index: number; name?: string; state: "signed-out" | "signed-in" | "expired" | "refreshing" | "failed"; account?: string; reason?: string }
/** What the page of a service set up by hand draws: its steps, whether it has sign-ins of its own, and those. */
export interface SetUpPlugin { guide: GuideStep[]; signs: boolean; signIns: SetUpSignIn[] }
/** One of those services, for the list (protocol `KnownPart`). */
export interface SetUpService { plugin: string; name: string; about: string; on: boolean; picture?: string }
export interface SetUpDoor {
  services(): Promise<SetUpService[]>;
  /** None: this plugin has no steps. */
  read(pluginId: string): Promise<SetUpPlugin | undefined>;
  /** Each answers the short line to show, or nothing; it rejects with the engine's sentence. */
  turn(pluginId: string, on: boolean): Promise<string | undefined>;
  signIn(pluginId: string, index: number): Promise<string | undefined>;
  signOut(pluginId: string, index: number): Promise<string | undefined>;
  openLink(url: string): void;
}

/** Each change answers nothing when it is kept, or the short line to show (a card to answer); it rejects when it wasn't taken. */
export interface SettingsDoor {
  environments: readonly ListedEnvironment[];
  /** `confirmed`: a choice that asks first, and was given its yes. */
  set(computer: string, id: string, value: SettingInput, confirmed?: true): Promise<string | undefined>;
  choices(computer: string, list: string): Promise<ListedChoice[]>;
  /** The same, with whether it is complete: beside one that isn't, a value of one's own may be typed. */
  choiceList(computer: string, list: string): Promise<{ choices: ListedChoice[]; more?: true; reset?: true }>;
  /** An app's icon for its row, a small PNG in base64; none where the environment has none, is off or older. */
  icon?(computer: string, id: string): Promise<string | undefined>;
  /** A plugin's field that decides what the plugin runs or reaches: the engine asks on its card. */
  setField(pluginId: string, key: string, value: SettingInput): Promise<string | undefined>;
  /** Opens the app's own key dialog for a plugin's secret field; none: the field is typed in the page. */
  openKey?(pluginId: string, key: string): Promise<unknown>;
  mutes(): Promise<string[]>;
  setMuted(pluginId: string, muted: boolean): Promise<void>;
  removePlugin(pluginId: string): Promise<string | undefined>;
  /** Services the person sets up by hand; none where the app opens no pages. */
  setUp?: SetUpDoor;
  renameDevice(id: string, name: string): Promise<string | undefined>;
  reads(): Promise<string[]>;
  denyRead(place: string): Promise<string[]>;
  allowRead(rule: string): Promise<string[]>;
  /** The projects of MOSS's coding agent, one of their texts, and changing it (null removes a note). */
  codingProjects(): Promise<CodingProjectRow[]>;
  codingText(of: CodingTextOf): Promise<string>;
  setCodingText(of: CodingTextOf, text: string | null): Promise<void>;
  /** What other coding agents have set up here, read at this call and not before; and taking over what was ticked. */
  lookAtOthers(): Promise<OtherAgentFoundRow[]>;
  takeOver(ids: readonly string[]): Promise<TakenRow[]>;
  secrets?: {
    list(): Promise<SavedSecretRow[]>;
    save(name: string, purpose: string, value: string): Promise<SavedSecretRow[]>;
    remove(name: string): Promise<SavedSecretRow[]>;
  };
}

/** `changed`: reads the list again and settles once it is in, so a control never flashes its old value. */
export function settingsDoor(call: SettingsCall, o: { environments: readonly ListedEnvironment[]; changed(): Promise<void>; openKey?: SettingsDoor["openKey"]; secrets?: boolean; openLink?: (url: string) => void; signIn?: SetUpDoor["signIn"]; signOut?: SetUpDoor["signOut"] }): SettingsDoor {
  const change = async (method: string, params: unknown): Promise<string | undefined> => {
    const r = (await call(method, params)) as { applied?: boolean } | undefined;
    await o.changed();
    return r?.applied === false ? S.cardNote : undefined;
  };
  const listed = async (computer: string, list: string): Promise<{ choices: ListedChoice[]; more?: unknown; reset?: unknown }> => {
    const r = (await call("settings.choices", { computer, list })) as { choices: (Omit<ListedChoice, "value"> & { value: unknown })[]; more?: unknown; reset?: unknown };
    return { ...r, choices: r.choices.map((c) => ({ ...c, value: String(c.value), title: c.value === "" ? label(c.title) : c.title })) };
  };
  const rules = (r: unknown): string[] => (r as { rules: string[] }).rules;
  const secrets = (r: unknown): SavedSecretRow[] => (r as { secrets: SavedSecretRow[] }).secrets;
  return {
    environments: o.environments,
    set: (computer, id, value, confirmed) => change("settings.set", { computer, id, value, ...(confirmed === true ? { confirmed } : {}) }),
    choices: async (computer, list) => (await listed(computer, list)).choices,
    choiceList: async (computer, list) => { const { choices, more, reset } = await listed(computer, list); return { choices, ...(more === true ? { more } : {}), ...(reset === true ? { reset } : {}) }; },
    icon: async (computer, id) => { const png = ((await call("settings.icon", { computer, id })) as { png?: unknown } | undefined)?.png; return typeof png === "string" ? png : undefined; },
    setField: (id, key, value) => change("plugin.settings.set", { id, key, value }),
    ...(o.openKey ? { openKey: o.openKey } : {}),
    codingProjects: async () => ((await call("coding.list", {})) as { projects: CodingProjectRow[] }).projects,
    codingText: async (of) => ((await call("coding.get", of)) as { text: string }).text,
    setCodingText: async (of, text) => { await call("coding.set", { ...of, text }); },
    lookAtOthers: async () => ((await call("others.look", {})) as { found: OtherAgentFoundRow[] }).found,
    takeOver: async (ids) => { const { done } = (await call("others.take", { ids })) as { done: TakenRow[] }; await o.changed(); return done; },
    mutes: async () => ((await call("notify.mutes", {})) as { muted: string[] }).muted,
    setMuted: async (pluginId, muted) => { await call("notify.setMuted", { pluginId, muted }); },
    removePlugin: (id) => change("plugin.remove", { id }),
    ...(o.openLink !== undefined ? { setUp: {
      services: async () => (((await call("plugin.connector.list", {})) as { parts?: (SetUpService & { setUp?: true })[] }).parts ?? []).filter((p) => p.setUp === true),
      read: async (id) => {
        const { plugin } = (await call("plugin.get", { id })) as { plugin: { manifest?: { guide?: unknown; contributes?: { mcpServers?: Record<string, { oauth?: unknown }> } } } };
        const guide = guideSteps(plugin.manifest?.guide, (t) => label(plain(t as Parameters<typeof plain>[0])));
        if (guide.length === 0) return undefined;
        const signs = Object.values(plugin.manifest?.contributes?.mcpServers ?? {}).some((s) => s.oauth !== undefined);
        return { guide, signs, signIns: signs ? ((await call("plugin.auth.list", { id })) as { auth: SetUpSignIn[] }).auth : [] };
      },
      turn: async (id, enabled) => { await call("plugin.setEnabled", { id, enabled }); await o.changed(); return undefined; },
      signIn: o.signIn ?? (async (id, index) => { await call("plugin.auth.signIn", { id, index }); return S.setUpFinish; }),
      signOut: o.signOut ?? (async (id, index) => { await call("plugin.auth.signOut", { id, index }); return S.cardNote; }),
      openLink: o.openLink,
    } } : {}),
    renameDevice: (id, name) => change("device.rename", { id, name }),
    reads: async () => rules(await call("reads.list", {})),
    denyRead: async (rule) => rules(await call("reads.deny", { rule })),
    allowRead: async (rule) => rules(await call("reads.remove", { rule })),
    ...(o.secrets ? { secrets: {
      list: async () => secrets(await call("secret.saved", {})),
      save: async (name, purpose, value) => secrets(await call("secret.save", { name, purpose, value })),
      remove: async (name) => secrets(await call("secret.remove", { name })),
    } } : {}),
  };
}

/** What a plugin's row needs of `plugin.list` (protocol `PluginSummary`). */
export interface ListedPlugin {
  id: string;
  name: string | { en: string };
  state: PluginState;
  enabled: boolean;
  source: "bundled" | "index" | "npm" | "local" | "wrapped" | "dev";
  reason?: string | undefined;
  labels?: string[] | undefined;
}

const SOURCES: Record<ListedPlugin["source"], string> = {
  get bundled() { return windowText("moss.settings.dynamic.bundled"); },
  get index() { return windowText("moss.settings.dynamic.index"); },
  get npm() { return windowText("moss.settings.dynamic.npm"); },
  get local() { return windowText("moss.settings.dynamic.local"); },
  get wrapped() { return windowText("moss.settings.dynamic.wrapped"); },
  get dev() { return windowText("moss.settings.dynamic.dev"); },
};

/** The registry's reason for MOSS's own plugin this build can't run yet (the protocol's `NOT_AVAILABLE_YET`; the
 *  Plugins page's own copy matches it, and a test pins both). */
export const NOT_AVAILABLE_YET = "not available in this build yet";

/** One plugin as its row draws it. */
export function pluginRow(p: ListedPlugin): SettingsPlugin {
  return {
    id: p.id, name: typeof p.name === "string" ? p.name : p.name.en, source: SOURCES[p.source], state: p.state, enabled: p.enabled,
    ...(p.reason ? { reason: p.reason } : {}),
    ...(p.state === "off" && p.reason === NOT_AVAILABLE_YET ? { notYet: true as const } : {}),
    ...(p.source === "bundled" ? { bundled: true as const } : {}),
    // A plugin that brings a provider's models and nothing else: there are many, and they fold together.
    ...(p.labels?.length === 1 && p.labels[0] === "Model" ? { provider: true as const } : {}),
  };
}
