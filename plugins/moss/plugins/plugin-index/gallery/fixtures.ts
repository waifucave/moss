// Mocked indexes and what they hold, as the core's `plugin.index.list` and `plugin.index.search` answer (lane B's
// `IndexView`, `IndexEntryView`), for the gallery and the tests.
import type { IndexEntryView, IndexView, PluginDetail, PluginSummary } from "@waifucave/moss-plugin-sdk";
import type { SettingRow } from "../client/entry";

/** Thursday, November 5, 2026, 16:30 UTC (the gallery's clock). */
export const NOW = Date.UTC(2026, 10, 5, 16, 30);

export const INDEXES: IndexView[] = [
  { url: "https://plugins.example.org/index.json", name: "Community plugins", lastCheckedAt: NOW - 12 * 60_000 },
  { url: "https://plugins.example.net/index.json", name: "Friends' plugins", lastCheckedAt: NOW - 3 * 3_600_000 },
];

const COMMUNITY = INDEXES[0]!.url;
const FRIENDS = INDEXES[1]!.url;
const v = (...versions: string[]) => versions.map((version, i) => ({ version, hash: `sha256-${i}` }));

export const ENTRIES: IndexEntryView[] = [
  { id: "tarot-panel", index: COMMUNITY, name: "Tarot panel", description: "Draws a card each morning and keeps a reading journal beside the conversation.", versions: v("1.0.0", "1.2.0"), installed: "1.2.0" },
  { id: "weather-routine", index: COMMUNITY, name: "Weather routine", description: "A routine that checks the forecast at 7 and tells your bot when to bring an umbrella.", versions: v("0.3.1") },
  { id: "chibi-pack", index: COMMUNITY, name: "Chibi pack", description: "Six small VRM avatars with portraits, for any bot.", versions: v("2.0.0", "2.1.0"), installed: "2.0.0" },
  { id: "terminal-plus", index: FRIENDS, name: "Terminal plus", description: "A terminal panel with split panes and saved layouts.", versions: v("0.9.0") },
  { id: "story-mode", index: FRIENDS, name: "Story mode", description: "Turns a bot's tab into a visual novel.", versions: v("0.1.0"), adult: true },
];

// ---- what is installed, as `plugin.list` and `plugin.get` answer ----


const summary = (id: string, name: string, o: Partial<PluginSummary> = {}): PluginSummary => ({
  id, name, version: "1.0.0", state: "running", enabled: true, source: "index", class: "code", namespace: id.replace(/[^a-z0-9]/g, "").slice(0, 40), scope: "both", adult: false, children: [], dev: false, ...o,
});

export const INSTALLED: PluginSummary[] = [
  summary("moss", "MOSS", { labels: ["Tools", "Skills", "Island tab", "Settings section", "Theme", "Avatar renderer"], source: "bundled", version: "0.4.0", children: ["moss/shell", "moss/settings"] }),
  summary("moss/shell", "Shell", { parent: "moss", source: "bundled" }),
  summary("moss/settings", "Settings", { parent: "moss", source: "bundled" }),
  summary("tarot-panel", "Tarot panel", { labels: ["Tools", "Island tab", "App page"], parts: { app: { enabled: true, has: ["island.tab", "mcpServers"], bot: "Tarot" } }, version: "1.2.0", description: "Draws a card each morning and keeps a reading journal beside the conversation." }),
  summary("weather-routine", "Weather routine", { version: "0.3.1", state: "found", enabled: false, reason: "waiting for your OK" }),
  summary("mcp-linear", "linear", { source: "wrapped", version: "0.0.0" }),
  summary("story-mode", "Story mode", { source: "index", state: "invalid", enabled: false, reason: "needs a newer MOSS (plugin API ^2.0.0)" }),
  summary("terminal-plus", "Terminal plus", { labels: ["Tools", "Settings section"], version: "0.9.0", state: "off", enabled: false, icon: "assets/icon.png" }),
  summary("my-panel", "My panel", { source: "dev", dev: true, state: "stopped", reason: "plugin stopped: it crashed three times in two minutes" }),
];

/** A part of MOSS's own with a picture and a page (from Settings' list). */
const OPENSKY = summary("moss/opensky", "OpenSky computer use", { parent: "moss", labels: ["Tools"], source: "bundled", icon: "assets/icon.png",
  description: "Lets your bots and agents use the apps on this Mac: they read an app's window, and click, type and scroll in it." });

export function installedDetail(id: string): PluginDetail {
  const s = [...INSTALLED, OPENSKY].find((p) => p.id === id)!;
  const tarot = id === "tarot-panel";
  const linear = id === "mcp-linear";
  return {
    ...s,
    manifest: {
      manifest: 1, id, name: s.name, version: s.version,
      ...(tarot ? { description: "Draws a card each morning and keeps a reading journal beside the conversation.", contributes: { mcpServers: { tarot: { type: "host", tools: { DrawCard: "preload", ReadJournal: "on-demand" } } }, agents: [{ id: "reader", name: "Reader", backend: "claude-code" }] } } : {}),
      ...(linear ? { contributes: { mcpServers: { linear: { type: "http", url: "https://mcp.linear.app/mcp" } } } } : {}),
    },
    provenance: linear ? { by: "user-app", at: NOW, wrapped: { from: "mcp-config" } } : { by: "user-app", at: NOW, index: { url: INDEXES[0]!.url, version: s.version } },
    capabilities: tarot ? ["conversation.read", "notify", "network:api.tarot.example"] : [],
    networkHosts: tarot ? ["api.tarot.example"] : [],
    helperPermissions: [],
    issues: [],
    logTail: [],
    pinned: false,
  } as PluginDetail;
}

export const INSTALLED_SETTINGS: Record<string, SettingRow[]> = {
  "tarot-panel": [
    { key: "deck", type: "string", title: "Deck", scope: "account", value: "Rider–Waite", set: true },
    { key: "spread", type: "enum", title: { en: "Spread", ja: "スプレッド" }, scope: "account", options: ["three", { value: "celtic", title: "Celtic cross" }], value: "celtic", set: false },
    { key: "cards", type: "number", title: "Cards a day", scope: "account", min: 1, max: 10, value: 3, set: false },
    { key: "reversed", type: "boolean", title: "Reversed cards", scope: "account", value: false, set: false },
    { key: "region", type: "string", title: "Region", scope: "account", value: "eu", set: false, asks: true },
    { key: "voice", type: "string", title: "Reading voice", scope: "bot", value: "calm", set: false },
    { key: "TAROT_KEY", type: "secret", title: "Tarot API key", scope: "account", set: true },
  ],
};

/** A choice with many options (long enough to wrap), one current: the picture of a plugin's choice setting. */
export const CHOICE_SETTINGS: SettingRow[] = [
  { key: "deck", type: "enum", title: "Card back", scope: "account", options: ["Classic", "Marseille", "Rider–Waite", "Thoth", "Visconti", "Wirth", "Etteilla", "Tarot Noir", "Sola Busca", "Mantegna", "Minchiate", "Oracle", "Moonlit"], value: "Thoth", set: true },
  { key: "reversed", type: "boolean", title: "Reversed cards", scope: "account", value: false, set: false },
];

export const INSTALLED_LOG = ["09:12:04 started", "09:12:05 drew The Star for today", "09:40:11 journal saved"];

/** What `plugin.ui` answers for the pictures: each plugin's own image, by id. */
export const INSTALLED_ICONS: Record<string, string> = { "tarot-panel": "assets/tarot card.png" };

/** What `plugin.connector.list` answers for the pictures: as the engine's list has them, one of them added. */
const connector = (id: string, name: string, address: string, about: string, limit?: string) => ({ id, name, address, about, access: "sign-in" as const, docs: address, read: "2026-12-23", ...(limit !== undefined ? { limit } : {}) });
export const CONNECTORS = [
  connector("notion", "Notion", "https://mcp.notion.com/mcp", "Reads and changes the pages of your Notion workspace."),
  connector("linear", "Linear", "https://mcp.linear.app/mcp", "Finds, writes and updates your Linear issues, projects and comments."),
  connector("atlassian", "Atlassian", "https://mcp.atlassian.com/v2/mcp", "Searches and updates your work in Jira, Confluence and Bitbucket."),
  connector("sentry", "Sentry", "https://mcp.sentry.dev/mcp", "Looks up the errors of your apps in Sentry and helps you sort them."),
  connector("intercom", "Intercom", "https://mcp.intercom.com/mcp", "Reads and answers your customers' conversations, contacts and help articles in Intercom.", "For workspaces hosted in the US. One hosted in the EU has another address."),
  connector("vercel", "Vercel", "https://mcp.vercel.com", "Shows your Vercel projects, their deployments and logs."),
  connector("cloudflare", "Cloudflare", "https://mcp.cloudflare.com/mcp", "Looks after what you run on Cloudflare and searches its documentation."),
  connector("supabase", "Supabase", "https://mcp.supabase.com/mcp", "Queries and manages your Supabase projects and their databases."),
  connector("hugging-face", "Hugging Face", "https://huggingface.co/mcp?login", "Finds models, datasets, apps and papers on Hugging Face."),
  connector("todoist", "Todoist", "https://ai.todoist.net/mcp", "Reads, adds and finishes your Todoist tasks."),
];

/** A made-up picture of a connector's own, as its server would give one: no maker's sign. */
export const OWN_PICTURE = "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#3a7d5c"/><circle cx="24" cy="26" r="10" fill="#f2efe4"/><path d="M14 50 34 30l16 20z" fill="#f2c14e"/></svg>');
