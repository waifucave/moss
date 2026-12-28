// A pretend world for the whole-window screens: every part's manifest read as the runtime reads it, each component
// from its part's client module, and a mock core and plugin API answering from the parts' own fixtures. A screen
// mounts `<Spot name="app.root">` in it, so what shows is the default shell on the runtime, each spot filled by the
// entry the resolution rules pick, exactly as lane E's runtime will mount it.
//
// The world counts the calls still in flight, so the gallery says it is ready only once every screen has drawn its
// data (`whenIdle`).
import { NOW } from "./clock";
import { type TestEntry as UiEntry, type TestRuntime as UiRuntime, card, catalogSpot, computerView, deviceView, emitLayerMessage, fakeApi, pluginDetail, pluginSummary, runtimeWith } from "@waifucave/moss-plugin-sdk/ui/testing";
import type { ActivityView, BotView, CardMeta, ComputerView, DeviceView, PluginApi, PluginSummary, PointEntry, SessionView } from "@waifucave/moss-plugin-sdk";
import type { CodeRoutineView, CoreClient, ProjectView } from "@waifucave/moss-plugin-sdk/ui";
import type { EntryComponent } from "../client/local";

/** A running plugin's UI as `plugin.ui` lists it: its themes and string tables, the rest left plain. */
const uiPluginView = (pluginId: string, themes: { id: string; file: string }[] = [], locales: { lang: string; file: string }[] = []) =>
  ({ pluginId, name: pluginId, treeHash: "sha256-test", layer: pluginId.split("/")[0]!, assetBase: `moss-asset://${pluginId}/`, ui: [] as Record<string, unknown>[], themes, locales, bots: "all" as const });
import archiveManifest from "../../archive/moss.json";
import * as archiveClient from "../../archive/client/index";
import { ARCHIVED, HISTORY as ARCHIVE_HISTORY } from "../../archive/gallery/fixtures";
import characterManifest from "../../character/moss.json";
import * as characterClient from "../../character/client/index";
import composerManifest from "../../composer/moss.json";
import * as composerClient from "../../composer/client/index";
import { SampleMicrophone } from "../../canvas/gallery/microphone";
import { MODELS } from "../../composer/gallery/stories";
import conversationManifest from "../../conversation/moss.json";
import * as conversationClient from "../../conversation/client/index";
import type { CoreEvent } from "../../conversation/client/project";
import type { ConversationItem } from "../../conversation/client/types";
import { ACCESS_CARDS, APPROVAL_PENDING_CARD, SEALED_CARDS, WAITING_CARDS } from "../../conversation/gallery/fixtures";
import { mockRuntime } from "../../conversation/gallery/mock-runtime";
import panelDiffManifest from "../../panel-diff/moss.json";
import * as panelDiffClient from "../../panel-diff/client/index";
import { FILES } from "../../panel-diff/gallery/fixtures";
import panelFilesManifest from "../../panel-files/moss.json";
import * as panelFilesClient from "../../panel-files/client/index";
import { LISTING, OPEN_FILE, ROOT } from "../../panel-files/gallery/fixtures";
import { fakeBrowser } from "../../browser-view/gallery/fake-api";
import { tabView } from "../../browser-view/gallery/fixtures";
import panelTerminalManifest from "../../panel-terminal/moss.json";
import * as panelTerminalClient from "../../panel-terminal/client/index";
import { FEED } from "../../panel-terminal/gallery/fixtures";
import panelManifest from "../../panel/moss.json";
import * as panelClient from "../../panel/client/index";
import { CHAT_FILES, FILES as LIBRARY_FILES, NOW as LIBRARY_NOW, previewOf as libraryPreview, textOf as libraryText } from "../../panel/gallery/library-fixtures";
import { SESSION as SESSION_COLUMN, TASK_INSIDE, TASKS } from "../../panel/gallery/fixtures";
import pluginIndexManifest from "../../plugin-index/moss.json";
import * as pluginIndexClient from "../../plugin-index/client/index";
import { CONNECTORS, ENTRIES as INDEX_ENTRIES, INDEXES } from "../../plugin-index/gallery/fixtures";
import settingsManifest from "../../settings/moss.json";
import * as settingsClient from "../../settings/client/index";
import { LOG_LINES, VALUES as SETTINGS } from "../../settings/gallery/fixtures";
import sidebarManifest from "../../sidebar/moss.json";
import * as sidebarClient from "../../sidebar/client/index";
import { portrait } from "../../sidebar/gallery/fixtures";
import shellManifest from "../moss.json";
import * as shellClient from "../client/index";

// -------------------------------------------------------------------------------------------------
// The parts, as the runtime reads them
// -------------------------------------------------------------------------------------------------

interface Manifest {
  capabilities?: string[];
  contributes: { ui: Record<string, unknown>[] };
}

const PARTS: { dir: string; manifest: Manifest; client: Record<string, unknown> }[] = [
  { dir: "shell", manifest: shellManifest as Manifest, client: shellClient },
  { dir: "character", manifest: characterManifest as Manifest, client: characterClient },
  { dir: "sidebar", manifest: sidebarManifest as Manifest, client: sidebarClient },
  { dir: "conversation", manifest: conversationManifest as Manifest, client: conversationClient },
  { dir: "composer", manifest: composerManifest as Manifest, client: composerClient },
  { dir: "panel", manifest: panelManifest as Manifest, client: panelClient },
  { dir: "panel-terminal", manifest: panelTerminalManifest as Manifest, client: panelTerminalClient },
  { dir: "panel-diff", manifest: panelDiffManifest as Manifest, client: panelDiffClient },
  { dir: "panel-files", manifest: panelFilesManifest as Manifest, client: panelFilesClient },
  { dir: "settings", manifest: settingsManifest as Manifest, client: settingsClient },
  { dir: "plugin-index", manifest: pluginIndexManifest as Manifest, client: pluginIndexClient },
  { dir: "archive", manifest: archiveManifest as Manifest, client: archiveClient },
  // The voice plugin's microphone, which every session's box has in the app, and its button under an answer; the sample only draws them.
  { dir: "voice", manifest: { contributes: { ui: [{ spot: "composer.action", key: "voice", id: "talk", component: "TalkButton" }, { spot: "conversation.message.action", id: "speak", title: "Speak", icon: "assets/speak.svg", call: "speak", on: "assistant" }] } }, client: { TalkButton: SampleMicrophone } },
];

/** A `ui` entry's own keys; the rest are its spot's fields (title, icon, opens…). */
const UI_KEYS = new Set(["spot", "id", "key", "order", "when", "component", "web", "style", "hide", "window", "declares"]);

/** A part's `ui` entries as the runtime holds them. */
export function entriesOf(pluginId: string, manifest: Manifest, source: UiEntry["source"] = "bundled"): UiEntry[] {
  return manifest.contributes.ui.map((ui) => {
    const fields = Object.fromEntries(Object.entries(ui).filter(([k]) => !UI_KEYS.has(k)));
    return {
      pluginId,
      id: typeof ui.id === "string" ? ui.id : (ui.spot as string),
      spot: ui.spot as string,
      ...(typeof ui.key === "string" ? { key: ui.key } : {}),
      ...(typeof ui.order === "number" ? { order: ui.order } : {}),
      ...(ui.when ? { when: ui.when as UiEntry["when"] } : {}),
      ...(typeof ui.component === "string" ? { component: ui.component } : {}),
      ...(ui.hide === true ? { hide: true } : {}),
      ...(Object.keys(fields).length ? { fields } : {}),
      source,
      enabledAt: 0,
    };
  });
}

export const BUNDLED: { pluginId: string; capabilities: string[]; entries: UiEntry[]; client: Record<string, unknown> }[] = PARTS.map((p) => ({
  pluginId: `moss/${p.dir}`,
  capabilities: p.manifest.capabilities ?? [],
  entries: entriesOf(`moss/${p.dir}`, p.manifest),
  client: p.client,
}));

/** The library's sample files, at the world's own time. */
const LIBRARY = [...LIBRARY_FILES, ...CHAT_FILES].map((f) => ({ ...f, at: f.at - LIBRARY_NOW + NOW }));
/** A world with chats has what they made in the library too. */
export const WITH_CHAT_FILES: Handlers = { "library.list": ({ query }) => ({ items: LIBRARY.filter((f) => !query || f.name.includes(query)).sort((a, b) => b.at - a.at), more: false, asking: false }) };

// -------------------------------------------------------------------------------------------------
// In flight
// -------------------------------------------------------------------------------------------------

/** How long no call may have been in flight before the world is idle: a call's answer sets state, and the part's next call comes
 *  from its effect after that render, which on a loaded runner (happy-dom, many stories) takes well over a few ms. */
const IDLE_GRACE_MS = 300;
let pending = 0;
const idleWaiters = new Set<() => void>();
/** The calls in flight, by method, for a gallery that never goes quiet to name them (shoot.mjs prints them). */
const inFlight = new Map<string, number>();
const started = new Map<string, number>();
(globalThis as { __galleryInFlight?: () => string[] }).__galleryInFlight = () => [
  ...[...inFlight].map(([m, n]) => `${m} ×${n} in flight`),
  ...[...started].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([m, n]) => `${m} ×${n} so far`),
];

/** How many calls of one method the world has begun (its rows read it). */
export function callsBegun(method: string): number {
  return started.get(method) ?? 0;
}

function track<T>(p: Promise<T>, method = "(a world timer)"): Promise<T> {
  pending++;
  inFlight.set(method, (inFlight.get(method) ?? 0) + 1);
  started.set(method, (started.get(method) ?? 0) + 1);
  const done = () => {
    const left = (inFlight.get(method) ?? 1) - 1;
    if (left > 0) inFlight.set(method, left);
    else inFlight.delete(method);
    pending--;
    if (pending === 0) setTimeout(() => pending === 0 && idleWaiters.forEach((w) => w()), IDLE_GRACE_MS);
  };
  p.then(done, done);
  return p;
}

/** Resolves once no world call has been in flight for a moment. */
export function whenIdle(): Promise<void> {
  return new Promise((resolve) => {
    const check = () => {
      if (pending > 0) return;
      idleWaiters.delete(check);
      resolve();
    };
    idleWaiters.add(check);
    setTimeout(check, IDLE_GRACE_MS);
  });
}

/** The answer of a call that stays open while the story shows. */
export const OPEN = Symbol("open");
const later = <T,>(value: T, method?: string): Promise<T> => track(new Promise((r) => setTimeout(() => r(value), 0)), method);
const fail = (message: string, method?: string): Promise<never> => track(new Promise((_r, reject) => setTimeout(() => reject(new Error(message)), 0)), method);

// -------------------------------------------------------------------------------------------------
// The data
// -------------------------------------------------------------------------------------------------

export { NOW };

const bot = (id: string, name: string, extra: Partial<BotView> = {}): BotView => ({ id, name, model: "openai/gpt-6", effort: "medium", userLayer: [], state: "idle", computer: "Studio", mainSession: `s_${id}`, ...extra });

export const BOTS: BotView[] = [
  bot("alpha", "Alpha", { portrait: portrait("A", "#8ccbf0", "#3d7fb0"), state: "thinking", theme: "alpha#alpha-tab", userLayer: ["theme"] }),
  bot("luna", "Luna", { portrait: portrait("L", "#c9a7f2", "#6f4ab0") }),
  bot("juniper", "Juniper"),
  bot("mira", "Mira", { portrait: portrait("M", "#f6b8a0", "#b0583d") }),
];

const session = (id: string, extra: Partial<SessionView>): SessionView => ({ id, kind: "agent", computer: "Studio", status: "idle", startedAt: NOW - 3_600_000, updatedAt: NOW - 600_000, ...extra });

export const SESSIONS: SessionView[] = [
  session("s_alpha", { kind: "bot", bot: "alpha", model: "openai/gpt-6", effort: "medium" }),
  session("s_luna", { kind: "bot", bot: "luna", needsYou: { cards: 1, questions: 1 } }),
  session("s_juniper", { kind: "bot", bot: "juniper" }),
  session("s_mira", { kind: "bot", bot: "mira" }),
  session("agent-export", { parent: "s_alpha", bot: "alpha", backend: "Codex", title: "CSV export dates", status: "prompting", model: "openai/gpt-6", effort: "medium", root: "home/Studio/projects/garden-planner" }),
  session("task-digest", { kind: "side-thread", parent: "s_alpha", bot: "alpha", title: "Weekly digest" }),
  session("agent-lint", { parent: "s_alpha", bot: "alpha", backend: "OpenCode", computer: "Laptop", title: "Lint warnings", status: "prompting", needsYou: { cards: 1, questions: 0 } }),
  session("session-panels", { kind: "coding", backend: "Codex", title: "Panel host split", root: ROOT, branch: "lane/f-m1", changes: 9, added: 2_844, removed: 365, waiting: { tasks: 1, children: 0 }, subagents: [], status: "idle", model: "openai/gpt-6", effort: "high" }),
  session("session-hub", { kind: "coding", backend: "Codex", title: "Hub migrations", root: ROOT, needsYou: { cards: 1, questions: 0 }, model: "openai/gpt-6", effort: "high" }),
  session("session-docs", { kind: "coding", backend: "Claude Code", title: "Plugin index README", root: ROOT, model: "openai/gpt-6", effort: "high" }),
  session("session-spread", { kind: "coding", backend: "Codex", computer: "Laptop", title: "Three-card spread", root: "home/Laptop/code/tarot-panel", model: "openai/gpt-6", effort: "high" }),
  session("session-icons", { kind: "coding", backend: "Codex", computer: "Laptop", title: "Card icon sizes", root: "home/Laptop/code/tarot-panel", status: "failed", model: "openai/gpt-6", effort: "high" }),
];

const COMPUTERS: ComputerView[] = [
  computerView("Studio", { device: "dev_studio", level: "ask-risky", link: "self", isMain: true, agents: ["codex"] }),
  computerView("Laptop", { device: "dev_laptop", level: "ask", link: "lan", agents: ["opencode"] }),
  computerView("Cloud environment", { device: "dev_cloud", os: "linux", hasDisplay: false, level: "automatic", link: "relay" }),
];

/** The devices, by the ids the conversation's fixtures use. */
const DEVICE_IDS: Record<string, string> = { d1: "dev_studio", d2: "dev_laptop", d3: "dev_iphone" };
const DEVICES: DeviceView[] = SETTINGS.devices.map((d, i) =>
  deviceView(DEVICE_IDS[d.id] ?? d.id, d.name, { kind: d.kind === "computer" ? "desktop" : d.kind === "web" ? "browser" : "phone", runsCore: d.kind === "computer", isThis: d.here === true, isMain: d.main === true, addedAt: NOW - (i + 1) * 86_400_000 }),
);

const SOURCE_OF: Record<string, PluginSummary["source"]> = { Bundled: "bundled", "From the plugin index": "index" };
const dataPlugin = (id: string, name: string, source: PluginSummary["source"], labels: string[]): PluginSummary => pluginSummary(id, name, { source, class: "data", labels });
/** What the ones Settings lists too bring. */
const BRINGS: Record<string, string[]> = { moss: ["Tools", "Skills", "Theme", "Settings section"], "tarot-panel": ["Tools", "Panel"], "story-mode": ["Panel"] };
const PLUGINS: PluginSummary[] = [
  ...SETTINGS.plugins.map((p) => pluginSummary(p.id, p.name, { state: p.state, enabled: p.enabled, ...(p.reason ? { reason: p.reason } : {}), source: SOURCE_OF[p.source] ?? "local", ...(BRINGS[p.id] !== undefined ? { labels: BRINGS[p.id]! } : {}) })),
  // The bot, the avatar packs and the theme the bot editor's screen shows.
  dataPlugin("alpha", "Alpha", "bundled", ["Tools", "App page"]),
  dataPlugin("chibi-pack", "Chibi pack", "index", ["Bot"]),
  dataPlugin("paper-dolls", "Paper dolls", "index", ["Skills"]),
  dataPlugin("midnight", "Midnight", "index", ["Theme"]),
];
const CAPABILITIES: Record<string, { capabilities: string[]; networkHosts: string[] }> = {
  moss: { capabilities: ["conversation.read", "bots.read", "approvals", "files", "terminal"], networkHosts: [] },
  "tarot-panel": { capabilities: ["conversation.read"], networkHosts: [] },
  "weather-routine": { capabilities: ["notify", "network:api.weather.example"], networkHosts: ["api.weather.example"] },
  "story-mode": { capabilities: ["conversation.read", "audio"], networkHosts: [] },
  alpha: { capabilities: ["memory.read", "routines.read"], networkHosts: [] },
};

// -------------------------------------------------------------------------------------------------
// A conversation's items as the core's events (the projector's inverse, for the fixtures)
// -------------------------------------------------------------------------------------------------

export function toEvents(items: readonly ConversationItem[], running = false): CoreEvent[] {
  const out: CoreEvent[] = [];
  let seq = 0;
  const push = (type: string, ts: number, extra: Record<string, unknown> = {}) => out.push({ type, seq: ++seq, ts, ...extra });
  for (const it of items) {
    switch (it.kind) {
      case "user":
        push("user_message", it.at, {
          text: it.text, ...(it.device ? { device: it.device.id } : {}),
          ...(it.attachments ? { files: it.attachments.filter((a) => a.kind === "file").map(({ n, path }) => ({ n, path })), images: it.attachments.filter((a) => a.kind === "image").map(({ n, path }) => ({ n, path })) } : {}),
        });
        break;
      case "bot":
        push("assistant_message", it.at, { text: it.text });
        break;
      case "thinking":
        push("thinking_block", it.at, { blockId: it.id, kind: it.reasoning, ...(it.title ? { title: it.title } : {}), text: it.text ?? "", ...(it.durationMs ? { durationMs: it.durationMs } : {}) });
        break;
      case "tool": {
        const c = it.call;
        if (c.started !== undefined) {
          push("tool_call", it.at, { callId: c.callId, name: c.name, argsJson: JSON.stringify({ role: c.started.title }) });
          if (c.started.session !== undefined) push("tool_result", it.at, { callId: c.callId, output: JSON.stringify({ member: c.started.session }), isError: false });
          break;
        }
        push("tool_call", it.at, { callId: c.callId, name: c.name, ...(c.detail ? { argsJson: JSON.stringify({ [c.edits !== undefined ? "file_path" : c.name === "mcp__opensky__js" ? "title" : "command"]: c.detail, ...(c.about ? { description: c.about } : {}) }) } : {}), ...(c.computer ? { computer: c.computer } : {}) });
        if (c.status === "succeeded" || c.status === "failed") push("tool_result", it.at, { callId: c.callId, output: c.output ?? "", isError: c.status === "failed", ...(c.opened ? { display: { kind: "terminal", label: "Opened a terminal", value: c.opened.title } } : {}), ...(c.diff ? { fileDiff: c.diff } : {}), ...(c.edits ? { edits: c.edits } : {}), ...(c.sites ? { siteIcons: c.sites } : {}) });
        if (c.picture) push("picture_preview", it.at, { callId: c.callId, name: c.picture.name, preview: c.picture.url.slice(c.picture.url.indexOf(",") + 1) });
        break;
      }
      case "approval":
        push("card_pending", it.at, { card: { id: it.cardId, kind: it.cardKind ?? "tool", ...(it.access ? { access: it.access } : {}), computer: it.computer ?? null, options: it.options ?? [], issuedAt: it.at } });
        if (it.state !== "pending") push("card_resolved", it.at, { id: it.cardId, outcome: it.state });
        break;
      case "proposal":
        push("session_proposal", it.at, { proposal: it.proposal, state: it.state, title: it.title, task: it.task, ...(it.root === undefined ? {} : { root: it.root }), ...(it.worktree ? { worktree: true } : {}), ...(it.knows ? { conversation: true } : {}), ...(it.session === undefined ? {} : { session: it.session }) });
        break;
      case "question":
        push("question_asked", it.at, { callId: it.callId, questions: it.questions });
        break;
      case "note":
        push("note", it.at, { text: it.text, ...(it.from?.kind === "plugin" ? { from: { kind: "plugin", pluginId: it.from.id } } : {}) });
        break;
      case "agent-report":
        if (it.from.kind === "bot") push("bot_message", it.at, { from: it.from.id, text: it.text });
        else if (it.from.kind === "agent") push("agent_message", it.at, { agent: it.from.id, text: it.text });
        else push("plugin_message", it.at, { from: { pluginId: it.from.id }, text: it.text });
        break;
      case "task-notification":
        if (it.task.kind === "agent") push("agent_finished", it.at, { agent: it.task.agentId, ...(it.durationMs === undefined ? {} : { tookMs: it.durationMs }), ...(it.task.backend ? { backend: it.task.backend } : {}), stopReason: it.status === "stopped" ? "aborted" : it.status === "failed" ? "error" : it.status === "stalled" ? "stalled" : "end_turn", ...(it.report ? { text: it.report } : {}) });
        break;
      default:
        break;
    }
  }
  if (!running) {
    // A finished turn ends with the core's own word for it.
    if (out.length > 0) push("turn_completed", out[out.length - 1]!.ts as number, { stopReason: "end_turn" });
    return out;
  }
  // A turn still going started with the user's last message; what follows it is that turn's (a card it waits on
  // marks it waiting).
  const lastUser = out.map((e) => e.type).lastIndexOf("user_message");
  const at = (out[lastUser] ?? out[0])?.ts ?? NOW;
  out.splice(lastUser + 1, 0, { type: "turn_started", seq: 0, ts: at });
  return out.map((e, i) => ({ ...e, seq: i + 1 }));
}

// -------------------------------------------------------------------------------------------------
// A world
// -------------------------------------------------------------------------------------------------

export interface WorldOptions {
  /** Each session's transcript, and whether its turn is still going. */
  transcripts?: Record<string, { items: readonly ConversationItem[]; running?: boolean }>;
  /** What the sessions' agent (Codex) can do beside a session, as `agent.backends` says it: with none the window offers neither. */
  beside?: { branches: "answer" | "end"; sideChats?: true; /** Which agent: Codex, or this one. */ id?: string };
  /** Cards waiting now. */
  cards?: CardMeta[];
  /** What each of these sessions waits for, instead of its usual. */
  waiting?: Record<string, SessionView["waiting"]>;
  /** What each of these sessions' views says besides its usual (its agent's terminals, what it shows). */
  sessionExtras?: Record<string, Partial<SessionView>>;
  /** Sessions this world lists beyond the usual ones (a screen's own, so no other screen changes). */
  extraSessions?: SessionView[];
  /** This world has `extraSessions` alone, none of the usual ones. */
  ownSessions?: true;
  /** Live activity states per session id (for the shards' five moods). */
  sessionStates?: Record<string, ActivityView["state"]>;
  /** The computers the core lists, instead of the usual three. */
  computers?: ComputerView[];
  /** The engine's sentence for a refused send: every send of the user's words is then refused as the app hands it to a part
   *  (the app's mark, then the sentence; the desktop's engine-send.ts makes it). Without it the gallery gives no send. */
  sendRefusedBecause?: string;
  /** The page or the panel the app refuses for good (`main:plugins`). */
  refuses?: string;
  /** The shell's own kept settings (the side panel's width), by key: what a plugin's `settings.get` answers. */
  settings?: Record<string, unknown>;
  /** The signed-in person's name, instead of the usual short one (the sidebar's account row). */
  accountName?: string;
  /** The pages the Browser panel's browser holds, instead of one empty tab (a screen's own titles and site icons). */
  browserTabs?: Parameters<typeof tabView>[1][];
  /** The models the box offers, instead of the usual four. */
  models?: { id: string; label: string; provider?: string; signedIn?: boolean; efforts?: readonly string[] }[];
  /** What the core answers in this world alone, by method. */
  answers?: Handlers;
  /** The files of the changes panel, instead of the usual ones. */
  changes?: typeof FILES;
  /** The session keeps the lines of its edits: one turn's changes can be shown (`changes`' own lines). */
  keepsTurns?: boolean;
  /** The pinned answers of the session shown, by how they begin. */
  pins?: string[];
  /** What the light model suggests to write next. */
  nextMessages?: string[];
  /** Of a session's transcript, how many of its last things come only once `arrivals` says so. */
  comes?: { session: string; items: number };
  /** What a terminal that holds one command has said, by its tab. */
  terminalSays?: Record<string, string>;
  /** Plugins beyond MOSS's own: their entries and components. */
  /** The projects the core lists, and what one of them could hand over first. */
  projects?: readonly ProjectView[];
  /** The coding routines the core lists. */
  routines?: readonly CodeRoutineView[];
  suggestions?: readonly { title: string; text: string }[];
  /** The person's bots, instead of the usual four (`face`: its record's, as the app sends it). */
  bots?: readonly (BotView & { face?: Record<string, string> })[];
  extra?: { pluginId: string; entries: Omit<UiEntry, "pluginId" | "source" | "enabledAt">[]; components: Record<string, EntryComponent>; capabilities?: string[] }[];
}

type Handlers = Record<string, (params: any) => unknown>;

const coreHandlers: Handlers = {
  "account.status": () => ({ signedIn: true, provider: "email", user: { id: "u1", name: "Sam" } }),
  "plugin.list": () => ({ plugins: PLUGINS }),
  "plugin.get": ({ id }) => {
    const p = PLUGINS.find((x) => x.id === id);
    if (!p) throw new Error("not installed");
    return { plugin: pluginDetail(p, { provenance: { by: "user-app", at: NOW }, ...(CAPABILITIES[id] ?? {}) }) };
  },
  "plugin.setEnabled": () => ({ applied: true }),
  "plugin.logs": () => ({ lines: LOG_LINES }),
  "plugin.ui": () => ({
    plugins: [
      uiPluginView("moss/base-theme", [{ id: "base", file: "theme.css" }], []),
      uiPluginView("alpha", [{ id: "alpha-tab", file: "tab.css" }], [{ lang: "ja", file: "ja.json" }]),
      uiPluginView("midnight", [{ id: "midnight", file: "midnight.css" }], [{ lang: "de", file: "de.json" }, { lang: "fr", file: "fr.json" }]),
    ],
  }),
  // MOSS Screen's two macOS grants, as a Mac that has allowed neither answers (Settings' Devices page shows its row with Allow…).
  "screen.permissions": () => ({ available: true, screenRecording: false, accessibility: false }),
  "screen.ask": () => ({ available: true, screenRecording: false, accessibility: false }),
  "plugin.settings.get": () => ({ settings: [] }),
  // Settings › Account: "Use moss in the terminal", off.
  "cli.path.get": () => ({ available: true, on: false, say: "New terminal windows see the change; windows already open don't." }),
  // Settings › Keys and sign-ins: two connected (a key, a browser sign-in), the rest behind Add a provider.
  "plugin.auth.list": (p) => { const id = (p as { id?: unknown } | undefined)?.id; return {
    auth: id === "moss" ? [{ index: 0, method: "api-key", secret: "moss", state: "signed-in" }]
      : id === "story-mode" ? [{ index: 0, method: "oauth-pkce", state: "signed-in", account: "sam@example.com" }]
      : id === "tarot-panel" || id === "weather-routine" ? [{ index: 0, method: "api-key", secret: id, state: "signed-out" }]
      : [],
  }; },
  "plugin.index.list": () => ({ indexes: INDEXES }),
  "plugin.connector.list": () => ({ connectors: CONNECTORS }),
  "plugin.index.search": ({ query }) => ({ entries: INDEX_ENTRIES.filter((e) => !query || `${e.id} ${e.name ?? ""} ${e.description ?? ""}`.toLowerCase().includes(query.toLowerCase())) }),
  "plugin.install": ({ source }) => ({ id: source.from === "index" ? source.id : "local", state: "found" }),
  "ui.settings": () => ({ picks: [], lists: [], language: "en-US", globalTheme: "moss/base-theme#base" }),
  "ui.set": () => ({ applied: true }),
  // A sensitive change comes back as a card the core raises (`raise` below adds it to the world's cards).
  "computer.setLevel": () => ({ applied: false, card: "card-level" }),
  "device.revoke": () => ({ applied: false, card: "card-device" }),
  "device.leave": () => ({ applied: false, card: "card-device" }),
  "device.addBack": () => ({ applied: false, card: "card-device" }),
  "main.set": () => ({ applied: false, card: "card-main" }),
  "device.pair.begin": () => ({ pairingId: "pair-1", code: "KQ7-M2P", expiresAt: NOW + 600_000 }),
  "device.pair.join": () => ({ pairingId: "pair-2", words: ["amber", "river", "lantern", "moss"], expiresAt: NOW + 600_000 }),
  "device.pair.confirm": () => ({ applied: false, card: "card-pair" }),
  "device.pair.cancel": () => ({ ok: true }),
  "bot.setUserLayer": () => ({ applied: true }),
  "session.send": () => ({ seq: 1 }),
  "session.interrupt": () => ({ ok: true }),
  "session.stop": () => ({ ok: true }),
  "session.setModel": () => ({ ok: true }),
  "session.changes": ({ id }) => (SESSIONS.find((s) => s.id === id)?.kind === "coding" && SESSION_COLUMN.changes ? { label: SESSION_COLUMN.changes.label, repository: "acme/moss", added: SESSION_COLUMN.changes.added, removed: SESSION_COLUMN.changes.removed, files: SESSION_COLUMN.changes.files, uncommitted: 2, canCreatePr: true, prs: (SESSION_COLUMN.changes.prs ?? []).map((p) => ({ number: p.number, repo: p.repo, title: p.title, state: p.state, url: `https://github.com/${p.repo}/pull/${p.number}`, ...(p.checks ? { checks: p.checks } : {}), ...(p.counts ? { counts: p.counts } : {}), ...(p.added !== undefined ? { added: p.added, removed: p.removed ?? 0 } : {}), ...(p.linkedBy === undefined ? {} : { linked: true }) })) } : null),
  "session.diff": () => ({ base: "main", target: "working tree", targets: ["last commit"], files: FILES }),
  "session.diffLines": ({ from, to }: { from: number; to: number }) => ({ lines: Array.from({ length: Math.min(to, 400) - from + 1 }, (_, i) => `// line ${from + i}`), total: 400 }),
  "session.markSeen": () => ({ ok: true }),
  "session.branches": () => ({ current: "main", branches: [{ name: "main" }, { name: "settings-form" }, { name: "hub-staging", elsewhere: true }, { name: "docs", remote: true }] }),
  "session.switchBranch": ({ branch }: { branch: string }) => ({ branch }),
  "session.createPr": () => ({ pr: {} }),
  "session.outputs": ({ id }) =>
    id === "s_alpha"
      ? { items: [{ id: "b1", name: "This week in the moss repo", kind: "page" }, { id: "b2", name: "garden-beds.csv", kind: "file" }], more: 0 }
      : { items: SESSION_COLUMN.outputs?.items ?? [], more: SESSION_COLUMN.outputs?.more ?? 0 },
  "usage.plans": () => ({ readings: [{ source: "codex", computer: "Studio", plan: "Pro", window: "weekly", usedPercent: 43, resetsAt: NOW + 3 * 86_400_000, readAt: NOW }] }),
  "session.context": ({ id }) => (id === "s_alpha" ? { used: 0.31, tokens: 62_000, window: 200_000 } : { used: 0.14, tokens: 28_000, window: 200_000 }),
  "session.connectors": () => ({ total: 7, needSignIn: 1, items: SESSION_COLUMN.connectors?.items ?? [] }),
  "session.outputOpen": () => ({ ok: true }),
  "session.labels": () => ({ labels: [], making: [] }),
  "session.tasks": ({ id }) => (id === "session-panels" ? { tasks: TASKS.map((t) => ({ id: t.id, kind: t.command ? "command" : "agent", title: t.title, state: t.status === "completed" ? "done" : t.status === "failed" ? "failed" : "running", startedAt: t.startedAt!, ...(t.endedAt === undefined ? {} : { endedAt: t.endedAt }), failed: t.failed ?? 0, canStop: t.canStop === true, ...(t.session === undefined ? {} : { session: t.session }), steps: t.steps === true, output: t.output === true, ...(t.server ? { server: { url: t.server.url, computer: "Studio" } } : {}) })), running: 4, finished: 3 }
    : { tasks: TASK_INSIDE.tasks.map((t) => ({ id: t.id, kind: "command" as const, title: t.title, state: "running" as const, startedAt: t.startedAt!, failed: 0, canStop: true })), running: 1, finished: 0 }),
  "session.taskSteps": () => ({ steps: TASK_INSIDE.steps, more: TASK_INSIDE.more }),
  "session.taskOutput": () => ({ text: "", cut: false }),
  "session.servers": () => ({ servers: [
    { url: "http://localhost:3000/", computer: "Laptop", title: "bun run storybook" },
    { url: "http://localhost:5173/", computer: "Studio", title: "bun run dev" },
    { url: "http://localhost:8787/", computer: "Studio", title: "wrangler" },
  ] }),
  "models.list": () => ({ models: MODELS.models.map((m) => ({ id: m.id, label: m.label, ...(m.detail ? { provider: m.detail } : {}), efforts: MODELS.efforts ?? [] })) as never }),
  "archive.list": ({ query }) => {
    const matching = ARCHIVED.filter((s) => !query || (s.title ?? "").toLowerCase().includes(query.toLowerCase()));
    return { sessions: matching, more: false };
  },
  // (Asked for one session, the same files are its own.)
  "library.list": ({ query, kinds, from, limit }) => ({ items: LIBRARY.filter((f) => from !== "own" && f.chat !== true && (!query || f.name.includes(query)) && (!kinds || kinds.includes(f.kind))).slice(0, limit), more: false, asking: false }),
  "library.preview": ({ id }) => libraryPreview(LIBRARY.find((f) => f.id === id)!),
  "library.read": ({ id }) => { const f = LIBRARY.find((x) => x.id === id)!; return { name: f.name, ...(libraryText(f.name) === undefined ? {} : { text: libraryText(f.name)! }) }; },
  "archive.history": ({ id }) => ({ events: id === "w-1" ? ARCHIVE_HISTORY : [] }),
};

/** What a world's session still has to say (`comes`), said now. */
export const arrivals = new WeakMap<object, () => void>();

/** A world's runtime: the bundled parts plus any extra plugins, over the mock core and API. */
const TOKENS = {};

export function world(options: WorldOptions = {}): UiRuntime {
  const transcripts = options.transcripts ?? {};
  const all = (id: string) => {
    const t = transcripts[id];
    return t ? toEvents(t.items, t.running) : [];
  };
  /** How many of a session's events are there when it opens. */
  const cut = (id: string) => {
    const t = transcripts[id];
    if (t === undefined || options.comes?.session !== id) return Infinity;
    const items = t.items.slice(0, -options.comes.items);
    // Without the word that ends a finished turn.
    return toEvents(items, t.running).length - (t.running ? 0 : 1);
  };
  const events = (id: string) => all(id).slice(0, cut(id));
  const follows = new Map<string, (e: CoreEvent) => void>();
  let cards = options.cards ?? [];
  const listeners = new Set<() => void>();
  const raise = (id: string) => {
    if (cards.some((c) => c.id === id)) return;
    cards = [...cards, card(id, { issuedAt: NOW })];
    for (const l of listeners) l();
  };
  // A session with a card waiting carries its count, as the core's session list does (the sidebar's badge, the tab's mark).
  const waitingCards = (id: string) => (options.cards ?? []).filter((c) => c.session === id).length;
  const sessions = [...(options.ownSessions ? [] : SESSIONS), ...(options.extraSessions ?? [])].map((s) => (transcripts[s.id]?.running ? { ...s, status: "prompting" as const } : s)).map((s) => (waitingCards(s.id) > 0 ? { ...s, needsYou: { cards: waitingCards(s.id), questions: 0 } } : s)).map((s) => (options.waiting?.[s.id] === undefined ? s : { ...s, waiting: options.waiting[s.id] })).map((s) => ({ ...s, ...options.sessionExtras?.[s.id] }));

  const answers: Handlers = {
    "coderoutines.list": () => ({ routines: options.routines ?? [] }),
    "projects.list": () => ({ projects: options.projects ?? [] }),
    "projects.get": ({ id }) => ({ project: options.projects?.find((p) => p.id === id), sessions: sessions.filter((s) => s.project?.id === id && s.id !== id), suggestions: options.suggestions ?? [] }),
  };
  /** The lines of the calls' edits, as this world's changes have them. */
  const keptOf = (calls: readonly string[]) => Object.values(transcripts).flatMap((t) => t.items).flatMap((i) => (i.kind === "tool" ? [i.call] : []))
    .flatMap((c) => (calls.includes(c.callId) ? (c.edits ?? []).flatMap((e) => { const f = options.changes?.find((x) => x.path === e.path); return f === undefined ? [] : [{ call: c.callId, path: e.path, ...(f.hunks === undefined ? {} : { hunks: f.hunks }) }]; }) : []));
  const sessionWatches = new Set<(s: SessionView) => void>();
  const core: CoreClient = {
    call(method, params) {
      if (method === "session.organize") {
        // What the person set of a session holds in this world too, and is told like the core tells it.
        const { id, edit } = params as { id: string; edit: { transcript?: "short" | "standard" | "all" } };
        const at = sessions.findIndex((s) => s.id === id);
        if (at < 0) return fail("no session", method);
        sessions[at] = { ...sessions[at]!, ...edit, ...(edit.transcript === "standard" ? { transcript: undefined } : {}) } as (typeof sessions)[number];
        for (const { pluginId } of BUNDLED) emitLayerMessage({ type: "api-event", pluginId, method: "core.event", params: { type: "session_changed", session: sessions[at] } });
        for (const fn of sessionWatches) fn(sessions[at]!);
        return later({ ok: true }, method) as never;
      }
      const handler = (method === "account.status" && options.accountName !== undefined
        ? () => ({ signedIn: true, provider: "email", user: { id: "u1", name: options.accountName } })
        : method === "agent.backends" && options.beside !== undefined
          ? () => ({ backends: [{ id: "Codex", name: options.beside!.id ?? "Codex", computers: [], ...options.beside }] })
        : method === "session.diff" && options.changes !== undefined ? () => ({ ...(coreHandlers[method]!({}) as object), files: options.changes, notice: undefined })
        : method === "session.pins" ? (p: unknown) => ({ pins: (events((p as { id: string }).id) as { type: string; seq: number; ts: number; text?: string }[]).filter((e) => e.type === "assistant_message" && options.pins?.some((t) => e.text!.startsWith(t)) === true).map((e) => ({ seq: e.seq, at: e.ts, text: e.text!.split("\n")[0]! })) })
        : method === "session.nextMessages" ? () => ({ messages: options.nextMessages ?? [] })
        : method === "session.turnChanges" ? (p: unknown) => ({ edits: options.keepsTurns === true ? keptOf((p as { calls: string[] }).calls) : [], dropped: false })
        : answers[method] ?? options.answers?.[method] ?? coreHandlers[method]) as ((p: unknown) => unknown) | undefined;
      if (!handler) return fail(`no such method: ${method}`, method);
      try {
        const result = handler(params) as { applied?: boolean; card?: string };
        if (result && result.applied === false && result.card) raise(result.card);
        // (One a story leaves open is no work the page still waits for.)
        return (result as unknown) === OPEN ? (new Promise(() => {}) as never) : (later(result, method) as never);
      } catch (e) {
        return fail(String(e), method);
      }
    },
    on: () => () => undefined,
  };

  const bots = [...(options.bots ?? BOTS)];
  const extra = options.extra ?? [];
  const plugins = [
    ...BUNDLED,
    ...extra.map((x) => ({ pluginId: x.pluginId, capabilities: x.capabilities ?? [], entries: x.entries.map((e) => ({ ...e, pluginId: x.pluginId, source: "installed" as const, enabledAt: 1 })), client: x.components as Record<string, unknown> })),
  ];

  const terminals = new Map<string, number>();
  // One API object per plugin for the world's life: the parts' effects depend on it, as they will on E's.
  const apis = new Map<string, PluginApi>();
  const api = (pluginId: string): PluginApi => {
    let made = apis.get(pluginId);
    if (!made) apis.set(pluginId, (made = makeApi(pluginId)));
    return made;
  };
  const makeApi = (pluginId: string): PluginApi => {
    const caps = new Set(plugins.find((p) => p.pluginId === pluginId)?.capabilities ?? []);
    const has = (c: string) => pluginId.startsWith("moss/") || caps.has(c);
    const points: Record<string, PointEntry[]> = {
      // The two renderers MOSS ships, as they declare their formats (what the Avatar section's import takes).
      "avatar.formats": [
        { pluginId: "moss/vrm", entryId: "vrm", value: { id: "vrm", format: "vrm", name: "VRM", entry: { extensions: [".vrm"] }, files: { kinds: [{ ext: [".vrm", ".glb"], type: "binary" }], maxFiles: 1 }, import: { accepts: ["file"] } } },
        { pluginId: "moss/live2d", entryId: "live2d", value: { id: "live2d", format: "live2d", name: "Live2D (Cubism)", entry: { extensions: [".model3.json", ".zip"] }, files: { kinds: [{ ext: [".json"], type: "json" }] }, import: { accepts: ["folder", "zip"] } } },
      ],
      "avatar.packs": [],
    };
    const base = fakeApi({ pluginId, computer: "Studio" });
    return {
      ...base,
      settings: { get: <T,>(key: string) => later(options.settings?.[key] as T | undefined), set: () => later(undefined), watch: () => () => undefined },
      // The Browser panel's plugin: a browser that holds one empty tab and never draws a live view (the panel shows its placeholder).
      ...(caps.has("browser") ? { browser: fakeBrowser(options.browserTabs !== undefined ? options.browserTabs.map((t, i) => tabView(`b${i + 1}`, { owner: { kind: "session", session: "session-panels" }, ...t })) : [tabView("b1", { owner: { kind: "session", session: "session-panels" } })], { shows: false }) as never } : {}),
      points: { ...base.points, entries: <T,>(point: string) => later((points[point] ?? []) as PointEntry<T>[]) },
      ...(has("bots.read") ? { bots: { list: () => later(bots), get: (id: string) => (bots.find((b) => b.id === id) ? later(bots.find((b) => b.id === id)!) : fail("no bot")), watch: () => () => undefined } } : {}),
      ...(has("conversation.read")
        ? {
            conversation: {
              list: () => later(sessions),
              get: (id: string) => (sessions.find((s) => s.id === id) ? later(sessions.find((s) => s.id === id)!) : fail("no session")),
              history: (id: string) => later({ events: events(id), hasMore: false }),
              follow: () => () => undefined,
              answer: () => later(undefined),
            },
          }
        : {}),
      // Code sessions (`sessions.read`): the coding sessions and agents, never a bot's conversation.
      ...(has("sessions.read")
        ? {
            sessions: {
              list: () => later(sessions.filter((s) => s.kind === "coding" || s.kind === "agent")),
              get: (id: string) => (sessions.find((s) => s.id === id && (s.kind === "coding" || s.kind === "agent")) ? later(sessions.find((s) => s.id === id)!) : fail("no session")),
              watch: (fn: (s: SessionView) => void) => { sessionWatches.add(fn); return () => sessionWatches.delete(fn); },
              history: (id: string) => later({ events: events(id), hasMore: false }),
              follow: (id: string, fn: (e: CoreEvent) => void) => { follows.set(id, fn); return () => undefined; },
            },
          }
        : {}),
      ...(has("computers.read") ? { computers: { list: () => later(options.computers ?? COMPUTERS), watch: () => () => undefined } } : {}),
      ...(has("devices.read") ? { devices: { list: () => later(DEVICES), watch: () => () => undefined } } : {}),
      ...(has("activity.read.sessions") || has("activity.read.bots")
        ? {
            activity: {
              list: (kind: "bots" | "sessions") =>
                later<ActivityView[]>(
                  kind === "sessions"
                    ? sessions.map((s): ActivityView => ({
                        subject: { kind: "sessions", id: s.id },
                        state: options.sessionStates?.[s.id] ?? (s.status === "prompting" ? "working" : s.status === "stopped" ? "asleep" : "idle"),
                        since: NOW,
                      }))
                    : bots.map((b): ActivityView => ({ subject: { kind: "bots", id: b.id }, state: b.state === "paused" ? "asleep" : b.state, since: NOW })),
                  "activity.list",
                ),
              watch: () => () => undefined,
            },
          }
        : {}),
      // No `approvals` area: a plugin doesn't read the cards that wait (the catalog's `notYet`); parts hear cards through
      // the runtime's own approvals (the `approvals` below).
      ...(has("files")
        ? {
            files: {
              list: (path: string) => later((LISTING[path] ?? []).map((e) => ({ path: e.path, type: e.type, size: 1, modifiedAt: NOW, executable: false }))),
              readText: (path: string) => later(path === OPEN_FILE.path ? OPEN_FILE.text : ""),
              grep: () => later({ matches: [], truncated: false }),
              stat: () => later(null),
              readBytes: () => fail("the gallery reads text only"),
              write: () => fail("the gallery's folder is read only"),
              remove: () => fail("the gallery's folder is read only"),
              move: () => fail("the gallery's folder is read only"),
              glob: () => later({ paths: [], truncated: false }),
              // The gallery's folder never changes.
              watch: () => later(() => undefined),
              // No grants and no file picker in the gallery (lane A's files.path, lane G's pickers and media URL).
              path: () => fail("the gallery holds no granted files"),
              pickOpen: () => fail("the gallery has no file picker"),
              pickFolder: () => fail("the gallery has no file picker"),
              pickSave: () => fail("the gallery has no file picker"),
              url: () => "",
            },
          }
        : {}),
      ...(has("terminal")
        ? {
            terminal: {
              open: () => {
                const id = `t${terminals.size + 1}`;
                terminals.set(id, 0);
                return later({ terminalId: id });
              },
              // A tab the session's agent opened, whose program asks the person something.
              join: (_session: string, id: string) => later({ data: options.terminalSays?.[id] ?? [
                "$ bunx wrangler login", "Resolving dependencies", "Resolved, downloaded and extracted [34]", "Saved lockfile", "",
                "\u001b[1mSign in to deploy the shop\u001b[0m", "The shop is put online under your own account. Nothing is uploaded", "before you are signed in, and you can sign out at any time.", "",
                "  1  In the browser", "  2  With a token", "", "Which one? ",
              ].join("\r\n") }),
              input: () => later(undefined),
              onData: (_id: string, fn: (data: string) => void) => {
                if (_id.startsWith("tab_")) return () => undefined;
                // The PTY's first output: the feed the terminal's own stories show.
                void later(undefined).then(() => fn(FEED.map((c) => c.text).join("")));
                return () => undefined;
              },
              resize: () => later(undefined),
              close: () => later(undefined),
            },
          }
        : {}),
    };
  };

  // What the cards' sealed frames say (the mock core's words).
  const mock = mockRuntime({ cards: { ...SEALED_CARDS, ...WAITING_CARDS, ...REMOVAL_CARD, [SEARCH_CARD]: SEALED_CARDS[APPROVAL_PENDING_CARD]! }, access: ACCESS_CARDS });
  const said = mock.sealedText!;
  const sealedText = (id: string, element: string) => (id === REMOVAL_CARD_ID && element === "button:approve" ? "Remove" : id === REMOVAL_CARD_ID && element === "button:deny" ? "Keep it" : said(id, element));
  const approvals = {
    cards: () => cards,
    subscribe: (l: () => void) => {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
  };

  const runtime = runtimeWith({
    spot: catalogSpot,
    entries: plugins.flatMap((p) => p.entries),
    component: (pluginId, name) => plugins.find((p) => p.pluginId === pluginId)?.client[name] as EntryComponent | undefined,
    uiSettings: () => ({ picks: [], lists: [] }),
    ...(options.refuses !== undefined ? { refuses: (spot: string, key?: string) => `${spot}:${key}` === options.refuses } : {}),
    sessionKind: (id) => sessions.find((s) => s.id === id)?.kind,
    api,
    core: () => core,
    // The models a session's box knows by name.
    composerHost: () => ({ models: async () => ({ models: options.models ?? MODELS.models.map((m) => ({ id: m.id, label: m.label, efforts: MODELS.efforts ?? [] })) }) }),
    tokens: () => TOKENS,
    approvals,
    sealedText,
    sealedIcon: mock.sealedIcon!,
    titledCards: [REMOVAL_CARD_ID],
    ...(options.sendRefusedBecause !== undefined
      ? { userSend: () => async () => { throw new Error(`Error invoking remote method 'moss:user-send': LayerError: the engine said: ${options.sendRefusedBecause}`); } }
      : {}),
    os: "macos",
  });
  arrivals.set(runtime, () => { const c = options.comes; if (c !== undefined) for (const e of all(c.session).slice(cut(c.session))) follows.get(c.session)?.(e); });
  return runtime;
}

/** The push's card once more, under the search window: every world on the page shares its cards by id, and the conversation's gallery holds that one with no session. */
export const SEARCH_CARD = "card-push-search";

/** The card for removing an environment that is off, in the engine's words (`REVOKE_WORDS.off`, core's devices/rpc.ts). */
const REMOVAL_CARD_ID = "card-device-away";
const REMOVAL_CARD = {
  [REMOVAL_CARD_ID]: {
    title: "Remove this device?",
    what: "It is off now: it loses access at once, and deletes its copies of your keys when it is next online. If you lost it, change your keys at their providers.",
    detail: "The device: Laptop\nWhat it is: Environment",
  },
};
export const removalCard = (): CardMeta =>
  card(REMOVAL_CARD_ID, { kind: "change", origin: "user", subject: "device-revoke", issuedAt: NOW, options: [{ id: "approve", kind: "approve" }, { id: "deny", kind: "deny" }] });

/** A card waiting in a session, as plugins hear of it. */
export const waitingCard = (id: string, session?: string): CardMeta =>
  card(id, { kind: "tool", issuedAt: NOW, ...(session ? { session } : {}), options: [{ id: "allow_once", kind: "approve" }, { id: "allow_always", kind: "approve", remember: "always" }, { id: "deny", kind: "deny" }] });
