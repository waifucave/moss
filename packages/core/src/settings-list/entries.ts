// This environment's own settings list (G1): every setting on the two Settings pages that lives here, plus the plugins'
// declared settings and the settings of the bots this environment runs, in the pages' order (MOSS Code's sections, then
// the plugins' own sections, then each bot's). Each entry carries its owner's rule (`open`, `here`, `level`, `no`) and,
// where it can be changed, a setter that calls the handler that owns the value today: nothing is kept here.
//
// Person-facing text follows the environments word list: an environment is never a "computer" here (only "computer
// use" keeps the word), and the OS word stands where a text means the machine.
//
// Not in the list: pairing, approving a device and comparing words, the devices list and removing one (their own calls
// and cards); a plugin's on/off switch and the keys of providers with no key stored yet (hundreds of each: the Plugins
// and Keys pages keep their own calls); a bot's instructions (the bot's page keeps them).
import type { AppAccessAnswer, BotRecordView, Level, ModelListing, Os, PluginSettingView, RelayView, SettingChoice, SettingValue, SettingsApp, SettingsRecordEntry, UiSettings } from "@waifucave/moss-protocol";
import { LEVELS, levelAbove, CODE_FONT, CODE_THEME_IDS, CODE_THEMES, APP_ACCESS_ANSWERS, APP_ACCESS_ID_PREFIX, APP_ACCESS_SECTION, BOT_FACE_COLORS, BOT_FACE_EYES, BOT_FACE_MATERIALS, BOT_FACE_SHAPES, BOT_FACE_TEMPERS } from "@waifucave/moss-protocol";
import { categories, switches } from "@waifucave/moss-service-shared/telemetry";
import type { Reporting } from "../telemetry";
import { parseProxyUrl, type BrowserProxySetting } from "../browser/proxy";
import { blocking, during, point } from "../loop-watch";
import { OPENSKY_ROWS } from "../approvals/opensky-rows";
import { ContractError } from "../contracts/common";
import { MAX_HELPERS } from "../agents/moss-code/helper-limit";
import { scriptWorkerAvailable } from "../runtime-sdk/script-worker";
import { REASONING_EFFORTS, AGENTS_PER_BOT_MAX, AGENTS_PER_BOT_MIN, AGENTS_PER_BOT_TITLE, validRelayUrl, type InternalJobRole } from "../settings";
import { bytesText } from "../computers/copy-room";
import type { ModelFilesState } from "../local-model/files";
import { botLevel, BOT_LEVELS } from "../bots/level";
import { DESK_LEVELS, type DeskLevel } from "../notify/desk-notices";
import { LOCAL_MODEL_LIMIT } from "../local-model/model";
import { ROUTINES_OFFLINE, WHEN_OFFLINE, type RoutineOffline, type WhenOffline } from "../local-model/offline";

/** How a setter was reached: the person's terminal on this environment, or a press that carried its confirmation. */
export interface SetHow {
  terminal: boolean;
  localApp?: boolean;
  confirmed: boolean;
  /** The person's own press in a window here: not a tool's, nor another device's. */
  hand: boolean;
}

/** Why a proxy's address isn't taken, where the person types it. The address itself is never said back. */
export const PROXY_SIGN_IN = "MOSS can't use a proxy with a name and password. Type an address without them.";
export const PROXY_ADDRESS = "Type a proxy's address, like http://192.168.1.5:3128 or socks5://proxy.example:1080.";

/** Why a relay server's address isn't taken, where the person types it. */
export const RELAY_ADDRESS = "A relay server's address is an https:// address.";

/** One entry of this environment's list, with the setter that calls the owning handler (none: it is shown only). */
export interface OwnSetting {
  entry: SettingsRecordEntry;
  /** Choices fetched with settings.choices when they don't fit inline. */
  options?: SettingChoice[];
  set?: (value: SettingValue, how: SetHow) => Promise<void>;
  /** What is asked for is so already, though it is none of the choices any more: another window was a moment sooner. Nothing is done then, and it is no error. */
  already?: (value: SettingValue) => boolean;
}

/** What the list reads and calls, all of it this engine's own handlers (the daemon gives them; a test gives fakes). */
type AppearancePlugin = { pluginId: string; name?: unknown; themes: { id: string }[]; locales: { lang: string }[] };

/** Why this text is no proxy's address MOSS can use; undefined for one that is. Never what was typed. */
export function proxyAddressRefused(typed: string): string | undefined {
  const address = typed.trim();
  if (address === "") return undefined;
  if (address.includes("@")) return PROXY_SIGN_IN;
  try { parseProxyUrl(address); return undefined; } catch { return PROXY_ADDRESS; }
}

export interface BrowserProxyRow { mode: BrowserProxySetting["mode"]; address: string }

export type LocalFilesAct = "on" | "paused" | "removed" | "again" | "keep";

/** The one line of the local model's files: where they stand is its value, and what can be done about it are its other choices. */
/** `off`: the local model is switched off, so nothing is fetched whatever is asked for; what is here can go. */
export function localFilesChoices(s: ModelFilesState, off = false): { value: string; choices: SettingChoice[] } {
  const size = bytesText(s.total);
  const far = "bytes" in s ? `${Math.floor((s.bytes / s.total) * 100)}% of ${size}` : size;
  const beside = "beside" in s && s.beside === true;
  // While a new copy comes, the way out is to keep the one that is here, not to lose both.
  const pause = { value: "paused", title: "Pause" }, remove = beside ? { value: "keep", title: "Keep the one here" } : { value: "removed", title: "Remove" };
  if (off && beside) return { value: "here", choices: [{ value: "here", title: `On this environment, ${size}` }, { value: "removed", title: "Remove" }] };
  if (off && "bytes" in s) return { value: s.at, choices: [{ value: s.at, title: `Off, with ${far} downloaded` }, remove] };
  switch (s.at) {
    case "here": return { value: "here", choices: [{ value: "here", title: `On this environment, ${size}` }, ...(off ? [] : [s.tight === true ? { value: "again", title: "No room for both: remove it and download again", confirm: true as const } : { value: "again", title: "Download again" }]), remove] };
    case "coming": return { value: "coming", choices: [{ value: "coming", title: `Downloading, ${far}` }, pause, remove] };
    case "waiting": return { value: "waiting", choices: [{ value: "waiting", title: s.why ?? (s.bytes > 0 ? `Goes on by itself, ${far}` : "Starts by itself in a few minutes") }, { value: "on", title: "Download now" }, pause, remove] };
    case "stopped": return { value: "stopped", choices: [{ value: "stopped", title: cut(s.why, 200) }, { value: "on", title: "Try again" }, remove] };
    case "paused": return { value: "paused", choices: [{ value: "paused", title: `Paused, ${far}` }, { value: "on", title: "Go on" }, remove] };
    case "removed": return { value: "removed", choices: [{ value: "removed", title: "Not on this environment" }, { value: "on", title: `Download, ${size}` }] };
  }
}

export const JOB_MODELS = [
  ["model.titles", "titles.model", "Conversation titles", "Conversation title effort"],
  ["model.reviewer", "reviewer.model", "Command safety check", "Command safety check effort"],
  ["model.dream", "pins.dream", "Memory upkeep", "Memory upkeep effort"],
  ["model.cleaner", "pins.cleaner", "Session cleanup", "Session cleanup effort"],
] as const;

export const REVIEW_WAY_TITLE = "Command safety check uses";
export const REVIEW_WAY_HELP = "A decision model picks safe or one named risk. It is asked when the provider of the command safety check has one and is connected with an API key. Without one, or when it isn't sure, the chat model decides.";
export const REVIEW_WAYS: SettingChoice[] = [{ value: "chat", title: "Chat model" }, { value: "decisions", title: "Decision model" }];

export interface SettingsSources {
  zone?: {
    read(): { pin: string; device: string | null };
    pin(value: string): void;
    report(value: string): void;
  };
  jobs?: {
    get(role: InternalJobRole): { model: string | null; explicit: boolean; effort: string | null; efforts: string[] | null; permitted: { models: string[] }[] };
    set(role: InternalJobRole, model?: string | null, effort?: string | null): void;
  };
  /** How the command reviewer is asked (`settings.reviewer.way`), and its writer. */
  reviewWay?(): "chat" | "decisions";
  setReviewWay?(way: "chat" | "decisions"): Promise<void>;
  telemetry?: Reporting;
  alerts?: {
    ready(): boolean;
    sessions?(): { id: string; title: string }[];
    values(): Record<string, boolean>;
    set(key: string, value: boolean): Promise<void>;
  };
  toolType?(bot?: string): "normal" | "script";
  setToolType?(type: "normal" | "script", bot?: string): Promise<void>;
  appearance?(): AppearancePlugin[];
  defaultModel?(): string | undefined;
  /** The model MOSS runs itself: its state in words, whether it is on, and the switch. */
  localModel?(): { state: "ready" | "coming" | "off" | "unavailable"; name?: string; reason?: string };
  setLocalModel?(on: boolean): Promise<void>;
  /** Where its files stand (`local-model/files.ts`), and the person's word on them. */
  localFiles?(): ModelFilesState | undefined;
  /** `first`: he said yes to letting the ones here go before the new ones come. */
  setLocalFiles?(what: LocalFilesAct, first?: boolean): Promise<void>;
  /** What a turn and a routine do with no internet (`local-model/offline.ts`). */
  offline?(): { when: WhenOffline; routines: RoutineOffline };
  setOffline?(patch: { whenOffline?: WhenOffline; routines?: RoutineOffline }): Promise<void>;
  /** The apps the person answered a card about, with the mouse and keyboard and their own browser (approvals/app-access.ts):
   *  empty until the first answer; how one is changed, and an app's icon by its entry's id. */
  apps?(): { row: string; name: string; answer: AppAccessAnswer; at: number; help?: string }[];
  setApp?(row: string, answer: AppAccessAnswer): void;
  appIcon?(row: string): string | null | Promise<string | null>;
  /** Connecting the person's own browser (browser/own-browser.ts): none where it isn't offered. */
  ownBrowser?(): Promise<{ name: string; extension: string; on: boolean; connected: boolean; review?: boolean } | undefined>;
  setOwnBrowser?(on: boolean): Promise<void>;
  /** Whether this Mac keeps the password that unlocks it for the person's bots and agents (screen/unlock.ts), and its deletion. Never the password. */
  unlockKept?(): boolean;
  forgetUnlock?(): Promise<void>;
  /** Who may unlock this Mac without a card (approvals/unlock-always.ts), by name, and taking it away from one. Nothing here gives it. */
  unlockWho?(): { holder: string; name: string }[];
  takeUnlock?(holder: string): Promise<void>;
  /** The bots that may answer macOS's questions here without a card (approvals/system-question.ts), in the same way. */
  questionWho?(): { holder: string; name: string }[];
  takeQuestion?(holder: string): Promise<void>;
  /** Whether the apps the person allowed can still be looked at while this Mac is locked, and the switch; undefined where that doesn't work. */
  whileLocked?(): boolean | undefined;
  setWhileLocked?(on: boolean): Promise<void>;
  toolRows?(): { pluginId: string; name: string; server: string; tools: { permission: "allow" | "ask" | "deny" }[] }[];
  /** "Agents at once" here (settings.ts's one reader), and its writer. */
  agentsPerBot?(): number;
  helperLimit?(): number;
  setHelperLimit?(n: number): Promise<void>;
  /** MOSS's coding agent: the person's instructions (undefined: longer than a setting holds), its memory, and what its branches start with. */
  coding?: {
    instructions(): Promise<string | undefined>; setInstructions(text: string): Promise<void>;
    memory(): boolean; setMemory(on: boolean): Promise<void>;
    branchPrefix(): string; setBranchPrefix(text: string): Promise<void>;
    statusLabels?(): boolean; setStatusLabels?(on: boolean): Promise<void>;
    /** How much of its work a new session shows. */
    transcript(): TranscriptView; setTranscript(view: TranscriptView): Promise<void>;
    /** What this computer's desktop tells the person of coding sessions. */
    notices?(): DeskLevel; setNotices?(level: DeskLevel): Promise<void>;
  };
  setAgentsPerBot?(n: number): Promise<void>;
  /** Whether the person can talk with a session aloud here (`talks/service.ts`), and the switch. */
  talks?(): boolean;
  setTalks?(on: boolean): Promise<void>;
  /** Whether MOSS's window goes small while an agent works with this environment's screen (undefined: no agent can here), and the switch. */
  smallWindow?(): boolean | undefined;
  setSmallWindow?(on: boolean): Promise<void>;
  attachedPointer?(): boolean | undefined;
  setAttachedPointer?(on: boolean): Promise<void>;
  /** How the built-in browser reaches the internet (settings.ts's readers), and the address kept for it; and its writer. */
  browserProxy?(): BrowserProxyRow;
  setBrowserProxy?(next: BrowserProxyRow): Promise<void>;
  /** Whether a bot's pages may open what is on the local network. */
  botLan?(bot: string): boolean;
  /** Another program here has the key for a new session, as the app said last. */
  keyTaken?(): boolean;
  /** This environment. */
  self(): { name: string; device: string; os: Os; level: Level; codingStart?: Level; heldBot?: boolean };
  /** The main environment's name, when there is one. */
  mainName(): string | undefined;
  /** Calls one of this engine's methods as the person's app on this environment: the handler that owns the value. */
  call(method: string, params: unknown): Promise<unknown>;
  /** Changes this environment's own level. A raise carries its proof: the person's terminal, or the list's confirmed press. */
  setLevel(level: Level, proof?: "terminal" | "confirmed"): Promise<void>;
  setCodingStart?(level: Level, proof?: "terminal" | "confirmed"): Promise<void>;
  /** The person's stored `computers.mode` (settings.ts's one reader), and its writer (settings.json). */
  attach(): string | undefined;
  setAttach(mode: "attached" | "by-folder"): Promise<void>;
  /** The plugins that are on and declare settings, by id. */
  pluginsWithSettings(): string[];
  /** The choices a plugin names for one of its fields now (its manifest's `choices`), as it answers them. */
  pluginChoices?(pluginId: string, key: string, bot?: string): Promise<unknown>;
  /** The api-key sign-ins with a key stored: the plugin, the entry's index and the plugin's name. */
  storedKeys(failed?: () => void): Promise<{ pluginId: string; index: number; name: string }[]>;
  /** The bots this environment runs. */
  botsHere(): Promise<BotRecordView[]>;
}

export const LEVEL_TITLES: Record<Level, string> = {
  "read-only": "Read only",
  ask: "Ask before every action",
  "ask-risky": "Ask before risky actions",
  "accept-edits": "Ask before risky actions, edits allowed",
  automatic: "Fully automatic",
};

/** Keep the saved choice in the owner's record. Only the displayed bot value is projected. */
function botLevelSetting(saved: Level, held = false) {
  if (held) return { value: "read-only", choices: [{ value: "read-only", title: "Read only" }], rule: "no" as const };
  const help = saved === botLevel(saved) ? "What bots and agents on this environment may do without asking you."
    : "The previous level is no longer available for bots. They now use Ask if risky.";
  const choices = BOT_LEVELS.map((value) => ({
    value, title: value === "automatic" ? "Fully automatic" : "Ask if risky",
    ...(levelAbove(value, saved) ? { confirm: true as const } : {}),
  }));
  return { value: saved, choices, help };
}

/** The language names Settings shows, by tag. */
const LANGUAGE_NAMES: Record<string, string> = {
  en: "English", "en-US": "English (United States)", de: "Deutsch", es: "Español", fr: "Français", ja: "日本語", "pt-BR": "Português (Brasil)",
};

/** The order of MOSS Code's sections (lane G5's pages); a plugin's own sections and the bots' come after. */
type TranscriptView = "short" | "standard" | "all";
const TRANSCRIPT_VIEWS: { value: TranscriptView; title: string }[] = [{ value: "short", title: "Short: the answers" }, { value: "standard", title: "Standard: steps in one line" }, { value: "all", title: "Every step" }];
export const SECTION_ORDER = ["account", "keys", "models", "devices", "appearance", "notifications", "coding", "plugins", "tools", APP_ACCESS_SECTION, "telemetry", "levels"] as const;

const APP_ANSWER_TITLES: Record<AppAccessAnswer, string> = { always: "Always allow", ask: "Ask", refuse: "Refuse" };

const BOTH: SettingsApp[] = ["moss", "moss-code"];
const CODE: SettingsApp[] = ["moss-code"];
const MOSS: SettingsApp[] = ["moss"];

/** A manifest's text, in English. */
export function plainText(t: unknown): string {
  if (typeof t === "string") return t;
  if (typeof t === "object" && t !== null && typeof (t as { en?: unknown }).en === "string") return (t as { en: string }).en;
  return "";
}

const cut = (s: string, n: number): string => (s.length <= n ? s : s.slice(0, n).replace(/[\uD800-\uDBFF]$/, ""));
const hereLine = (name: string) => `Do this on ${name}`;

/** Where a plugin's settings sit on the pages: on the one its manifest names (`page`), else MOSS Code's own settings part puts its text size under Appearance; the
 *  notifier's switches are the Notifications section, the composer's suggested messages stand with the models that make them. Every other plugin has a section of its own, in both apps (the
 *  avatar's is MOSS Code's, which draws it). */
function pluginPlace(pluginId: string, key: string, page: string | undefined): { section: string; apps: SettingsApp[] } | "skip" {
  if (page !== undefined) return { section: page, apps: BOTH };
  if (pluginId === "moss/shell" && key === "appearance.shard") return { section: "appearance", apps: CODE };
  if (pluginId === "moss/settings") return key === "appearance.textSize" ? { section: "appearance", apps: CODE } : "skip";
  if (pluginId === "moss/composer") return { section: "models", apps: CODE };
  if (pluginId === "moss/notifications") return { section: "notifications", apps: BOTH };
  return { section: `plugin:${pluginId}`, apps: pluginId === "moss/character" ? CODE : BOTH };
}

/** A value checked against its entry's kind and choices, or a refusal. */
export function checkValue(entry: Pick<SettingsRecordEntry, "title" | "kind" | "choices" | "min" | "max">, value: SettingValue): void {
  const bad = (what: string) => new ContractError("invalid", `${entry.title} takes ${what}`);
  switch (entry.kind) {
    case "toggle":
      if (typeof value !== "boolean") throw bad("on or off");
      return;
    case "number":
      if (typeof value !== "number") throw bad("a number");
      if ((entry.min !== undefined && value < entry.min) || (entry.max !== undefined && value > entry.max)) throw bad(`a number from ${entry.min ?? "any"} to ${entry.max ?? "any"}`);
      return;
    case "text":
      if (typeof value !== "string") throw bad("text");
      return;
    case "secret":
      if (value !== null && (typeof value !== "string" || value.trim() === "")) throw bad("a key, or nothing to remove it");
      return;
    case "choice":
      if (entry.choices !== undefined) {
        if (!entry.choices.some((c) => c.value === value)) throw bad(`one of: ${entry.choices.map((c) => c.title).join(", ")}`);
      } else if (value !== null && typeof value !== "string") {
        throw bad("one of its choices");
      }
      return;
    default:
      throw new ContractError("refused", `${entry.title} can't be changed from Settings`);
  }
}

/** The kind and choices of a plugin's declared field, or undefined when the list can't show it. */
/** The list a plugin's field asks its choices by, and what it names; a bot's own field names the bot too. */
export const pluginChoiceList = (pluginId: string, key: string, bot?: string): string => `plugin:${pluginId}.${key}${bot !== undefined ? `@${bot}` : ""}`;
export const pluginOfChoiceList = (list: string): { pluginId: string; key: string; bot?: string } | undefined => {
  const m = /^plugin:([^.]+)\.([^@]+)(?:@(.+))?$/.exec(list);
  return m === null ? undefined : { pluginId: m[1]!, key: m[2]!, ...(m[3] !== undefined ? { bot: m[3] } : {}) };
};

function pluginField(pluginId: string, v: PluginSettingView, bot?: string): Pick<SettingsRecordEntry, "kind" | "choices" | "choicesFrom" | "min" | "max"> | undefined {
  switch (v.type) {
    case "boolean": return { kind: "toggle" };
    case "number": return { kind: "number", ...(v.min !== undefined ? { min: v.min } : {}), ...(v.max !== undefined ? { max: v.max } : {}) };
    case "string": {
      const list = pluginChoiceList(pluginId, v.key, bot);
      return v.choices === true && list.length <= 64 ? { kind: "choice", choicesFrom: list } : { kind: "text" };
    }
    case "color": return { kind: "text" };
    case "secret": return { kind: "secret" };
    case "enum": {
      const choices: SettingChoice[] = (v.options ?? []).slice(0, 64).map((o) => (typeof o === "string" ? { value: o, title: cut(o, 200) } : { value: o.value, title: cut(plainText(o.title) || o.value, 200) }));
      return { kind: "choice", choices };
    }
    default: return undefined;
  }
}

/** A plugin setting's value as the list shows it: a plain value, never an object, never a secret. */
function shownValue(v: PluginSettingView): SettingValue | undefined {
  const x = v.value;
  if (x === undefined) return undefined;
  if (x === null || typeof x === "boolean" || (typeof x === "number" && Number.isFinite(x))) return x;
  if (typeof x === "string") return x.length <= 8192 ? x : undefined;
  return undefined;
}

/** These values can change outside the settings event stream (including OS grants and relay configuration).
 * Compare the same snapshot we build from. A failed probe never qualifies for reuse. */
export async function readSettingsState(s: SettingsSources, failed: () => void) {
  const self = s.self();
  const quiet = async <T>(p: () => Promise<T>): Promise<T | undefined> => {
    try { return await p(); } catch { failed(); return undefined; }
  };
  const [relay, screen, sandbox] = await Promise.all([
    quiet(() => s.call("device.relay.get", {}) as Promise<RelayView>),
    quiet(() => s.call("screen.permissions", {}) as Promise<{ available: boolean; screenRecording: boolean; accessibility: boolean; os?: string; session?: string }>),
    self.os === "windows" ? quiet(() => s.call("sandbox.state", {}) as Promise<{ supported: boolean; kind: string; say: unknown }>) : Promise.resolve(undefined),
  ]);
  const { defaultModel, toolRows } = s;
  const model = defaultModel ? await quiet(async () => blocking("settings list: default model", defaultModel)) : undefined;
  const tools = toolRows ? await quiet(async () => blocking("settings list: tool permissions", toolRows)) : undefined;
  const apps = s.apps ? await quiet(async () => s.apps!()) : undefined;
  const ownBrowser = s.ownBrowser ? await quiet(async () => s.ownBrowser!()) : undefined;
  const localModel = s.localModel ? await quiet(async () => s.localModel!()) : undefined;
  const offline = s.offline ? await quiet(async () => s.offline!()) : undefined;
  // Keep the catalogue out of the list snapshot. Long choices are read only when opened.
  const jobs = s.jobs && JOB_MODELS.map(([id, role, title, effortTitle]) => {
    const { model, explicit, effort, efforts } = s.jobs!.get(role);
    return { id, role, title, effortTitle, model, explicit, effort, efforts };
  });
  return { self, jobs, reviewWay: s.reviewWay?.(), zone: s.zone?.read(), browserProxy: s.browserProxy?.(), telemetry: s.telemetry && { available: s.telemetry.available, values: s.telemetry.values() }, keyTaken: s.keyTaken?.() === true, apps, ownBrowser, unlockKept: s.unlockKept?.() === true, unlockWho: s.unlockWho?.() ?? [], questionWho: s.questionWho?.() ?? [], whileLocked: s.whileLocked?.(), localModel, localFiles: s.localFiles?.(), offline, alerts: s.alerts && { ready: s.alerts.ready(), values: s.alerts.values(), sessions: s.alerts.sessions?.() }, main: s.mainName(), attach: s.attach(), agentsPerBot: s.agentsPerBot?.(), helperLimit: s.helperLimit?.(), talks: s.talks?.(), smallWindow: s.smallWindow?.(), attachedPointer: s.attachedPointer?.(), relay, screen, sandbox, model, tools };
}

export type SettingsState = Awaited<ReturnType<typeof readSettingsState>>;
export type SettingsParts = Awaited<ReturnType<typeof gatherSettings>>;
/** The sources without what they read: what the entries' own building gets, so a value it would show that isn't in the state or the parts
 *  (and whose change nobody would then notice) doesn't compile. */
export type SettingsSetters = Pick<SettingsSources, "zone" | "jobs" | "setReviewWay" | "telemetry" | "setBrowserProxy" | "setHelperLimit" | "call" | "setLevel" | "setCodingStart" | "setAttach" | "setToolType" | "setApp" | "setOwnBrowser" | "forgetUnlock" | "takeUnlock" | "takeQuestion" | "setWhileLocked" | "setLocalModel" | "setLocalFiles" | "setOffline" | "setAgentsPerBot" | "setTalks" | "setSmallWindow" | "setAttachedPointer"> & { alerts?: Pick<NonNullable<SettingsSources["alerts"]>, "set">; coding?: Pick<NonNullable<SettingsSources["coding"]>, "setInstructions" | "setMemory" | "setBranchPrefix" | "setTranscript" | "setNotices" | "setStatusLabels"> };

/** A turn of the event loop given back once this much of it is used, never one per plugin: on a busy engine each costs a wait in line. */
const TURN_MS = 8;

/** Everything else the list shows, read from the parts that own it. A part whose handler fails is left out (its section reads as empty),
 *  never the whole list. */
export async function gatherSettings(s: SettingsSources, state: Pick<Awaited<ReturnType<typeof readSettingsState>>, "model">, failed: () => void) {
  const quiet = async <T>(p: () => Promise<T>): Promise<T | undefined> => {
    try { return await p(); } catch { failed(); return undefined; }
  };
  let turn = performance.now();
  const rest = async (): Promise<void> => {
    if (performance.now() - turn < TURN_MS) return;
    await new Promise<void>((resolve) => { setTimeout(resolve, 0); });
    turn = performance.now();
  };
  point("settings list: reading environment settings");
  const ui = await quiet(() => during("settings list: UI choices", () => s.call("ui.settings", {}) as Promise<UiSettings>));
  const pluginUi = await quiet(async () => s.appearance
    ? { plugins: blocking("settings list: themes and languages", s.appearance) }
    : s.call("plugin.ui", {}) as Promise<{ plugins: AppearancePlugin[] }>);
  await rest();
  const keys = (await quiet(() => during("settings list: saved sign-in states", () => s.storedKeys(failed)))) ?? [];
  const bots = (await quiet(() => during("settings list: local bots", () => s.botsHere()))) ?? [];
  // One catalogue for all the bots. Keep only the choices they use, never a provider's full listing.
  const listing = bots.length > 0 || !s.defaultModel
    ? await quiet(() => s.call("models.list", {}) as Promise<{ default?: string; models?: ModelListing[] }>) : undefined;
  const model = s.defaultModel ? state.model : listing?.default;
  const modes = (listing?.models ?? []).filter((m) => m.signedIn)
    .map(({ id, variantOf, efforts }) => ({ id, variantOf, efforts: efforts ?? [] }));
  await rest();
  const fields: { pluginId: string; views: PluginSettingView[] }[] = [];
  const botFields: { pluginId: string; bots: Record<string, PluginSettingView[]> }[] = [];
  const views = async (params: { id: string; bot?: string }) => (await quiet(() => during("settings list: reading plugin fields", () => s.call("plugin.settings.get", params)) as Promise<{ settings: PluginSettingView[] }>))?.settings ?? [];
  for (const pluginId of blocking("settings list: which plugins have settings", () => s.pluginsWithSettings())) {
    await rest();
    point("settings list: reading plugin fields");
    const all = await views({ id: pluginId });
    fields.push({ pluginId, views: all.filter((v) => v.scope !== "bot") });
    if (!all.some((v) => v.scope === "bot" && v.hidden !== true)) continue;
    const per: Record<string, PluginSettingView[]> = {};
    for (const bot of bots) {
      await rest();
      point("settings list: reading bot fields");
      per[bot.id] = await views({ id: pluginId, bot: bot.id });
    }
    botFields.push({ pluginId, bots: per });
  }
  await rest();
  const tools = s.toolRows ? undefined
    : (await quiet(() => during("settings list: tool permissions", () => s.call("tool.permissions", {})) as Promise<{ plugins: ReturnType<NonNullable<SettingsSources["toolRows"]>> }>))?.plugins;
  return {
    ui, pluginUi, model, modes, keys, fields, botFields, tools,
    // What the list shows of a bot, and no more: its instructions' size isn't there, so a change to them is none of the list's.
    bots: bots.map((b) => ({ id: b.id, name: b.name, model: b.model, effort: b.effort, visualAnswers: b.visualAnswers, ownWork: b.ownWork, face: b.face, toolType: s.toolType?.(b.id), lan: s.botLan?.(b.id) })),
    toolType: s.toolType?.(),
    coding: s.coding && await quiet(async () => ({ instructions: await s.coding!.instructions(), memory: s.coding!.memory(), branchPrefix: s.coding!.branchPrefix(), transcript: s.coding!.transcript(), notices: s.coding!.notices?.(), statusLabels: s.coding!.statusLabels?.() })),
  };
}

/** This environment's list now: everything read, then the entries. */
export async function buildOwnSettings(s: SettingsSources, state: SettingsState, failed: () => void): Promise<OwnSetting[]> {
  return settingsEntries(s, state, await gatherSettings(s, state, failed));
}

/** The entries of what was read. Nothing is asked here and nothing waits: the engine's main thread is held for just this. */
export function settingsEntries(s: SettingsSetters, state: SettingsState, parts: SettingsParts): OwnSetting[] {
  const { self, main, relay, screen, sandbox } = state;
  const { ui, pluginUi, model, bots } = parts;
  const normalOnly = self.os === "windows" && !scriptWorkerAvailable("win32");
  const out: OwnSetting[] = [];
  const put = (entry: Omit<SettingsRecordEntry, "rule"> & { rule: SettingsRecordEntry["rule"] }, set?: OwnSetting["set"], already?: OwnSetting["already"]) => {
    const row: OwnSetting = { entry, ...(set ? { set } : {}), ...(already ? { already } : {}) };
    if ((entry.id === "ui.theme" || entry.id === "ui.language") && entry.choices && entry.choices.length > 64) {
      const { choices, ...rest } = entry;
      row.entry = { ...rest, choicesFrom: entry.id };
      row.options = choices;
    }
    out.push(row);
  };

  function alertToggle(key: string, title: string, bot?: string, more?: string) {
    if (!s.alerts || !state.alerts) return;
    const setup = key === "enabled" && !state.alerts.ready;
    put({
      id: "push." + key, section: "notifications", title, apps: bot ? MOSS : key.startsWith("session.") ? CODE : BOTH,
      ...(setup ? { help: "Notifications need a set-up step" } : more === undefined ? {} : { help: more }),
      kind: "toggle", value: state.alerts.values[key] !== false, belongs: bot ? { bot } : "computer", rule: "open",
    }, async value => {
      if (typeof value !== "boolean") throw new ContractError("invalid", "Choose on or off.");
      await s.alerts!.set(key, value);
    });
  }

  const putToolType = (toolType: "normal" | "script" | undefined, bot?: string) => {
    if (toolType === undefined || !s.setToolType) return;
    put({
      id: bot === undefined ? "coding.toolType" : `bot:${bot}.toolType`,
      section: bot === undefined ? "devices" : `bot:${bot}`, title: "Tool type",
      help: "Normal tools are called directly. Script tool lets MOSS combine calls in JavaScript. Changes apply on the next turn."
        + (normalOnly ? " This Windows environment can't start the isolated script worker, so MOSS uses normal tools." : ""),
      apps: bot === undefined ? CODE : MOSS, kind: "choice",
      choices: [{ value: "normal", title: "Normal tools" }, { value: "script", title: "Script tool" }],
      value: toolType, belongs: bot === undefined ? "person" : { bot }, rule: "open",
    }, async (value) => {
      if (value !== "normal" && value !== "script") throw new ContractError("invalid", "Unknown tool type.");
      await s.setToolType!(value, bot);
    });
  };

  const pluginName = (id: string): string => (id === "moss/base-theme" ? "Plain" : plainText(pluginUi?.plugins.find((p) => p.pluginId === id)?.name) || id);

  // ---- Account
  put({ id: "devices.main", section: "account", title: "Main environment", help: "The environment that runs your bots when it's on. Choose another in Devices: it asks on a card first.", apps: BOTH, kind: "state", value: main ?? null, belongs: "person", rule: "no" });
  if (sandbox?.supported === true) {
    put({ id: "sandbox.bash", section: "account", title: "Bash for bots", help: "Bots run their commands inside a protected area of this PC.", apps: BOTH, kind: "state", value: cut(plainText(sandbox.say) || sandbox.kind, 8192), belongs: "computer", rule: "here", hereLine: hereLine(self.name) });
  }

  // ---- Keys
  for (const k of parts.keys) {
    put({ id: `key:${k.pluginId}#${k.index}`, section: "keys", title: cut(k.name, 200), help: "Replace the key, or remove it. A key is never shown again.", apps: BOTH, kind: "secret", set: true, belongs: "person", rule: "open" }, async (value) => {
      if (value === null) await s.call("plugin.auth.signOut", { id: k.pluginId, index: k.index });
      else await s.call("plugin.auth.signIn", { id: k.pluginId, index: k.index, key: value });
    });
  }

  // ---- Model: the default model has its own section, not Keys (a choice of model is not a key).
  put({ id: "model.default", section: "models", title: "Default model", help: "What a bot or a session with no model of its own runs on.", apps: BOTH, kind: "choice", choicesFrom: "models", value: model && model.length <= 200 ? model : null, belongs: "person", rule: "open" }, async (value) => {
    if (typeof value !== "string" || value === "") throw new ContractError("invalid", "Default model takes one of its choices");
    await s.call("models.setDefault", { model: value });
  });

  const labelOf = (v: string) => v.charAt(0).toUpperCase() + v.slice(1);
  for (const { id, role, title, effortTitle, model, explicit, effort, efforts } of state.jobs ?? []) {
    const common = { section: "models", apps: BOTH, kind: "choice", belongs: "person", rule: "open" } as const;
    put({ ...common, id, title, choicesFrom: id, value: explicit ? model : "auto" }, async value => {
      if (typeof value !== "string" || !value.trim()) throw new ContractError("invalid", "Choose a model.");
      s.jobs!.set(role, value === "auto" ? null : value);
    });
    const choices = [{ value: "default", title: "Default effort" }, ...(efforts ?? []).filter(value => REASONING_EFFORTS.some(e => e === value)).map(value => ({ value, title: labelOf(value) }))];
    put({ ...common, id: id + ".effort", title: effortTitle, choices, value: effort ?? "default" }, async value => {
      s.jobs!.set(role, undefined, value === "default" ? null : String(value));
    });
    if (role === "reviewer.model" && state.reviewWay !== undefined && s.setReviewWay !== undefined) {
      const setWay = s.setReviewWay;
      put({ ...common, id: "model.reviewer.way", title: REVIEW_WAY_TITLE, help: REVIEW_WAY_HELP, choices: REVIEW_WAYS, value: state.reviewWay, belongs: "computer" }, async value => {
        if (value !== "chat" && value !== "decisions") throw new ContractError("invalid", `${REVIEW_WAY_TITLE} takes one of its choices`);
        await setWay(value);
      });
    }
  }

  const own = state.localModel;
  if (own !== undefined && own.state !== "unavailable" && s.setLocalModel !== undefined) {
    const files = state.localFiles;
    const size = files && files.total > 0 ? { downloadBytes: files.total } : {};
    put({ id: "model.local", ...(files?.at === "here" ? {} : size), section: "models", title: "Local model", help: `${own.name ?? "A small model"} runs on this environment. It answers when no provider is set up, and with no internet as you choose below. It is small: good for questions, notes and files, not for big jobs. What you write to it stays here. ${LOCAL_MODEL_LIMIT}`, apps: BOTH, kind: "toggle", value: own.state !== "off", belongs: "computer", rule: "open" }, async (value) => {
      if (typeof value !== "boolean") throw new ContractError("invalid", "Choose on or off.");
      await s.setLocalModel!(value);
    });
    // Off, and nothing of it here: there is nothing to say.
    if (files !== undefined && s.setLocalFiles !== undefined && (own.state !== "off" || files.at === "here" || ("bytes" in files && files.bytes > 0))) {
      const { value, choices } = localFilesChoices(files, own.state === "off");
      put({ id: "model.localFiles", ...size, section: "models", title: "Local model download", help: "MOSS downloads the local model once, by itself, from its own releases on GitHub, and both apps use the one copy. Its first download needs 3 GB of free space.", apps: BOTH, kind: "choice", choices, value, belongs: "computer", rule: "open" }, async (value, how) => {
        if (value === files.at) return;
        if (value !== "on" && value !== "paused" && value !== "removed" && value !== "again" && value !== "keep") throw new ContractError("invalid", "Choose download, pause or remove.");
        if (own.state === "off" && value !== "removed") throw new ContractError("invalid", "The local model is off. Turn it on first.");
        // An older phone confirms the download size alone. Only the local app confirms removal.
        const first = files.at === "here" && files.tight === true && how.localApp === true && how.confirmed;
        await s.setLocalFiles!(value, first);
      }, (value) => value === "on" && (files.at === "coming" || files.at === "here"));
    }
  } else if (own?.reason !== undefined && own.name !== undefined) {
    // This computer can't run it: said, never tried.
    put({ id: "model.local", section: "models", title: "Local model", help: "A small model that answers when no provider is set up or there is no internet.", apps: BOTH, kind: "state", value: cut(own.reason, 8192), belongs: "computer", rule: "no" });
  }

  const without = state.offline;
  if (without !== undefined && s.setOffline !== undefined) {
    const here = own?.state === "ready";
    if (here) {
      put({ id: "model.offline", section: "models", title: "When there is no internet", help: "Ask shows one card for all your chats. Never keeps your messages and sends them when the connection is back.", apps: BOTH, kind: "choice", choices: [
        { value: "ask", title: "Ask" }, { value: "always", title: "Always use the local model" }, { value: "never", title: "Never" },
      ], value: without.when, belongs: "computer", rule: "open" }, async (value) => {
        const when = WHEN_OFFLINE.find((v) => v === value);
        if (when === undefined) throw new ContractError("invalid", "Choose ask, always or never.");
        await s.setOffline!({ whenOffline: when });
      });
    }
    // (Without the local model there is nothing to choose: a run is skipped, and the bot hears of it.)
    if (here) put({ id: "model.routinesOffline", section: "models", title: "Routines with no internet", help: "A skipped run isn't made up for. The bot hears of it once the internet is back and decides what still matters.", apps: MOSS, kind: "choice", choices: [
      { value: "skip", title: "Skip" }, { value: "local", title: "Run on the local model" },
    ], value: without.routines, belongs: "computer", rule: "open" }, async (value) => {
      const routines = ROUTINES_OFFLINE.find((v) => v === value);
      if (routines === undefined) throw new ContractError("invalid", "Choose skip or local.");
      await s.setOffline!({ routines });
    });
  }

  // ---- Devices
  if (relay !== undefined) {
    const choices: SettingChoice[] = [{ value: "n0", title: "n0's public relays" }, { value: "off", title: "No relay" }, ...(relay.url !== undefined ? [{ value: "custom", title: "A server of your own" }] : [])];
    put({ id: "links.relay", section: "devices", title: "Relay", help: "When two of your devices can't connect directly, a relay carries their traffic, end-to-end encrypted.", apps: BOTH, kind: "choice", choices, value: relay.mode, belongs: "computer", rule: "open" }, async (value) => {
      if (value === "custom") {
        if (relay.url === undefined) throw new ContractError("invalid", "Set the relay server's address on this environment first");
        await s.call("device.relay.set", { mode: "custom", url: relay.url });
      } else {
        await s.call("device.relay.set", { mode: value });
      }
    });
    put({
      id: "links.relayAddress", section: "devices", title: "Relay server's address", apps: BOTH, kind: "text", value: relay.mode === "custom" ? relay.url ?? "" : "", belongs: "computer", rule: "open",
      help: "Like https://relay.example.com. Saving an address uses it. Empty: n0's public relays.",
    }, async (value) => {
      const typed = (value as string).trim();
      // (Emptied while another choice stands: that choice stays.)
      if (typed === "") { if (relay.mode === "custom") await s.call("device.relay.set", { mode: "n0" }); return; }
      const url = validRelayUrl(typed);
      if (url === undefined) throw new ContractError("invalid", RELAY_ADDRESS);
      await s.call("device.relay.set", { mode: "custom", url });
    });
  }
  if (screen !== undefined) {
    const state = !screen.available ? "Not available on this environment yet"
      : screen.os === "linux" && screen.session === "wayland" ? (screen.screenRecording ? (screen.accessibility ? "Allowed" : "Viewing only") : "Allow screen viewing on this environment")
      : screen.os !== undefined ? "Nothing to allow"
      : !screen.screenRecording ? "Screen Recording is off"
      : !screen.accessibility ? "Accessibility is off: viewing works, control doesn't" : "Allowed";
    put({ id: "screen.permissions", section: "devices", title: "Screen viewing", help: screen.os === undefined ? `On ${self.name}, allow Screen Recording for viewing and Accessibility for control in System Settings → Privacy & Security for MOSS Screen.` : "Lets your phone and your other environments watch and control this environment's screen.", apps: BOTH, kind: "state", value: state, belongs: "computer", rule: "here", hereLine: hereLine(self.name) });
  }
  // How an agent's tools reach another environment (the person's one mode, in the environments section).
  const attach = state.attach === "by-folder" ? "by-folder" : "attached";
  put({
    id: "computers.mode", section: "devices", title: "How agents reach your other environments", help: "Attached: an agent works on one environment at a time and moves when it attaches to another. By folder (Beta 1): each command runs on the environment whose folder it names.", apps: BOTH, kind: "choice",
    choices: [{ value: "attached", title: "Attached" }, { value: "by-folder", title: "By folder (Beta 1)" }], value: attach, belongs: "person", rule: "open",
  }, async (value) => {
    await s.setAttach(value as "attached" | "by-folder");
  });
  putToolType(parts.toolType);

  // ---- MOSS's coding agent
  const coding = parts.coding;
  if (coding && s.coding) {
    const c = s.coding;
    const at = { section: "coding", apps: CODE } as const;
    const told = "Its rules and what it should know of you. A project's own file counts more. It counts from your next message.";
    if (coding.instructions === undefined) put({ ...at, id: "coding.instructions", title: "Instructions for every project", help: told, kind: "state", value: "Too long to change here", belongs: "computer", rule: "no" });
    else put({ ...at, id: "coding.instructions", title: "Instructions for every project", help: told, kind: "text", value: coding.instructions, belongs: "computer", rule: "open" }, async (value) => { await c.setInstructions(value as string); });
    put({ ...at, id: "coding.memory", title: "Memory", help: "MOSS's agent notes what is worth knowing of a project and reads it in the next session there. A session takes the change when it starts.", kind: "toggle", value: coding.memory, belongs: "computer", rule: "open" }, async (value) => { await c.setMemory(value as boolean); });
    put({ ...at, id: "coding.branchPrefix", title: "New branches start with", help: "The branch of a new worktree, like moss/quiet-river. Empty: only the name.", kind: "text", value: coding.branchPrefix, belongs: "person", rule: "open" }, async (value) => { await c.setBranchPrefix(value as string); });
    if (coding.statusLabels !== undefined && c.setStatusLabels) put({
      ...at, id: "coding.statusLabels", title: "Session status labels", kind: "toggle", value: coding.statusLabels, belongs: "computer", rule: "open",
      help: "After a reply from MOSS’s coding agent, a light model on the same provider picks a label for grouping. Up to 60 requests an hour. Your own label comes first.",
    }, async (value) => c.setStatusLabels!(value as boolean));
    put({ ...at, id: "coding.transcript", title: "New sessions show", help: "How much of an agent's work stands between its answers. Each session has its own choice in its menu, and Ctrl+O changes it.", kind: "choice", choices: TRANSCRIPT_VIEWS, value: coding.transcript, belongs: "computer", rule: "open" }, async (value) => {
      const view = TRANSCRIPT_VIEWS.find((v) => v.value === value)?.value;
      if (view === undefined) throw new ContractError("invalid", "New sessions show takes one of its choices");
      await c.setTranscript(view);
    });
  }

  if (state.talks !== undefined && s.setTalks !== undefined) {
    put({
      id: "talks.enabled", section: "coding", title: "Talk with your agents", help: "A wave beside the microphone opens a talk with the session: you speak, its answer is said aloud, and one press ends it.",
      apps: CODE, kind: "toggle", value: state.talks, belongs: "computer", rule: "open",
    }, async (value) => { await s.setTalks!(value as boolean); });
  }

  // ---- Appearance
  if (state.zone) {
    put({ id: "ui.timeZone", section: "appearance", title: "Routine time zone", help: "Automatic follows the last device you used. Choose a city to keep its time when you travel.", apps: BOTH,
      kind: "choice", choicesFrom: "timeZones", value: state.zone.pin, belongs: "person", rule: "open" }, async value => {
      if (typeof value !== "string") throw new ContractError("invalid", "Choose a time zone.");
      s.zone!.pin(value);
    });
    put({ id: "ui.deviceTimeZone", section: "appearance", title: "Last device time zone", apps: BOTH,
      kind: "state", value: state.zone.device, belongs: "person", rule: "no" });
  }
  put({ id: "ui.appearance", section: "appearance", title: "Light or dark", apps: BOTH, kind: "choice", choices: [{ value: "light", title: "Light" }, { value: "dark", title: "Dark" }, { value: "system", title: "System" }], value: ui?.appearance ?? "system", belongs: "computer", rule: "open" }, async (value) => {
    await s.call("ui.set", { patch: { appearance: value } });
  });
  const themes = (pluginUi?.plugins ?? []).flatMap((p) => p.themes.map((t) => ({ value: `${p.pluginId}#${t.id}`, title: cut(p.themes.length > 1 ? `${pluginName(p.pluginId)}: ${t.id}` : pluginName(p.pluginId), 200) })));
  if (themes.length > 0) {
    put({ id: "ui.theme", section: "appearance", title: "Theme", help: "Themes are plugins: install one and it shows here.", apps: CODE, kind: "choice", choices: themes, value: ui?.globalTheme ?? themes[0]!.value, belongs: "computer", rule: "open" }, async (value) => {
      await s.call("ui.set", { patch: { globalTheme: value } });
    });
  }
  const mac = self.os === "macos", keys = mac ? "Command, Option and Shift" : "Ctrl, Alt and Shift";
  put({ id: "ui.newSessionKey", section: "appearance", title: "Key for a new session", help: `Hold ${keys} and press the letter, wherever you are. MOSS Code opens on a new session.${mac ? " A Mac doesn't say when another program has the same key; then both hear it." : ""}`, apps: CODE, kind: "choice", choices: [{ value: "off", title: "Off" }, ...[..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"].map((k) => ({ value: k, title: k }))], value: ui?.newSessionKey ?? (mac ? "off" : "N"), belongs: "computer", rule: "open" }, async (value) => {
    await s.call("ui.set", { patch: { newSessionKey: value } });
  });
  if (state.keyTaken && ui?.newSessionKey !== "off") put({ id: "ui.newSessionKeyTaken", section: "appearance", title: "Another program has this key", apps: CODE, kind: "state", value: "Pick another letter", belongs: "computer", rule: "no" });
  put({ id: "ui.codeTheme", section: "appearance", title: "Colours of code", apps: CODE, kind: "choice", choices: CODE_THEME_IDS.map((id) => ({ value: id, title: CODE_THEMES[id].title })), value: ui?.codeTheme ?? "theme", belongs: "computer", rule: "open" }, async (value) => {
    await s.call("ui.set", { patch: { codeTheme: value } });
  });
  put({ id: "ui.codeFont", section: "appearance", title: "Font of code", help: "The name of a font on this environment, like JetBrains Mono. Empty: MOSS Code's own.", apps: CODE, kind: "text", value: ui?.codeFont ?? "", belongs: "computer", rule: "open" }, async (value) => {
    const font = (value as string).trim();
    if (!CODE_FONT.test(font)) throw new ContractError("invalid", "Type a font's name, like JetBrains Mono");
    await s.call("ui.set", { patch: { codeFont: font } });
  });
  const langs = new Set<string>(["en-US"]);
  for (const p of pluginUi?.plugins ?? []) for (const l of p.locales) langs.add(l.lang);
  put({ id: "ui.language", section: "appearance", title: "Language", help: "For the app, the cards and the bots' replies to you.", apps: BOTH, kind: "choice", choices: [...langs].map((l) => ({ value: l, title: LANGUAGE_NAMES[l] ?? l })), value: ui?.language ?? "en-US", belongs: "computer", rule: "open" }, async (value) => {
    await s.call("ui.set", { patch: { language: value } });
  });

  // ---- What this computer's desktop tells of coding sessions.
  const desk = s.coding?.setNotices;
  if (parts.coding?.notices !== undefined && desk) put({ id: "coding.notices", section: "notifications", apps: CODE, title: "Tell me about coding sessions", help: "Your system's own notification, while the session isn't in front of you. It says which session, never what was said. While MOSS Code is open and you are at this environment, your phone stays quiet about it.", kind: "choice", choices: [...DESK_LEVELS], value: parts.coding.notices, belongs: "computer", rule: "open" }, async (value) => {
    const level = DESK_LEVELS.find((l) => l.value === value)?.value;
    if (level === undefined) throw new ContractError("invalid", "Tell me about coding sessions takes one of its choices");
    await desk(level);
  });

  // ---- Phone notifications, owned by this environment.
  if (state.alerts && !state.alerts.ready) {
    put({ id: "push.setup", section: "notifications", title: "Notifications need a set-up step", apps: BOTH,
      kind: "state", value: "Open the paired app and check notification access.", belongs: "computer", rule: "no" });
  }
  alertToggle("enabled", "Phone notifications");
  alertToggle("message", "Messages from bots and agents on your phone");
  alertToggle("agent-finished", "Agent finishes on your phone");
  alertToggle("attention", "Questions and approvals on your phone");
  alertToggle("approvals", "Answer approvals on your phone", undefined, "Off: an approval waits until you answer it on an environment. Questions still reach your phone.");
  for (const session of state.alerts?.sessions ?? []) {
    alertToggle("session." + session.id, ("Phone alerts for " + session.title).slice(0, 200));
  }
  for (const bot of bots) alertToggle("bot." + bot.id, ("Phone alerts for " + (plainText(bot.name) || bot.id)).slice(0, 200), bot.id);

  // ---- The plugins' declared settings: account and device fields here; bot fields under each bot.
  const later: OwnSetting[] = [];
  for (const { pluginId, views } of parts.fields) {
    for (const v of views) {
      if (v.hidden === true) continue;
      const place = pluginPlace(pluginId, v.key, v.page);
      const field = pluginField(pluginId, v);
      if (place === "skip" || field === undefined) continue;
      const value = v.type === "secret" ? undefined : shownValue(v);
      if (v.type !== "secret" && v.value !== undefined && value === undefined) continue;
      const help = plainText(v.description);
      const entry: SettingsRecordEntry = {
        id: `plugin:${pluginId}.${v.key}`, section: place.section, title: cut(plainText(v.title) || v.key, 200), ...(help ? { help: cut(help, 1000) } : {}),
        apps: place.apps, ...field, ...(v.type === "secret" ? { set: v.set } : { value: value ?? null }),
        belongs: v.scope === "device" ? "computer" : "person",
        // A value that feeds what the plugin runs or reaches asks on a card first: changed on the plugin's own page.
        rule: v.asks === true ? "no" : "open",
      };
      const setter: OwnSetting["set"] = v.asks === true ? undefined : async (val, how) => {
        const r = (await s.call("plugin.settings.set", { id: pluginId, key: v.key, value: val, ...(how.hand ? { byHand: true } : {}) })) as { applied?: boolean };
        if (r?.applied === false) throw new ContractError("refused", `${entry.title} asks on a card on ${self.name} first`);
      };
      (place.section.startsWith("plugin:") ? later : out).push({ entry, ...(setter ? { set: setter } : {}) });
    }
  }

  // ---- Tools: one entry per plugin, for all of its tools (each tool's own value stays on the Tools page).
  for (const p of state.tools ?? parts.tools ?? []) {
    const values = new Set(p.tools.map((t) => t.permission));
    put({
      id: `tools:${p.pluginId}`, section: "tools", title: cut(p.name || p.pluginId, 200), help: "What every tool of this plugin may do. Ask follows the environment's level; a connector's tool asks on a card at every level below fully automatic.", apps: BOTH, kind: "choice",
      choices: [{ value: "allow", title: "Always allow" }, { value: "ask", title: "Ask" }, { value: "deny", title: "Always block" }],
      // Tools set apart read as none of the three.
      value: values.size === 1 ? [...values][0]! : null, belongs: "person", rule: "open",
    }, async (value) => {
      await s.call("tool.setPermission", { server: p.server, permission: value });
    });
  }

  // ---- The apps OpenSky asked about, each with the person's answer (they fill up as the cards are answered).
  if (state.smallWindow !== undefined && s.setSmallWindow !== undefined) {
    put({
      id: "computer.smallWindow", section: APP_ACCESS_SECTION, title: "Small window while an agent uses your screen", help: "The window with its conversation goes small in a corner, above the others, so you can follow the work and stop it. It is back at its size when the agent is done.",
      apps: BOTH, kind: "toggle", value: state.smallWindow, belongs: "computer", rule: "open",
    }, async (value) => { await s.setSmallWindow!(value as boolean); });
  }
  if (state.attachedPointer !== undefined && s.setAttachedPointer !== undefined) {
    put({
      id: "computer.attachedPointer", section: APP_ACCESS_SECTION, title: "Show a pointer in attached apps",
      apps: BOTH, kind: "toggle", value: state.attachedPointer, belongs: "computer", rule: "open",
    }, async (value) => { await s.setAttachedPointer!(value as boolean); });
  }
  const proxy = state.browserProxy;
  if (proxy !== undefined && s.setBrowserProxy !== undefined) {
    const save = s.setBrowserProxy;
    put({
      id: "browser.proxy", section: APP_ACCESS_SECTION, title: "Proxy for MOSS's browser", apps: BOTH, kind: "choice", value: proxy.mode, belongs: "computer", rule: "open",
      choices: [{ value: "off", title: "No proxy" }, { value: "system", title: "This system's proxy" }, ...(proxy.address === "" ? [] : [{ value: "explicit", title: "Your own address" }])],
      help: "How the pages of the built-in browser reach the internet. Pages that are open take a change at once. Your local network is always reached directly.",
    }, async (value) => {
      if (value === "explicit" && proxy.address === "") throw new ContractError("invalid", PROXY_ADDRESS);
      await save({ mode: value as BrowserProxyRow["mode"], address: proxy.address });
    });
    put({
      id: "browser.proxyAddress", section: APP_ACCESS_SECTION, title: "Your proxy's address", apps: BOTH, kind: "text", value: proxy.address, belongs: "computer", rule: "open",
      help: "Like http://192.168.1.5:3128 or socks5://proxy.example:1080. Saving an address turns it on. Empty: none.",
    }, async (value) => {
      const address = (value as string).trim();
      if (address === "") return save({ mode: proxy.mode === "explicit" ? "off" : proxy.mode, address: "" });
      const refused = proxyAddressRefused(address);
      if (refused !== undefined) throw new ContractError("invalid", refused);
      await save({ mode: "explicit", address });
    });
  }
  const browser = state.ownBrowser;
  if (browser !== undefined) {
    put({
      id: OPENSKY_ROWS.connect, section: APP_ACCESS_SECTION, title: `Connect ${browser.name}`, apps: BOTH, kind: "toggle", value: browser.on, belongs: "computer", rule: "open",
      help: `Agents then work in ${browser.name} on ${self.name} in tabs of their own, behind your windows. Turning it on opens the page of ${browser.extension} there, where you add it.${browser.review === true ? " The extension is being reviewed: until that is done, its page there shows the version before." : ""}`,
    }, async (value) => { await s.setOwnBrowser?.(value === true); });
    if (browser.on) put({
      id: OPENSKY_ROWS.extension, section: APP_ACCESS_SECTION, title: browser.extension, apps: BOTH, kind: "state",
      value: browser.connected ? "Connected" : browser.review === true ? "The extension is being reviewed" : `Waiting: add it in ${browser.name} on ${self.name}`, belongs: "computer", rule: "no",
    });
  }
  if (state.whileLocked !== undefined) put({
    id: OPENSKY_ROWS.locked, section: APP_ACCESS_SECTION, title: "See apps while this Mac is locked", apps: BOTH, kind: "toggle", value: state.whileLocked, belongs: "computer", rule: "open",
    help: "Bots and agents can still look at the apps you allowed and use their menus. Clicking and typing in them waits until you unlock it.",
  }, async (value) => { await s.setWhileLocked?.(value === true); });
  if (state.unlockWho.length > 0) put({
    id: OPENSKY_ROWS.unlockWho, section: APP_ACCESS_SECTION, title: "May unlock this Mac", apps: BOTH, kind: "choice",
    help: `You chose Always allow on their card. They unlock ${self.name} without asking you, and it is locked again when they are done. When you remove the last one, the password is deleted too.`,
    choices: [{ value: "who", title: cut(state.unlockWho.map((w) => w.name).join(", "), 200) }, ...state.unlockWho.slice(0, 63).map((w) => ({ value: w.holder, title: cut(`Remove ${w.name}`, 200) }))],
    value: "who", belongs: "computer", rule: "open",
  }, async (value) => { if (value !== "who") await s.takeUnlock?.(value as string); });
  if (state.questionWho.length > 0) put({
    id: OPENSKY_ROWS.questionWho, section: APP_ACCESS_SECTION, title: "May answer macOS", apps: BOTH, kind: "choice",
    help: `You chose Always allow on their card. They answer macOS's questions on ${self.name} without asking you: MOSS can then open programs and give them access to this Mac. Passwords stay yours.`,
    choices: [{ value: "who", title: cut(state.questionWho.map((w) => w.name).join(", "), 200) }, ...state.questionWho.slice(0, 63).map((w) => ({ value: w.holder, title: cut(`Remove ${w.name}`, 200) }))],
    value: "who", belongs: "computer", rule: "open",
  }, async (value) => { if (value !== "who") await s.takeQuestion?.(value as string); });
  if (state.unlockKept) put({
    id: OPENSKY_ROWS.unlock, section: APP_ACCESS_SECTION, title: "Password to unlock this Mac", help: `Kept on ${self.name} alone. MOSS types it at the lock screen only for a bot or session you chose Always allow for.`, apps: BOTH, kind: "choice",
    choices: [{ value: "kept", title: "Kept" }, { value: "removed", title: "Delete" }], value: "kept", belongs: "computer", rule: "open",
  }, async (value) => { if (value === "removed") await s.forgetUnlock?.(); });
  for (const a of state.apps ?? []) {
    put({
      id: a.row, section: APP_ACCESS_SECTION, title: cut(a.name, 200), ...(a.help !== undefined ? { help: a.help } : {}), apps: BOTH, kind: "choice",
      choices: APP_ACCESS_ANSWERS.map((value) => ({ value, title: APP_ANSWER_TITLES[value] })),
      value: a.answer, belongs: "computer", rule: "open",
    }, async (value) => {
      s.setApp?.(a.row, value as AppAccessAnswer);
    });
  }

  if (state.telemetry && s.telemetry) {
    const { available, values } = state.telemetry;
    const common = { section: "telemetry", apps: BOTH, belongs: "computer" } as const;
    for (const key of categories) {
      const [title, help] = switches[key];
      put({ ...common, id: `telemetry.${key}`, title, help, kind: "toggle", value: available && values[key] === true,
        rule: available ? "open" : "no" }, async value => {
        if (typeof value !== "boolean") throw new ContractError("invalid", "Choose on or off.");
        s.telemetry!.set(key, value);
      });
    }
    put({ ...common, id: "telemetry.preview", title: "Show what would be sent", kind: "state", rule: "no",
      value: available ? "Only combined totals are kept. Individual reports cannot be deleted." : "Reporting is unavailable. Nothing is sent.",
      choicesFrom: "telemetry.preview" });
  }

  // ---- Approval level.
  put({
    id: "computer.level", section: "levels", title: `${self.name}'s level`, apps: BOTH, kind: "choice",
    belongs: "computer", rule: "level", ...botLevelSetting(self.level, self.heldBot),
  }, async (value, how) => {
    const level = value as Level;
    await s.setLevel(level, how.terminal ? "terminal" : how.confirmed ? "confirmed" : undefined);
  });

  if (s.setCodingStart !== undefined) {
    const start = self.codingStart ?? self.level;
    const set = s.setCodingStart;
    put({
      id: "coding.startLevel", section: "levels", title: "New coding sessions start at", apps: CODE, kind: "choice",
      help: "Applies to new coding sessions on this environment. Existing sessions keep their own level.",
      choices: LEVELS.map((value) => ({ value, title: LEVEL_TITLES[value], ...(levelAbove(value, start) ? { confirm: true as const } : {}) })),
      value: start, belongs: "computer", rule: "level",
    }, (value, how) => set(value as Level, how.terminal ? "terminal" : how.confirmed ? "confirmed" : undefined));
  }

  if (state.agentsPerBot !== undefined && s.setAgentsPerBot !== undefined) {
    put({
      id: "bots.agentsPerBot", section: "levels", title: AGENTS_PER_BOT_TITLE, help: "How many agents one bot, or one coding session with Many agents on, may have working at once.", apps: BOTH, kind: "number",
      min: AGENTS_PER_BOT_MIN, max: AGENTS_PER_BOT_MAX, value: state.agentsPerBot, belongs: "computer", rule: "open",
    }, async (value) => {
      if (!Number.isInteger(value)) throw new ContractError("invalid", `${AGENTS_PER_BOT_TITLE} takes a whole number from ${AGENTS_PER_BOT_MIN} to ${AGENTS_PER_BOT_MAX}`);
      await s.setAgentsPerBot!(value as number);
    });
  }

  if (state.helperLimit !== undefined && s.setHelperLimit !== undefined) {
    put({
      id: "bots.helperLimit", section: "levels", title: "Helpers across sessions", apps: BOTH, kind: "number",
      help: "How many helpers can work at once across all coding sessions and chats on this environment. Each session can run up to 20.",
      min: 1, max: MAX_HELPERS, value: state.helperLimit, belongs: "computer", rule: "open",
    }, async (value) => {
      if (!Number.isInteger(value)) throw new ContractError("invalid", `Choose a whole number from 1 to ${MAX_HELPERS}.`);
      await s.setHelperLimit!(value as number);
    });
  }

  // ---- The plugins' own sections, then each bot this environment runs (MOSS's bot pages).
  out.push(...later);
  const byModel = new Map(parts.modes.map((m) => [m.id, m]));
  const variants = new Map<string, SettingChoice[]>();
  for (const m of parts.modes) {
    if (!m.variantOf) continue;
    const base = m.variantOf.model;
    const choices = variants.get(base) ?? [];
    choices.push({ value: m.id, title: labelOf(m.variantOf.label) });
    variants.set(base, choices);
  }
  for (const bot of bots) {
    const section = `bot:${bot.id}`;
    const belongs = { bot: bot.id };
    const name = cut(plainText(bot.name) || bot.id, 200);
    put({ id: `bot:${bot.id}.name`, section, title: `${name}: name`, apps: MOSS, kind: "text", value: plainText(bot.name), belongs, rule: "open" }, async (value) => {
      if (typeof value !== "string" || value.trim() === "" || value.length > 80) throw new ContractError("invalid", "A bot's name is 1 to 80 characters");
      await s.call("bot.edit", { id: bot.id, patch: { name: value } });
    });
    const running = byModel.get(bot.model ?? model ?? "");
    const base = running?.variantOf?.model ?? running?.id;
    const speeds = base === undefined ? undefined : variants.get(base);
    // As on the desktop, a speed is a model variant. Clear an incompatible effort in the same edit.
    const chooseModel = async (value: SettingValue) => {
      const next = typeof value === "string" && value !== "" ? value : null;
      const chosen = byModel.get(next ?? model ?? "");
      const clear = bot.effort !== undefined && chosen !== undefined && !chosen.efforts.includes(bot.effort);
      await s.call("bot.edit", { id: bot.id, patch: { model: next, ...(clear ? { effort: null } : {}) } });
    };
    put({ id: `bot:${bot.id}.model`, section, title: `${name}: model`, help: "None: your default model.", apps: MOSS, kind: "choice", choicesFrom: "models", value: bot.model ?? null, belongs, rule: "open" }, chooseModel);
    if (running && base && speeds && byModel.has(base)) {
      put({ id: `bot:${bot.id}.speed`, section, title: `${name}: speed`, apps: MOSS, kind: "choice", belongs, rule: "open",
        choices: [{ value: base, title: "Standard" }, ...speeds.slice(0, 63)], value: running.id }, chooseModel);
    }
    if (running?.efforts.length) {
      put({ id: `bot:${bot.id}.effort`, section, title: `${name}: effort`, apps: MOSS, kind: "choice", belongs, rule: "open",
        choices: [{ value: "default", title: "Default" }, ...running.efforts.map((value) => ({ value, title: labelOf(value) }))],
        value: bot.effort ?? "default" }, async (value) => {
        await s.call("bot.edit", { id: bot.id, patch: { effort: value === "default" ? null : value } });
      });
    }
    // Only named traits are settings. The record's stable seed and any other
    // traits are kept by bot.edit, never supplied by a remote caller.
    for (const [key, label, options] of [
      ["shape", "shape", BOT_FACE_SHAPES], ["color", "colour", BOT_FACE_COLORS],
      ["eyes", "eyes", BOT_FACE_EYES], ["temper", "temper", BOT_FACE_TEMPERS],
    ] as const) {
      put({ id: `bot:${bot.id}.${key}`, section, title: `${name}: ${label}`, apps: MOSS, kind: "choice",
        choices: options.map((value) => ({ value, title: value === "dot" ? "Dots" : value.charAt(0).toUpperCase() + value.slice(1) })),
        value: bot.face?.[key] ?? null, belongs, rule: "open" }, async (value) => {
        if (!options.some((option) => option === value)) throw new ContractError("invalid", "Unknown face trait");
        await s.call("bot.edit", { id: bot.id, patch: { face: { [key]: value } } });
      });
    }
    put({ id: `bot:${bot.id}.material`, section, title: `${name}: material`, apps: MOSS, kind: "choice",
      choices: BOT_FACE_MATERIALS.map((value) => ({ value, title: value.charAt(0).toUpperCase() + value.slice(1) })),
      value: bot.face?.material ?? "flat", belongs, rule: "open" }, async (value) => {
      await s.call("bot.edit", { id: bot.id, patch: { face: { material: value } } });
    });
    putToolType(bot.toolType, bot.id);
    put({ id: `bot:${bot.id}.visualAnswers`, section, title: `${name}: visual answers`, help: "Links, photos, maps and sessions in its replies.", apps: MOSS, kind: "toggle", value: bot.visualAnswers !== false, belongs, rule: "open" }, async (value) => {
      await s.call("bot.edit", { id: bot.id, patch: { visualAnswers: value } });
    });
    put({ id: `bot:${bot.id}.ownWork`, section, title: `${name}: sets routines by itself`, help: "It sets a routine without being asked, for what is worth watching or doing again. Off: it sets one only when you ask, and those it made with no message from you wait.", apps: MOSS, kind: "toggle", value: bot.ownWork !== false, belongs, rule: "open" }, async (value) => {
      await s.call("bot.edit", { id: bot.id, patch: { ownWork: value } });
    });
    if (bot.lan !== undefined) put({ id: `bot:${bot.id}.lan`, section, title: `${name}: local network`, help: "Its pages may open what is on your network, like a router or a printer, and this environment at its network address.", apps: MOSS, kind: "toggle", value: bot.lan, belongs, rule: "open" }, async (value) => {
      if (typeof value !== "boolean") throw new ContractError("invalid", "Choose on or off.");
      await s.call("bot.setUserLayer", { id: bot.id, patch: { lan: value ? true : null } });
    });
    for (const { pluginId, bots: per } of parts.botFields) {
      for (const v of per[bot.id] ?? []) {
        if (v.scope !== "bot" || v.hidden === true || v.asks === true || v.idle === true) continue;
        const field = pluginField(pluginId, v, bot.id);
        const value = v.type === "secret" ? undefined : shownValue(v);
        if (field === undefined || (v.type !== "secret" && v.value !== undefined && value === undefined)) continue;
        put({
          id: `bot:${bot.id}.plugin:${pluginId}.${v.key}`, section, title: cut(`${name}: ${plainText(v.title) || v.key}`, 200), apps: MOSS, ...field,
          ...(v.type === "secret" ? { set: v.set } : { value: value ?? null }), belongs, rule: "open",
        }, async (val, how) => {
          const r = (await s.call("plugin.settings.set", { id: pluginId, key: v.key, value: val, bot: bot.id, ...(how.hand ? { byHand: true } : {}) })) as { applied?: boolean };
          if (r?.applied === false) throw new ContractError("refused", `${name}'s setting asks on a card on ${self.name} first`);
        });
      }
    }
  }
  return out;
}
