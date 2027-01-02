import { botLevelView, leftAsItWas, listedEnvironment, refusal } from "./listed-words";
import { windowText } from "./window-text";
// Settings on the runtime: the `main` entry keyed `settings`, which the shell shows as a dialog over the tab under it.
// Only MOSS's own settings: the account, the devices, appearance (the theme plugin, the language), notifications,
// the plugins with their states, OKs and logs, each computer's level, and the bots, which open in the bot editor.
//
// It reads and changes them through the core, as the `moss` layer may (§5.5): `plugin.list` and `plugin.get` for the
// plugins, `plugin.setEnabled`, `plugin.logs`, `ui.settings` and `ui.set` for the theme and language, `account.status`.
// The computers, devices and bots come through the plugin API. A sensitive change (a computer's level, removing a
// device) comes back as a sealed card, which this page places over its body (`SettingsCards`): Settings stays open while it waits.
// Light, dark or system and the text size have no place in B's `UiSettings` yet, so they are this plugin's own
// settings until B says where they live.
import { desktopNotifier, errorWords, readShard, SHARD_ID, type CoreClient, Spot, useCore, useHoldAwake, useKept, useOpenLink, usePluginApi, useSpotEntries, windowLanguage } from "@waifucave/moss-plugin-sdk/ui";
import type { PluginDetail, PluginSummary, UiPluginView, UiSettings } from "@waifucave/moss-plugin-sdk";
import { withSavedKey } from "@waifucave/moss-plugin-sdk/saved-key";
import { filesOf, watchCopying, type LibrarySpace } from "./copying";
import { deviceKind, fieldText, plain } from "./local";
import { useEffect, useMemo, useRef, useState } from "react";
import { useAccount } from "./account";
import { type ListedEnvironment, pluginRow, settingsDoor, toolChange, type ToolsAnswer, toolsView } from "./door";
import { APPEARANCE_KEYS, NOTIFICATION_KEYS, secretName, settingKey } from "./keys";
import { languageOf, LanguageChooser } from "./LanguageChooser";
import { SettingsCards } from "./SettingsCards";
import { SettingsModal } from "./SettingsModal";
import { SettingsRows } from "./SettingsRows";
import type { WindowAction } from "@waifucave/moss-plugin-sdk/choice-menu";
import { S } from "./strings";
import { IconToolType } from "./icons";
import type { ExtraSection, KeyRow, Language, OneAtATimeView, RelayChoice, SettingsPairing, SettingsSection, SettingsValues, ToolAvailability, ToolPermission } from "./types";

/** A bot's id as a name when nothing better is known: `alpha` -> `Alpha`, `crew/luna` -> `Luna`. */
export function botNameOf(id: string): string {
  const last = id.split("/").pop() ?? id;
  return last.length === 0 ? id : last[0]!.toUpperCase() + last.slice(1);
}

const DEFAULT_APPEARANCE: SettingsValues["appearance"] = { theme: "system", textSize: "default", appIcon: "auto" };
const DEFAULT_NOTIFICATIONS: SettingsValues["notifications"] = { needsYou: true, agentDone: true, sounds: true };


export interface SettingsEntryProps {
  route?: string;
  /** The section to open on: one of MOSS's, an added one's id, or `languages` for the language chooser; and an item
   *  in it to bring into view and mark (lane E's `useOpen`: a device's id on Devices, a plugin's id on Plugins, a
   *  computer's name on Levels, a bot's id on Bots). `key` is one plugin's key (`item`: its id, and the time of the press, so that
   *  a second press is another place): its row on the keys' page, where a press of its own opens the app's key dialog. */
  params?: { section?: string; item?: string; /** A card whose row behind the bell was pressed. */ card?: string };
  navigate?: (route: { route: string; params: Record<string, string> }) => void;
  close?: () => void;
  /** The shell asks for the settings as rows (SettingsRows.tsx) instead of their page. */
  onActions?: (actions: WindowAction[]) => void;
  /** With no Settings open the shell asks for these cards alone (their ids), over its window: they look and answer as they do over Settings. */
  ownCards?: readonly string[];
  /** The person's cards placed in this window (the shell says them): the only ones asked here. */
  cardsHere?: readonly string[];
  /** How long a sign-in is waited for and how often the account is read meanwhile (the engine's 10 minutes and 2 seconds; a test's shorter ones). */
  accountTimers?: { waitMs?: number; pollMs?: number };
}

/** What each capability lets a plugin do, in plain words, as its OK says. */
const OK_WORDS: Record<string, string> = {
  get "conversation.read"() { return windowText("moss.ok.settings.read"); },
  get "conversation.post"() { return windowText("moss.ok.settings.post"); },
  get "memory.read"() { return windowText("moss.ok.settings.memory"); },
  get "bots.read"() { return windowText("moss.ok.settings.bots"); },
  get "routines.read"() { return windowText("moss.ok.settings.routines"); },
  get "computers.read"() { return windowText("moss.ok.settings.environments"); },
  get "computers.control"() { return windowText("moss.ok.settings.control"); },
  get approvals() { return windowText("moss.ok.settings.approvals"); },
  get files() { return windowText("moss.ok.settings.files"); },
  get terminal() { return windowText("moss.ok.settings.terminal"); },
  get browser() { return windowText("moss.ok.settings.browser"); },
  get "usage.read"() { return windowText("moss.ok.settings.usage"); },
  get "logs.read"() { return windowText("moss.ok.settings.logs"); },
  get notify() { return windowText("moss.ok.settings.notify"); },
  get audio() { return windowText("moss.ok.settings.audio"); },
  get "devices.read"() { return windowText("moss.ok.settings.devices"); },
  get "devices.manage"() { return windowText("moss.ok.settings.manage"); },
  get "devices.relay"() { return windowText("moss.ok.settings.relay"); },
};

/** The OK card's line for a plugin with `botCode`, word for word the SDK's `BOT_CODE_LINE` (a test pins it). Written
 *  here, since a value from the SDK's root would bring its validator into the window's bundle. */
export const BOT_CODE_WORDS = "Runs code the bot writes";

export function okWords(detail: Pick<PluginDetail, "capabilities" | "networkHosts"> & Partial<Pick<PluginDetail, "manifest">>): string[] {
  const out: string[] = [];
  for (const c of detail.capabilities) {
    if (c.startsWith("network:")) continue;
    if (c.startsWith("call:")) out.push(windowText("moss.ok.settings.commands", { plugin: c.slice(5) }));
    else out.push(OK_WORDS[c] ?? c);
  }
  for (const h of detail.networkHosts) out.push(windowText("moss.ok.settings.reaches", { host: h }));
  // A runtime that runs code the bot writes (the manifest's `botCode`), as its OK card says.
  const botCode = detail.manifest?.botCode;
  if (Array.isArray(botCode) && botCode.length > 0) out.push(windowText("moss.ok.settings.botCode"));
  return out;
}

export { NOT_AVAILABLE_YET } from "./door";

interface Loaded {
  plugins: PluginSummary[];
  account?: string;
  /** What `account.status` said; undefined when it couldn't be read. */
  signedIn?: boolean;
  language: string;
  globalTheme?: string;
  /** The core's light / dark / system choice (`ui.settings`), the one the app's main process applies to every window. */
  appearance?: "light" | "dark" | "system";
  themes: { id: string; name: string }[];
  languages: Language[];
}

async function load(core: CoreClient): Promise<Loaded> {
  const quiet = <T,>(p: Promise<T>) => p.catch(() => undefined);
  const [list, account, ui, pluginUi] = await Promise.all([
    quiet((core.call("plugin.list", {}) as Promise<{ plugins: PluginSummary[] }>)),
    quiet(core.call("account.status", {})),
    quiet((core.call("ui.settings", {}) as Promise<UiSettings>)),
    quiet((core.call("plugin.ui", {}) as Promise<{ plugins: UiPluginView[] }>)),
  ]);
  // One plugin.list, never a call per plugin: what each may do is on the Plugins page, for the one opened.
  const plugins = list?.plugins ?? [];
  // The base theme is the plain one (spec, open question 14).
  const name = (id: string) => (id === "moss/base-theme" ? "Plain" : plain(plugins.find((p) => p.id === id)?.name) || id);
  const themes = (pluginUi?.plugins ?? []).flatMap((p) => p.themes.map((t) => ({ id: `${p.pluginId}#${t.id}`, name: p.themes.length > 1 ? `${name(p.pluginId)}: ${t.id}` : name(p.pluginId) })));
  const langs = new Set<string>(["en-US"]);
  for (const p of pluginUi?.plugins ?? []) for (const l of p.locales) langs.add(l.lang);
  return {
    plugins,
    ...(account?.user ? { account: account.user.name ?? account.user.email ?? "" } : {}),
    ...(account !== undefined ? { signedIn: account.signedIn === true } : {}),
    language: ui?.language ?? "en-US",
    ...(ui?.globalTheme ? { globalTheme: ui.globalTheme } : {}),
    ...(ui?.appearance ? { appearance: ui.appearance } : {}),
    themes,
    languages: [...langs].map(languageOf),
  };
}

/** Settings' page; or, for the window's search, only its rows; or, with neither open, only the cards about what the person started. */
export function SettingsEntry({ props }: { props: SettingsEntryProps }) {
  if (props.ownCards !== undefined) return <div className="cl-settings__alone" data-code-settings=""><SettingsCards only={props.ownCards} /></div>;
  return props.onActions !== undefined ? <SettingsRows navigate={props.navigate} onActions={props.onActions} /> : <SettingsPage props={props} />;
}

function SettingsPage({ props }: { props: SettingsEntryProps }) {
  const api = usePluginApi();
  const core = useCore();
  const openLink = useOpenLink();
  // `languages` opens the language chooser over Appearance (the welcome guide's and the gallery's door).
  const start = props.params?.section;
  const asked = start === "key" ? "keys" : start && start !== "languages" ? start : "appearance";
  // The open page outlives a reload of this window's document.
  const [section, setSection] = useKept<SettingsSection | string>("settings.section", asked);
  /** The first look at the place it was opened at: the page is already that one, or the one they had gone to before the reload. */
  const opening = useRef(true);
  const [picking, setPicking] = useState(start === "languages");
  const [item, setItem] = useState<string | undefined>(start === "key" ? undefined : props.params?.item);
  // A place can open Settings again while it is open (at another device).
  useEffect(() => {
    const elsewhere = opening.current && section !== asked;
    opening.current = false;
    if (elsewhere) return;
    if (start === "key") {
      const plugin = (props.params?.item ?? "").split(" ")[0]!;
      setSection("keys");
      setItem(undefined);
      const call = core?.call as ((m: string, p: unknown) => Promise<{ auth?: { index: number; method: string }[] }>) | undefined;
      void call?.("plugin.auth.list", { id: plugin }).then((r) => {
        const index = r.auth?.find((a) => a.method === "api-key")?.index;
        if (index !== undefined) setItem(`${plugin}#${index}`);
      }).catch(() => undefined);
      return;
    }
    if (start === "languages") setPicking(true);
    else if (start) setSection(start);
    setItem(props.params?.item);
  }, [start, props.params?.item]);
  const [logs, setLogs] = useState<{ name: string; lines: string[] } | undefined>(undefined);
  const [loaded, setLoaded] = useState<Loaded | undefined>(undefined);
  const [revision, setRevision] = useState(0);
  // Light / dark / system is the core's `appearance` alone (the app's main process applies it): what a pick set until the
  // core is read again, else what the core has, else system.
  const [failure, setFailure] = useState<string | undefined>(undefined);
  // Each control's save (SettingsModalProps.saves): one at a time per control, and back to the stored value when it fails.
  const busyRef = useRef(new Set<string>());
  const [busy, setBusy] = useState<ReadonlySet<string>>(() => new Set());
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());
  const beginSave = (path: string): boolean => {
    if (busyRef.current.has(path)) return false;
    busyRef.current.add(path);
    setBusy(new Set(busyRef.current));
    setFailed((f) => { if (!f.has(path)) return f; const n = new Set(f); n.delete(path); return n; });
    return true;
  };
  const endSave = (path: string, ok: boolean) => {
    busyRef.current.delete(path);
    setBusy(new Set(busyRef.current));
    if (!ok) setFailed((f) => new Set(f).add(path));
  };
  // The sandbox row's door to the core, kept the same between draws.
  const sandboxCall = useMemo(() => (core ? (m: string) => (core.call as (m: string, p: unknown) => Promise<unknown>)(m, {}) : undefined), [core]);
  const terminalCall = useMemo(() => (core ? (m: string, p: unknown) => (core.call as (m: string, p: unknown) => Promise<unknown>)(m, p) : undefined), [core]);
  const versionCall = useMemo(() => (core ? () => (core.call as (m: string, p: unknown) => Promise<unknown>)("release.status", {}) : undefined), [core]);
  const [themePick, setThemePick] = useState<"light" | "dark" | "system" | undefined>(undefined);
  const [computers, setComputers] = useState<Awaited<ReturnType<NonNullable<NonNullable<typeof api.computers>["list"]>>>>([]);
  const [devices, setDevices] = useState<Awaited<ReturnType<NonNullable<typeof api.devices>["list"]>>>([]);
  // A kept card rule names its bot by its id (bots are MOSS's to show; this window reads none of their data).
  const bots: { id: string; name: string }[] = [];
  // Tools: read when the section or a plugin's page may show them, and again after each change (a card's rule taken back, a value set).
  const [toolsRaw, setToolsAnswer] = useState<ToolsAnswer | undefined>(undefined);
  const [toolsRev, setToolsRev] = useState(0);
  useEffect(() => {
    if ((section !== "tools" && section !== "plugins") || core === undefined) return;
    let live = true;
    void (core.call as (m: string, p: unknown) => Promise<ToolsAnswer>)("tool.permissions", {}).then((r) => live && setToolsAnswer(r), () => live && setFailure(S.choiceFailed(S.section.tools)));
    return () => { live = false; };
  }, [section, core, toolsRev]);
  // One at a time (spec §5.4): the points' pickers on the Plugins page, read when it opens, after a pick, and after a
  // plugin is switched (its fillers change).
  const [oneRaw, setOneRaw] = useState<{ points: { point: string; title: string | { en: string }; fillers: OneAtATimeView["fillers"]; active?: OneAtATimeView["active"]; chosen?: OneAtATimeView["chosen"] }[] } | undefined>(undefined);
  const [oneRev, setOneRev] = useState(0);
  useEffect(() => {
    if (section !== "plugins" || core === undefined) return;
    let live = true;
    void (core.call as (m: string, p: unknown) => Promise<NonNullable<typeof oneRaw>>)("point.active.list", {}).then((r) => live && setOneRaw(r), () => undefined);
    return () => { live = false; };
  }, [section, core, oneRev, revision]);
  const toolsCall = (m: string, p: unknown): void => {
    setFailure(undefined);
    void (core!.call as (m: string, p: unknown) => Promise<unknown>)(m, p).then(() => setToolsRev((r) => r + 1), () => setFailure(S.choiceFailed(S.section.tools)));
  };
  // Keys and sign-ins: every enabled plugin's (`plugin.auth.list`), read when the section is open and after each change.
  const [keys, setKeys] = useState<KeyRow[] | undefined>(undefined);
  const [keysRev, setKeysRev] = useState(0);
  useEffect(() => {
    if (section !== "keys" || core === undefined || loaded === undefined) return;
    let live = true;
    const call = core.call as (m: string, p: unknown) => Promise<{ auth?: { index: number; method: KeyRow["method"]; state: string; account?: string; reason?: string; secret?: string }[] }>;
    void Promise.all(loaded.plugins.filter((p) => p.enabled).map((p) => call("plugin.auth.list", { id: p.id }).then((r) => withSavedKey(r.auth ?? []).map((a, _i, all): KeyRow => {
      const connected = a.state === "signed-in";
      // A plugin with several sign-ins (Conversation's live-source keys) names each row by its secret,
      // or every row would read alike and none could be found by its source's name.
      const pluginName = plain(p.name);
      const name = all.length > 1 && a.secret ? `${pluginName} · ${secretName(a.secret)}` : pluginName;
      return { id: `${p.id}#${a.index}`, name, method: a.method, connected, status: a.account ?? (a.method === "api-key" ? S.keysSaved : S.keysSignedIn), ...(a.saved !== undefined && !connected ? { saved: `${p.id}#${a.saved}` } : {}), ...(a.method === "core" && !connected ? { byAccount: { signedIn: a.account !== undefined, waiting: a.state === "refreshing", ...(a.reason !== undefined ? { why: a.reason } : {}) } } : {}) };
    }), () => [] as KeyRow[]))).then((all) => live && setKeys(all.flat()));
    return () => { live = false; };
  }, [section, core, loaded, keysRev]);
  // One that waits for the person's account goes on once the browser came back: read again meanwhile.
  const waitsForAccount = section === "keys" && keys?.some((k) => k.byAccount?.waiting === true) === true;
  useEffect(() => {
    if (!waitsForAccount) return;
    const t = setInterval(() => setKeysRev((n) => n + 1), props.accountTimers?.pollMs ?? 2_000);
    return () => clearInterval(t);
  }, [waitsForAccount]);
  // Whether this host lets Settings reach the sign-ins: the tab is listed from the first paint (the list never moves under a
  // press), and its buttons come once one read has answered, so a host whose core keeps `plugin.auth.*` to the app's own
  // window shows no button that could only fail.
  const [keysReachable, setKeysReachable] = useState(false);
  useEffect(() => {
    if (core === undefined || loaded === undefined || keysReachable) return;
    const first = loaded.plugins.find((p) => p.enabled);
    if (first === undefined) return;
    let live = true;
    void (core.call as (m: string, p: unknown) => Promise<unknown>)("plugin.auth.list", { id: first.id }).then(() => { if (live) setKeysReachable(true); }, () => undefined);
    return () => { live = false; };
  }, [core, loaded, keysReachable]);
  // MOSS's own key dialog is a window of its own: the rows are read again when this page has the focus back.
  useEffect(() => {
    if (section !== "keys") return;
    const again = () => setKeysRev((n) => n + 1);
    window.addEventListener("focus", again);
    return () => window.removeEventListener("focus", again);
  }, [section]);
  const keyCall = (id: string, method: "plugin.auth.signIn" | "plugin.auth.signOut", extra: Record<string, unknown> = {}): Promise<{ state?: string; applied?: boolean }> => {
    const at = id.lastIndexOf("#");
    return (core!.call as (m: string, p: unknown) => Promise<{ state?: string; applied?: boolean }>)(method, { id: id.slice(0, at), index: Number(id.slice(at + 1)), ...extra });
  };
  // Which plugin the notice switches are saved in: asked with the page's read. A press made meanwhile waits for the answer, and one
  // after a failed read asks again.
  const notifier = useRef<Promise<string | undefined> | undefined>(undefined);
  const askNotifier = async (loading: Promise<Loaded>): Promise<string | undefined> => {
    const active = await core!.call("point.active.list", {})
      .then(r => r.points.find((p: OneAtATimeView) => p.point === "desktop.notifier")?.active?.pluginId, () => undefined);
    return active ?? desktopNotifier((await loading).plugins, async id => (await core!.call("plugin.get", { id })).plugin.manifest);
  };
  const [own, setOwn] = useState<{ appearance?: SettingsValues["appearance"]; notifications?: SettingsValues["notifications"] }>({});
  // The controls pressed since the last read of the settings began: that read was asked before the press, so its answer holds the
  // value as it was and must not put it back on the screen (the stored value is the press's already; window row 13).
  const pressedSince = useRef(new Set<string>());
  // Pairing and removing a device (spec §8.1): the user's own press in this page's frame (`devices.manage`). Adding a device is the
  // engine's sealed card, raised by the engine itself once the other device is in: only the join result carries the comparison words
  // (the engine cuts them from every app event) and has no call that confirms. What the page is told is the
  // step and the other device's name (`pairing_changed`); removing a device is a card too (`device.revoke` answers `applied: false`
  // and its id, and the window closes Settings while the card waits).
  const [pairing, setPairing] = useState<SettingsPairing | undefined>(undefined);
  const pairingRef = useRef<{ id: string; finishSetup?: () => void } | undefined>(undefined);
  const [removedHere, setRemovedHere] = useState<Awaited<ReturnType<NonNullable<typeof api.devices>["list"]>>>([]);
  // The ones this environment alone had removed come with the engine's own answer to this page (`devices.manage`), not with every part's list.
  const [unconfirmed, setUnconfirmed] = useState<typeof removedHere>([]);
  const readRemoved = (): void => void (core?.call as undefined | ((m: string, p: unknown) => Promise<{ removedHere?: typeof removedHere; unconfirmed?: typeof removedHere }>))?.("device.list", {}).then((r) => { setRemovedHere(r.removedHere ?? []); setUnconfirmed(r.unconfirmed ?? []); }, () => undefined);
  const refreshDevices = (): void => {
    void api.devices?.list().then((d) => setDevices(d), () => undefined);
    readRemoved();
  };
  useEffect(() => { if (section === "devices") readRemoved(); }, [section === "devices", core]);
  useEffect(() => {
    if (core === undefined) return;
    const offs = [
      core.on("pairing_changed", (e) => {
        const now = pairingRef.current;
        if (now === undefined || e.pairingId !== now.id) return;
        const peerName = typeof e.peerName === "string" && e.peerName !== "" ? e.peerName : undefined;
        switch (e.step) {
          case "waiting":
            // A device was turned away at this code's door: the engine says so in its own words, and the code goes on working.
            if (typeof e.reason === "string" && e.reason !== "") {
              const note = e.reason.slice(0, 300);
              setPairing((p) => ({ ...p, note }));
            }
            break;
          case "words":
          case "card":
            setPairing((p) => ({ ...p, checking: true, ...(peerName ? { peerName } : {}) }));
            break;
          case "done":
            pairingRef.current = undefined;
            setPairing({ ended: S.pairDone });
            now.finishSetup?.();
            refreshDevices();
            break;
          case "expired":
            pairingRef.current = undefined;
            setPairing({ ended: S.pairExpired });
            break;
          case "failed":
            pairingRef.current = undefined;
            setPairing({ ended: S.pairFailed(typeof e.reason === "string" ? e.reason : "") });
            break;
        }
      }),
      core.on("device_changed", refreshDevices),
      core.on("device_removed", refreshDevices),
    ];
    return () => offs.forEach((off) => off());
  }, [core, api]);
  const [space, setSpace] = useState<LibrarySpace | undefined>(undefined);
  useEffect(() => (section !== "devices" || core === undefined ? undefined : watchCopying(core.call as (m: string, p: unknown) => Promise<unknown>, setSpace)), [section, core]);
  // The relay the links use (§8.3): read when the devices are shown, and again after each choice.
  const [relay, setRelay] = useState<RelayChoice | undefined>(undefined);
  useEffect(() => {
    if (section !== "devices" || core === undefined) return;
    let live = true;
    void (core.call as (m: string, p: unknown) => Promise<RelayChoice>)("device.relay.get", {}).then((r) => live && setRelay(r), () => undefined);
    return () => { live = false; };
  }, [section, core, revision]);
  // How agents reach other environments (`computers.mode`): the one settings list's entry for this environment, as it
  // stands (title, choices, help, value); a pick goes back through `settings.set` and the entry is read again after it
  // or when the app signals a change or reconnect.
  const [attach, setAttach] = useState<{ computer: string; entry: { title: string; help?: string; value: string; choices: { value: string; title: string }[]; change: string } } | undefined>(undefined);
  const [botsRun, setBotsRun] = useState<string>();
  const [shard, setShard] = useState<{ computer: string; value: ReturnType<typeof readShard> }>();
  const [phoneAlerts, setPhoneAlerts] = useState<{ computer: string; rows: SettingsValues["phoneAlerts"] }>();
  const [attachRev, setAttachRev] = useState(0);
  const [toolType, setToolType] = useState<typeof attach>();
  const [waitingForList, setWaitingForList] = useState(true);
  // A setting changed (here, on another device, or by MOSS in a conversation): everything the pages show is read again.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = core?.on("moss.settings.invalidate", () => {
      setAttachRev((n) => n + 1);
      // The rest (the theme, the plugins, the notifier's switches, the tools) once a burst has settled.
      clearTimeout(timer);
      timer = setTimeout(() => { setRevision((n) => n + 1); setToolsRev((n) => n + 1); setKeysRev((n) => n + 1); }, 300);
    });
    return () => { clearTimeout(timer); off?.(); };
  }, [core]);
  const [environments, setEnvironments] = useState<ListedEnvironment[] | undefined>(undefined);
  const language = windowLanguage();
  // The door's changes settle once the list that holds them is in.
  const listRead = useRef<(() => void)[]>([]);
  useEffect(() => {
    if (core === undefined) return;
    let live = true;
    void (core.call as (m: string, p: unknown) => Promise<{ botsRun?: { heldBy?: { kind: string; computer?: string } | null; paused: boolean }; computers?: (Omit<ListedEnvironment, "entries"> & { entries?: ListedEnvironment["entries"] })[] }>)("settings.list", { look: true, whole: true })
      .finally(() => { for (const done of listRead.current.splice(0)) done(); })
      .then((r) => {
        if (!live) return;
        const listed = (r.computers ?? []).map(c => listedEnvironment({ ...c, entries: c.entries ?? [] }));
        setEnvironments(listed);
        const mine = listed.find(c => c.self);
        setWaitingForList(false);
        setPhoneAlerts(mine && { computer: mine.computer, rows: mine.entries?.flatMap(e =>
          e.id.startsWith("push.") && !e.id.startsWith("push.bot.") && e.change === "yes" && typeof e.value === "boolean"
            ? [{ id: e.id, title: e.title, help: e.help, value: e.value }] : []) });
        const holder = r.botsRun?.heldBy;
        const name = holder?.kind === "self" ? mine?.computer ?? windowText("moss.settings.dynamic.here") : holder?.computer;
        setBotsRun(r.botsRun?.paused ? windowText("moss.settings.dynamic.paused", { name: name ?? windowText("moss.settings.dynamic.other") })
          : holder ? windowText("moss.settings.dynamic.running", { name: name ?? windowText("moss.settings.dynamic.another") }) : undefined);
        const design = mine?.entries?.find((x) => x.id === SHARD_ID);
        setShard(mine && design?.change === "yes" ? { computer: mine.computer, value: readShard(design.value) } : undefined);
        const type = mine?.entries?.find((x) => x.id === "coding.toolType");
        setToolType(mine && type?.choices && typeof type.value === "string" ? { computer: mine.computer, entry: {
          title: type.title, help: type.help, value: type.value, change: type.change,
          choices: type.choices.map((c) => ({ value: String(c.value), title: c.title })),
        } } : undefined);
        const e = mine?.entries?.find((x) => x.id === "computers.mode");
        if (mine === undefined || e === undefined || !Array.isArray(e.choices)) return;
        setAttach({ computer: mine.computer, entry: { title: e.title, ...(e.help !== undefined ? { help: e.help } : {}), value: typeof e.value === "string" ? e.value : "", choices: e.choices.map((c) => ({ value: String(c.value), title: c.title })), change: e.change } });
      }, () => { if (live) setWaitingForList(false); });
    return () => { live = false; };
  }, [core, attachRev, language]);
  const door = useMemo(() => {
    if (core === undefined) return undefined;
    const call = core.call as (m: string, p: unknown) => Promise<unknown>;
    return settingsDoor(call, {
      // Listed from the first paint, before the list answers: the section list never moves under a press.
      environments: environments ?? [],
      changed: () => new Promise<void>((done) => { listRead.current.push(done); setAttachRev((n) => n + 1); }),
      openKey: (id, key) => call("ui.secret", { id, key }),
      openLink: (url) => void openLink(url),
    });
  }, [core, environments]);
  const pairCall = (m: string, p: unknown): Promise<any> => (core!.call as (m: string, p: unknown) => Promise<unknown>)(m, p);
  /** One of the page's changes: the line of the last one that failed goes, and this one's own says why if it isn't taken. */
  const act = (method: string, params: unknown, what: string, then: () => void = () => undefined): void => {
    setFailure(undefined);
    void pairCall(method, params).then(then, (err: unknown) => { if (!leftAsItWas(err)) setFailure(refusal(err) ?? S.choiceFailed(what)); });
  };
  /** One pairing is asked for at a time: a second press meanwhile is the same press. */
  const asking = useRef(false);
  const askPairing = (method: string, params: unknown, then: (r: any) => void): void => {
    if (asking.current) return;
    asking.current = true;
    void pairCall(method, params).then(then, pairingFailed).finally(() => { asking.current = false; });
  };
  const pairingFailed = (err: unknown): void => {
    pairingRef.current = undefined;
    const reason = err instanceof Error ? errorWords(err) : "";
    // Setup normally keeps unknown errors off the page. Only the known
    // pairing outcomes and the engine's named recovery advice belong here.
    const message = err instanceof Error ? err.message : "";
    const recovery = ["the other device refused the pairing", "already paired", "the pairing is taken"].some((line) => message.endsWith(line)) ||
      message.includes("This change couldn't be saved on this environment. Check its disk:") ||
      message.includes("is already paired there. In Settings → Devices there, remove") ||
      message.includes("is already paired here. In Settings → Devices here, remove");
    setPairing({ ended: S.pairFailed(item !== "setup-join" || recovery ? reason : "") });
  };
  // The core's choice, read again, is what the control shows from then on.
  useEffect(() => setThemePick(undefined), [loaded]);

  useEffect(() => {
    let live = true;
    pressedSince.current.clear();
    const loading = core && load(core);
    loading?.then((l) => live && setLoaded(l), () => undefined);
    api.computers?.list?.().then((c) => live && setComputers(c), () => undefined);
    api.devices?.list().then((d) => live && setDevices(d), () => undefined);
    // The switches edit the notifier's own fields, just like the Plugins page. Asked as Settings opens, whichever page is shown: Notifications
    // then has the saved values when it is opened, and doesn't show the defaults first (window row 13).
    notifier.current = loading && askNotifier(loading).catch(() => undefined);
    const notices = notifier.current?.then(async (id) => (id && live ? (await core!.call("plugin.settings.get", { id })).settings : [])).catch(() => []);
    void Promise.all(APPEARANCE_KEYS.map(async (field) => {
      const key = settingKey("appearance", field);
      return [key, await api.settings.get(key)] as const;
    })).then(
      async (pairs) => {
        const fields = await notices;
        if (!live) return;
        const got = new Map(pairs);
        for (const { key, value } of fields ?? []) got.set(settingKey("notifications", key), value);
        const pick = <G extends "appearance" | "notifications">(group: G, fields: readonly string[]) => {
          const out: Record<string, unknown> = {};
          for (const f of fields) {
            const v = got.get(settingKey(group, f));
            if (v !== undefined && !pressedSince.current.has(settingKey(group, f))) out[f] = v;
          }
          return Object.keys(out).length > 0 ? out : undefined;
        };
        const appearance = pick("appearance", APPEARANCE_KEYS);
        const notifications = pick("notifications", NOTIFICATION_KEYS);
        setOwn((o) => ({ appearance: { ...(o.appearance ?? DEFAULT_APPEARANCE), ...appearance } as SettingsValues["appearance"], notifications: { ...(o.notifications ?? DEFAULT_NOTIFICATIONS), ...notifications } as SettingsValues["notifications"] }));
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [api, core, revision]);

  const added = useSpotEntries("settings.section");
  // While Settings is open the window isn't loaded anew for a plugin that is installed or turned on: the page, what is typed in it and the
  // place in it stay. A page that a plugin brings itself is the exception: it may be the very one the window has to be loaded anew for.
  useHoldAwake(!added.entries.some((e) => !e.bundled && `${e.pluginId}#${e.id}` === section), { survivesQuit: true });
  const extra: ExtraSection[] = added.entries.map((e) => {
    const ref = `${e.pluginId}#${e.id}`;
    return { id: ref, title: fieldText(e.fields?.title) ?? e.pluginId, render: () => <Spot name="settings.section" only={ref} /> };
  });

  // Reserve the coding tab while the first list is in flight. Otherwise its
  // arrival moves every extension one row underneath a pending press.
  if (core && waitingForList) extra.push({
    id: "coding.toolType", title: windowText("moss.settings.ui.toolType"), icon: <IconToolType />,
    render: () => <p role="status" className="cl-settings__note">{windowText("moss.settings.ui.readingTheToolType")}</p>,
  });

  // One source for "the main computer" on both pages: the devices list's mark, the computer the person chose (what "Make X the
  // main computer" sets, and what the CLI and the sidebar's banner name). The computers list's mark follows who runs the bots
  // right now (a takeover, an outage), so it only stands in while no device is marked (a single computer with no choice made).
  const main = devices.find((d) => d.isMain)?.name ?? (devices.some((d) => d.isMain) ? "" : computers.find((c) => c.isMain)?.name ?? "");
  const accountControls = useAccount({
    call: core ? (m, p) => (core.call as (m: string, p: unknown) => Promise<unknown>)(m, p) : undefined,
    signedIn: loaded?.signedIn,
    reload: () => setRevision((r) => r + 1),
    onKey: () => setKeysRev((n) => n + 1),
    ...(props.accountTimers ?? {}),
  });
  const values: SettingsValues = {
    account: { name: loaded?.account ?? "", main },
    appearance: { ...(own.appearance ?? DEFAULT_APPEARANCE), theme: themePick ?? loaded?.appearance ?? "system" } as SettingsValues["appearance"],
    language: { id: loaded?.language ?? "en-US", name: languageOf(loaded?.language ?? "en-US").native },
    notifications: own.notifications ?? DEFAULT_NOTIFICATIONS,
    phoneAlerts: phoneAlerts?.rows,
    plugins: (loaded?.plugins ?? []).map(pluginRow),
    themes: loaded?.themes.map(t => t.id.startsWith("moss/base-theme#") && t.name === "Plain" ? { ...t, name: windowText("moss.settings.plainTheme") } : t) ?? [],
    theme: loaded?.globalTheme ?? loaded?.themes[0]?.id ?? "",
    // A level is the settings list's own entry: read, changed and offered as the list says (off or older: said, not offered).
    levels: computers.map((c) => {
      const entry = environments?.find((e) => e.computer === c.name)?.entries.find((e) => e.id === "computer.level");
      return { computer: c.name, ...(c.link === "self" ? { here: true } : {}), ...botLevelView(c.level, entry), ...(entry?.change === "yes" || entry?.change === "confirm" ? {} : { fixed: true as const }) };
    }),
    levelOptions: [
      { id: "ask-risky", label: windowText("moss.settings.ui.askBeforeRiskyActions") },
      { id: "automatic", label: windowText("moss.settings.ui.fullyAutomatic") },
    ],
    ...(botsRun ? { botsRun } : {}),
    devices: [...devices.map((d) => ({ id: d.id, name: d.name, kind: deviceKind(d), ...filesOf(space, d.name), ...(d.apps ? { apps: d.apps } : {}), ...(d.isThis ? { here: true } : {}), ...(d.isMain ? { main: true } : {}), ...(d.online ? { online: true } : {}), ...(d.lastSeenAt !== undefined ? { lastSeen: d.lastSeenAt } : {}), since: d.addedAt, ...(d.keys !== undefined && d.keys.length > 0 ? { keys: d.keys.map((k) => ({ program: k.program, words: k.words.join(" ") })) } : {}) })),
      ...removedHere.map((d) => ({ id: d.id, name: d.name, kind: deviceKind(d), removedHere: true })),
      ...unconfirmed.map((d) => ({ id: d.id, name: d.name, kind: deviceKind(d), unconfirmed: true }))],
  };

  const onChange = (path: string, value: unknown) => {
    if (phoneAlerts?.rows?.some(e => e.id === path) && typeof value === "boolean") {
      if (!beginSave(path)) return;
      void pairCall("settings.set", { computer: phoneAlerts.computer, id: path, value }).then(
        r => { endSave(path, r?.applied === true); setAttachRev(n => n + 1); },
        () => endSave(path, false),
      );
      return;
    }
    const [head, key, field] = path.split(".");
    if (head === "appearance" && key === "theme") {
      if ((value === "light" || value === "dark" || value === "system") && core) {
        setThemePick(value);
        setFailure(undefined);
        // The core is read again after the call: the control then shows the core's value, so a change made elsewhere shows
        // too. A call that fails puts the control back and says so.
        void core.call("ui.set", { patch: { appearance: value } }).then(
          () => setRevision((r) => r + 1),
          () => { setThemePick(undefined); setFailure(S.choiceFailed(S.theme)); },
        );
      }
    } else if ((head === "appearance" || head === "notifications") && key) {
      // Shown at once; saved in the person's press. Refused or failed: back to the stored value, and the line beside it says so.
      if (!beginSave(path)) return;
      const stored = (values[head] as Record<string, unknown>)[key];
      const put = (v: unknown) => setOwn((o) => (head === "appearance"
        ? { ...o, appearance: { ...(o.appearance ?? values.appearance), [key]: v } as SettingsValues["appearance"] }
        : { ...o, notifications: { ...(o.notifications ?? values.notifications), [key]: v } as SettingsValues["notifications"] }));
      put(value);
      pressedSince.current.add(settingKey(head, key));
      void Promise.resolve().then(async () => {
        if (head === "appearance") return api.settings.set(settingKey(head, key), value);
        const id = await notifier.current ?? await askNotifier(load(core!));
        const result = id ? await core?.call("plugin.settings.set", { id, key, value }) : undefined;
        if (!result?.applied) throw new Error("Notification setting was not saved");
      }).then(
        () => endSave(path, true),
        () => { put(stored); endSave(path, false); },
      );
    } else if (head === "theme" && typeof value === "string" && core) {
      // A theme is `<plugin-id>#<theme-id>` (B's `ThemeRef`).
      setFailure(undefined);
      if (value.includes("#")) void core.call("ui.set", { patch: { globalTheme: value } }).then(() => setRevision((r) => r + 1), () => setFailure(S.choiceFailed(S.themePlugin)));
    } else if (head === "plugins" && key && field === "enabled" && core) {
      if (!beginSave(path)) return;
      void core.call("plugin.setEnabled", { id: key, enabled: value === true }).then(
        () => { setRevision((r) => r + 1); endSave(path, true); },
        () => endSave(path, false),
      );
    }
  };

  if (picking) {
    return (
      <LanguageChooser
        languages={loaded?.languages.map(({ id }) => languageOf(id)) ?? [languageOf("en-US")]}
        current={values.language.id}
        onPick={(lang) => {
          setPicking(false);
          setFailure(undefined);
          void core?.call("ui.set", { patch: { language: lang } }).then(() => setRevision((r) => r + 1), () => setFailure(S.choiceFailed(S.language)));
        }}
        onClose={() => setPicking(false)}
      />
    );
  }

  return (
    <SettingsModal
      cards={<SettingsCards {...(props.params?.card === undefined ? {} : { asked: props.params.card })} {...(props.cardsHere === undefined ? {} : { here: props.cardsHere })} />}
      {...(failure !== undefined ? { failure } : {})}
      onOpenLink={(url) => void openLink(url)}
      saves={{ busy, failed }}
      {...(door ? { door } : {})}
      {...(core && waitingForList ? { waiting: true } : {})}
      section={section}
      listed={added.loaded}
      onSection={(s) => {
        setLogs(undefined);
        setSection(s);
        setItem(undefined);
        setFailure(undefined);
      }}
      {...(item !== undefined ? { item } : {})}
      onClose={() => props.close?.()}
      values={values}
      hideRows={["appIcon"]}
      waitingForThemes={core !== undefined && loaded === undefined}
      onChange={onChange}
      onOpenLanguage={() => setPicking(true)}
      {...(accountControls !== undefined ? { account: accountControls } : {})}
      {...(core
        ? {
            // The setup guide is the app's own page over the window: Settings steps aside for it.
            onOpenSetup: () => void (core.call as (m: string, p: unknown) => Promise<unknown>)("app.openSetup", {}).then(() => props.close?.(), () => setFailure(S.setupGuideFailed)),
            onOpenFile: () => void (core.call as (m: string, p: unknown) => Promise<unknown>)("settings.openFile", {}).catch((err: unknown) => setFailure(err instanceof Error ? errorWords(err) : S.settingsFileFailed)),
            // The deletion lane: the person's press asks; the engine's sealed card decides (Settings steps aside for it).
            ...(loaded?.account !== undefined ? { onDeleteAccount: () => void (core.call as (m: string, p: unknown) => Promise<unknown>)("account.delete", {}).then(() => props.close?.(), () => setFailure(S.deletionFailed)) } : {}),
            onEraseEverything: () => void (core.call as (m: string, p: unknown) => Promise<unknown>)("home.erase", {}).then(() => props.close?.(), () => setFailure(S.deletionFailed)),
          }
        : {})}
      {...(props.navigate ? { onOpenPlugin: (id: string) => props.navigate!({ route: "plugins", params: { id } }), onOpenPluginManager: () => props.navigate!({ route: "plugins", params: {} }) } : {})}
      {...(core
        ? {
            onOpenPluginLogs: (id: string) =>
              void core.call("plugin.logs", { id, lines: 200 }).then((r) => { setFailure(undefined); setLogs({ name: values.plugins.find((p) => p.id === id)?.name ?? id, lines: r.lines }); }, () => setFailure(S.notRead(values.plugins.find((p) => p.id === id)?.name ?? id))),
            // A level goes through the settings list (`settings.set`): main asks its own question before Fully automatic. Pairing, removing a device and making a computer the main
            // one are (`devices.manage`), each ending in the engine's own sealed card (lane XC 5c: after a main computer
            // restarts with its peer off, this is how the person takes the bots back).
            onMakeMain: (id: string) => {
              act("main.set", { device: id }, S.section.devices, refreshDevices);
            },
            onLeave: () => {
              act("device.leave", {}, S.section.devices);
            },
            onAddBack: (id: string) => {
              act("device.addBack", { id }, S.section.devices);
            },
            onRequestLevel: (computer: string, level: string) => {
              act("settings.set", { computer, id: "computer.level", value: level }, S.section.levels, () => setAttachRev((n) => n + 1));
            },
            onPairBegin: () => {
              askPairing("device.pair.begin", {},
                (r: { pairingId: string; code?: string; qr?: string; expiresAt?: number }) => {
                  pairingRef.current = { id: r.pairingId };
                  setPairing({ ...(r.code ? { code: r.code } : {}), ...(r.qr ? { qr: r.qr } : {}), ...(typeof r.expiresAt === "number" ? { expiresAt: r.expiresAt } : {}) });
                },
              );
            },
            onPairJoin: (code: string) => {
              askPairing("device.pair.join", { code },
                (r: { pairingId: string; peerName?: string; words?: string[] }) => {
                  pairingRef.current = { id: r.pairingId, ...(item === "setup-join" ? { finishSetup: () => props.close?.() } : {}) };
                  setPairing({ checking: true, joining: true, ...(r.peerName ? { peerName: r.peerName } : {}), ...(r.words ? { words: r.words } : {}) });
                },
              );
            },
            onPairCancel: () => {
              const now = pairingRef.current;
              pairingRef.current = undefined;
              setPairing(undefined);
              if (now) void pairCall("device.pair.cancel", { pairingId: now.id }).then(() => undefined, () => undefined);
            },
            onRemoveDevice: (id: string) => {
              act("device.revoke", { id }, S.section.devices);
            },
            onSetRelay: (choice: RelayChoice) => {
              setFailure(undefined);
              void pairCall("device.relay.set", choice).then((r: RelayChoice) => setRelay({ ...r }), () => { setFailure(S.choiceFailed(S.relayTitle)); void pairCall("device.relay.get", {}).then((r: RelayChoice) => setRelay({ ...r }), () => undefined); });
            },
          }
        : {})}
      {...(pairing ? { pairing } : {})}
      {...(sandboxCall ? { sandboxCall } : {})}
      {...(terminalCall ? { terminalCall } : {})}
      {...(versionCall ? { versionCall } : {})}
      changes={revision}
      keys={keys}
      keysListed={core !== undefined}
      {...(core && keysReachable
        ? {
            // A key is never typed into this page here: MOSS's own key dialog takes it (`ui.secret`, the app's door), and
            // the row is read again when the dialog's change arrives.
            onKeyDialog: (id: string) => {
              const at = id.lastIndexOf("#");
              return (core.call as (m: string, p: unknown) => Promise<unknown>)("ui.secret", { id: id.slice(0, at), index: Number(id.slice(at + 1)) }).then(() => { setKeysRev((n) => n + 1); return undefined; });
            },
            onKeySignIn: (id: string) => keyCall(id, "plugin.auth.signIn").then((r) => { setKeysRev((n) => n + 1); return r.state === "signed-in" ? S.keysSignedIn : S.finishSigningIn; }),
            onKeyRemove: (id: string) => keyCall(id, "plugin.auth.signOut").then(() => { setKeysRev((n) => n + 1); return S.keysCardNote; }),
          }
        : {})}
      {...(relay ? { relay } : {})}
      {...(shard && core ? { shard: {
        value: shard.value,
        save: async (design: ReturnType<typeof readShard>) => {
          const result = await pairCall("settings.set", { computer: shard.computer, id: SHARD_ID, value: JSON.stringify(design) });
          if (!result?.applied) throw new Error("Shard was not saved");
          setShard({ computer: shard.computer, value: readShard(result.entry.value) });
        },
      } } : {})}
      {...(attach ? { attach: attach.entry } : {})}
      {...(core && toolType ? { toolType: toolType.entry, onSetToolType: (value: string) => {
        const id = "coding.toolType";
        if (!beginSave(id)) return;
        void pairCall("settings.set", { computer: toolType.computer, id, value }).then(
          (r) => { endSave(id, r?.applied === true); setAttachRev((n) => n + 1); },
          () => endSave(id, false),
        );
      } } : {})}
      {...(core && attach
        ? {
            onSetAttach: (value: string) => {
              if (!beginSave("computers.mode")) return;
              void pairCall("settings.set", { computer: attach.computer, id: "computers.mode", value }).then(
                () => { endSave("computers.mode", true); setAttachRev((n) => n + 1); },
                () => endSave("computers.mode", false),
              );
            },
          }
        : {})}
      {...(core ? { screenCall: (method: string, params: Record<string, unknown> = {}) => (core.call as (m: string, p: unknown) => Promise<unknown>)(method, params) } : {})}
      {...(logs ? { logs: { ...logs, onBack: () => setLogs(undefined) } } : {})}
      extraSections={extra}
      {...(toolsRaw !== undefined ? { tools: toolsView(toolsRaw, (bot) => bots.find((b) => b.id === bot)?.name ?? botNameOf(bot)) } : {})}
      {...(core ? { onSetAvailability: (server: string, tool: string | undefined, availability: ToolAvailability) => toolsCall("tool.setAvailability", { server, ...(tool !== undefined ? { tool } : {}), availability }), onSetTool: (server: string, tool: string | readonly string[] | undefined, permission: ToolPermission) => toolsCall("tool.setPermission", toolChange(server, tool, permission)), onTakeBackRule: (server: string, tool: string, bot: string | undefined) => toolsCall("tool.takeBackRule", { server, tool, ...(bot === undefined ? {} : { bot }) }) } : {})}
      {...(oneRaw !== undefined ? { oneAtATime: oneRaw.points.map((p) => ({ ...p, title: fieldText(p.title) ?? p.point })) } : {})}
      {...(core ? { onPickActive: (point: string, entry: { pluginId: string; entryId: string }) => void (core.call as (m: string, p: unknown) => Promise<unknown>)("point.active.set", { point, entry }).then(() => setOneRev((r) => r + 1), () => setFailure(S.choiceFailed(S.section.plugins))) } : {})}
    />
  );
}
