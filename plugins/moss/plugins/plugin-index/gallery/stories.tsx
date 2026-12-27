// Every plugin index state the gallery shows.
import { Page as Frame } from "@waifucave/moss-plugin-sdk/page";
import { useState } from "react";
import { toDetail, toInstalled, toResults } from "../client/entry";
import { Add } from "../client/Add";
import { Detail, Installed } from "../client/Installed";
import { Indexes, Updates } from "../client/Manage";
import { PluginIndex } from "../client/PluginIndex";
import { S } from "../client/strings";
import type { AddWay, InstallState, PopularPlugin } from "../client/types";
import { CHOICE_SETTINGS, CONNECTORS, ENTRIES, INDEXES, INSTALLED, INSTALLED_LOG, INSTALLED_SETTINGS, installedDetail, NOW, OWN_PICTURE } from "./fixtures";
import { connectorAnswer } from "@waifucave/moss-plugin-sdk/ui/testing";
import type { Story } from "./story";

const noop = () => undefined;
const FORMAT = { locale: "en-US", timeZone: "UTC" };

export function PluginIndexDemo({ query = "", looking, installs, searching }: { query?: string; looking?: { spot: string; key?: string }; installs?: Record<string, InstallState>; searching?: boolean }) {
  const [q, setQ] = useState(query);
  const results = toResults(ENTRIES, INDEXES).filter((r) => !query || r.name.toLowerCase().includes(query.toLowerCase()) || r.description?.toLowerCase().includes(query.toLowerCase()));
  return (
    <PluginIndex
      query={q}
      onQuery={setQ}
      onSearch={noop}
      results={results}
      {...(searching ? { searching } : {})}
      indexes={INDEXES}
      {...(looking ? { looking } : {})}
      {...(installs ? { installs } : {})}
      onInstall={noop}
      onOpenInstalled={noop}
      now={NOW}
      format={FORMAT}
    />
  );
}

/** The Plugins page's frame around a tab's content (the entry draws it in the app). */
function Page({ children, title }: { children: React.ReactNode; title?: string }) {
  return <Frame className="cl-plugin-index" {...(title !== undefined ? { title } : {})}>{children}</Frame>;
}

export function InstalledDemo({ query = "" }: { query?: string }) {
  const [q, setQ] = useState(query);
  return (
    <Page title="Plugins">
      <div className="cl-plugin-index__view">
        <Installed plugins={toInstalled(INSTALLED)} query={q} onQuery={setQ} onOpen={noop} onSwitch={noop} onAppParts={noop} onRemove={noop} onAdd={noop} />
      </div>
    </Page>
  );
}

/** The popular ones alone, in each step. */
export function PopularDemo() {
  const steps: Record<string, Partial<PopularPlugin>> = {
    linear: { step: "ok", plugin: "linear" }, atlassian: { step: "sign-in", plugin: "atlassian" }, sentry: { step: "signing-in", plugin: "sentry" },
    vercel: { step: "added", plugin: "vercel", icon: OWN_PICTURE }, cloudflare: { failed: S.failed("the network is away") },
  };
  const popular = CONNECTORS.map((c): PopularPlugin => ({ id: c.id, name: c.name, about: c.about, site: new URL(c.address).host, ...(c.limit !== undefined ? { limit: c.limit } : {}), ...steps[c.id] }));
  return (
    <Page title="Plugins">
      <div className="cl-plugin-index__view">
        <Installed plugins={[]} query="" onQuery={noop} onOpen={noop} onAdd={noop} popular={popular} onConnect={noop} onSignIn={noop} />
      </div>
    </Page>
  );
}

export function DetailDemo({ id, status, okFrom, settings, tools }: { id: string; tools?: ReturnType<typeof connectorAnswer>; status?: { tone: "info" | "danger"; text: string }; okFrom?: string; settings?: typeof CHOICE_SETTINGS }) {
  const plugin = { ...toDetail(installedDetail(id), { settings: settings ?? INSTALLED_SETTINGS[id] ?? [], auth: [], log: id === "tarot-panel" ? INSTALLED_LOG : [], ...(tools !== undefined ? { tools } : {}) }), ...(okFrom !== undefined ? { okFrom } : {}) };
  return (
    <Page>
      <Detail plugin={plugin} onBack={noop} onSwitch={noop} onRestart={noop} onRemove={noop} onKey={noop} onSignIn={noop} onSignOut={noop} onSetting={noop} onSetTools={noop} onTakeBackRule={noop} {...(status ? { status } : {})} />
    </Page>
  );
}

export function AddDemo({ picked, status, way = "folder" }: { way?: AddWay; picked?: boolean; status?: { tone: "info" | "danger"; text: string } }) {
  return (
    <Page title={S.addFrom[way]}>
      <Add way={way} devFolders={[]} {...(picked ? { picked: { kind: "folder" as const, token: "pick-1", name: "tarot-panel" } } : {})} onPick={noop} onInstall={noop} {...(status ? { status } : {})} />
    </Page>
  );
}

const UPDATES = [
  { id: "tarot-panel", name: "Tarot panel", from: "1.2.0", to: "1.3.0", why: "you can apply it", pinned: false },
  { id: "terminal-plus", name: "Terminal plus", from: "0.9.0", to: "1.0.0", why: "it asks for your OK again: it adds the terminal capability", pinned: false },
  { id: "chibi-pack", name: "Chibi pack", from: "2.0.0", to: "2.1.0", why: "it's pinned to its version", pinned: true },
];
const health = (i: { lastCheckedAt?: number; error?: string }) => (i.error ? `Its last check failed: ${i.error}` : i.lastCheckedAt ? `Checked ${Math.round((NOW - i.lastCheckedAt) / 3_600_000)} h ago` : "Not checked yet");

export const pluginIndexStories: Story[] = [
  { id: "plugin-index/updates", title: "Updates", notes: "What is newer; nothing updates on its own. Apply one at a time (it asks on a card), Hold back pins it here.", width: 900, height: 600, render: () => <Page><Updates updates={UPDATES} onCheck={noop} onApply={noop} onPin={noop} /></Page> },
  { id: "plugin-index/indexes", title: "Indexes", notes: "The indexes you added with their health, and adding one by its address.", width: 900, height: 700, render: () => <Page><Indexes indexes={[INDEXES[1]!, { url: "https://broken.example.com/index.json", error: "it answered 404" }]} health={health} onAdd={noop} onRemove={noop} /></Page> },
  ...(["folder", "npm", "mcp", "dev"] as const).map((way): Story => ({ id: way === "folder" ? "plugin-index/add" : `plugin-index/add-${way}`, title: `Adding a plugin: ${S.addFrom[way]}`, notes: "The one way picked in the Add menu, a sentence, and the rest behind the question mark.", width: 900, height: 420, render: () => <AddDemo way={way} /> })),
  { id: "plugin-index/add-sign-in", title: "A connector that asks for a sign-in", notes: "Added by its address and answered with yes: Sign in stands right there. Below, the sign-in runs in the browser, and one that is done.", width: 900, height: 1000, render: () => (
    <Add way="mcp" onPick={noop} onInstall={noop} onSignIn={noop} signIns={[{ id: "mcp-notes", index: 0, name: "Notes", state: "signed-out" }, { id: "mcp-calendar", index: 0, name: "Calendar", state: "refreshing" }, { id: "mcp-design", index: 0, name: "Design files", state: "signed-in" }]} />
  ) },
  { id: "plugin-index/add-picked", title: "A folder chosen", notes: "The chosen folder's name and its Install; the card then asks for its OK.", width: 900, height: 1000, render: () => <AddDemo picked status={{ tone: "info", text: "Answer the card: it asks for the plugin's OK before it runs." }} /> },
  { id: "plugin-index/installed", title: "Installed plugins", notes: "What is installed, by what needs you, what is on and what is off; a plugin's parts are under it, not rows of their own.", width: 900, height: 900, render: () => <InstalledDemo /> },
  { id: "plugin-index/popular", title: "Popular plugins, each step", notes: "The connectors MOSS knows by itself, each with its maker's address: to connect, waiting for its OK, its sign-in, the sign-in in the browser, one that is there, with the picture its own server gave (a made-up one here), and one that didn't work.", width: 900, height: 620, render: () => <PopularDemo /> },
  { id: "plugin-index/popular-narrow", title: "Popular plugins, narrow", width: 620, height: 900, render: () => <PopularDemo /> },
  { id: "plugin-index/installed-search", title: "Installed plugins, searched", width: 900, height: 500, render: () => <InstalledDemo query="tar" /> },
  { id: "plugin-index/detail", title: "One plugin opened", notes: "Where it came from, what its OK lets it do, the tools it gives, its settings (a key only as saved, entered in the app's own key dialog) and its log.", width: 900, height: 1100, render: () => <DetailDemo id="tarot-panel" /> },
  { id: "plugin-index/detail-opensky", title: "OpenSky's page", notes: "A part of MOSS's own, opened from Settings: it has its logo.", width: 900, height: 700, render: () => <DetailDemo id="moss/opensky" /> },
  { id: "plugin-index/detail-choice", title: "A plugin's choice setting", notes: "A choice with many options is a row of buttons in the page, wrapping, the current one marked; a press on one saves it.", width: 900, height: 700, render: () => <DetailDemo id="tarot-panel" settings={CHOICE_SETTINGS} /> },
  { id: "plugin-index/detail-removing", title: "Removing one", notes: "Remove asks on a sealed card; the page says so.", width: 900, height: 700, render: () => <DetailDemo id="tarot-panel" status={{ tone: "info", text: "Answer the card to remove it." }} /> },
  { id: "plugin-index/detail-okd-on", title: "OK'd on another environment", notes: "A plugin whose OK came from another of the person's computers: same files, so no card here; the page says where the OK came from.", width: 900, height: 1100, render: () => <DetailDemo id="tarot-panel" okFrom="Desk" /> },
  { id: "plugin-index/detail-invalid", title: "A plugin that can't load", notes: "Invalid, with the reason.", width: 900, height: 700, render: () => <DetailDemo id="story-mode" /> },
  { id: "plugin-index/detail-connector", title: "A connector's page", notes: "Every tool in two groups by its server's own mark, each with Always allow, Ask and Always block, one choice for a whole group, and what a card's Always allow kept.", width: 1000, height: 1800, render: () => <DetailDemo id="mcp-linear" tools={connectorAnswer({ pluginId: "mcp-linear", title: "linear", server: "linear", set: true })} /> },
  { id: "plugin-index/detail-connector-start", title: "A connector's page, nothing set yet", notes: "What only reads starts at Always allow, the rest at Ask.", width: 1000, height: 1700, render: () => <DetailDemo id="mcp-linear" tools={connectorAnswer({ pluginId: "mcp-linear", title: "linear", server: "linear" })} /> },
  { id: "plugin-index/detail-connector-unmarked", title: "A connector that marks none of its tools", notes: "All of them start at Ask in one group, one line says why, and one press sets them all.", width: 1000, height: 1700, render: () => <DetailDemo id="mcp-linear" tools={connectorAnswer({ pluginId: "mcp-linear", title: "linear", server: "linear", unmarked: true })} /> },
  { id: "plugin-index/detail-connector-narrow", title: "A connector's page, narrow", width: 480, height: 2500, render: () => <DetailDemo id="mcp-linear" tools={connectorAnswer({ pluginId: "mcp-linear", title: "linear", server: "linear", set: true })} /> },
  { id: "plugin-index/detail-connector-waiting", title: "A connector that isn't connected yet", notes: "Its tools show once it is.", width: 900, height: 700, render: () => <DetailDemo id="mcp-linear" tools={{ plugins: [], unconnected: [{ pluginId: "mcp-linear", name: "linear" }] }} /> },
  { id: "plugin-index/detail-wrapped", title: "A wrapped MCP config", width: 900, height: 700, render: () => <DetailDemo id="mcp-linear" /> },
  { id: "plugin-index/all", title: "The plugin index", notes: "Everything the user's indexes hold: what's installed, what has a newer version, and one that says it's for adults.", width: 900, height: 900, render: () => <PluginIndexDemo /> },
  { id: "plugin-index/installing", title: "Installing", notes: "Install asks for the plugin's OK on a sealed card; the row says it waits on it.", width: 900, height: 900, render: () => <PluginIndexDemo installs={{ "weather-routine": "waiting", "terminal-plus": "failed" }} /> },
  { id: "plugin-index/looking", title: "From a panel no plugin fills", notes: "Opened from the browser panel's placeholder: the page says what it's looking for and searches for it.", width: 900, height: 700, render: () => <PluginIndexDemo query="terminal" looking={{ spot: "panel", key: "terminal" }} /> },
  { id: "plugin-index/nothing", title: "Nothing matches", width: 900, height: 600, render: () => <PluginIndexDemo query="spreadsheet" /> },
];
