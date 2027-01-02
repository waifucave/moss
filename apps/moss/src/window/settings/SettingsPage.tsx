import { fieldText } from "../../../../../plugins/moss/plugins/settings/client/local";
import { voiceSettings } from "../../shared/voice-settings";
import { botLevelView, listedEnvironment } from "../../../../../plugins/moss/plugins/settings/client/listed-words";
import { LanguageChooser, languageOf } from "../../../../../plugins/moss/plugins/settings/client/LanguageChooser";
import { windowLanguage } from "@waifucave/moss-plugin-sdk/ui";
import { windowText } from "../window-text";
// MOSS's Settings IS MOSS Code's (the owner, 2026-12-16: "make settings look like moss code settings"): the settings plugin's own
// dialog (plugins/moss/plugins/settings, SettingsModal), drawn over MOSS's window in the same form, with the same list of sections,
// "Find a setting", rows and words. This file is the wiring: MOSS's bridge feeds the dialog's values and its doors. Only what MOSS
// alone has differs: its Devices tab keeps MOSS's own content (pairing, relay, screen) for now, and Archived bots is MOSS's tab.
// No bot is in Settings: a bot's own settings are its panel (../bots/BotPanel.tsx).
//
// Every change calls the bridge straight from the person's click, change or Enter (main takes it only after a press).
import { iconComponent } from "@waifucave/moss-plugin-sdk/ui";
import { addedLine, lineGap, renewedNote, renewsLine, todayLine } from "../../shared/key-origin-text";
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { MenuSettings } from "../MenuPanel";
import type { MenuPreferences } from "../../shared/view";
import { PairDevice } from "./PairDevice";
import { bridge } from "../bridge";
import { ScreenCard } from "./ScreenCard";
import { sizeOf } from "../../../../../plugins/moss/plugins/panel/client/library/strings";
import { filesOf, watchCopying, type LibrarySpace } from "../../../../../plugins/moss/plugins/settings/client/copying";
import { KeyField, SettingsModal } from "../../../../../plugins/moss/plugins/settings/client/SettingsModal";
import { type ListedEnvironment, pluginRow, settingsDoor, type SettingsCall, toolChange, type ToolsAnswer, toolsView } from "../../../../../plugins/moss/plugins/settings/client/door";
import { OwnRow, ownEntry, ownEnvironment } from "../../../../../plugins/moss/plugins/settings/client/list";
import { WhoListens, whyNot, type Listener } from "../../../../../plugins/moss/plugins/voice/client/section";
import { S } from "../../../../../plugins/moss/plugins/settings/client/strings";
import { isOn } from "../../../../../plugins/moss/plugins/settings/client/places";
import { Row, Toggle } from "../../../../../plugins/moss/plugins/settings/client/rows";
import type { ExtraSection, KeyRow, OneAtATimeView, RelayChoice, SettingsValues, ToolsView } from "../../../../../plugins/moss/plugins/settings/client/types";
import type { AccountControls } from "../../../../../plugins/moss/plugins/settings/client/account";
import { NOTIFICATION_KEYS } from "../../shared/view";
import type { BotRow, NotificationKey, NotificationSwitches, PairingRow, SettingsView, Theme } from "../../shared/view";
import type { Level } from "@waifucave/moss-protocol";
import { Pending, Waiting } from "./card";
import { BotPanel } from "../bots/BotPanel";

export const LEVELS: readonly { value: Level; label: string }[] = [
  { value: "ask-risky", get label() { return windowText("moss.bots.askBeforeRiskyActions"); } },
  { value: "automatic", get label() { return windowText("moss.bots.fullyAutomatic"); } },
];

/** The sections MOSS shows, in MOSS Code's order. */
export const MOSS_SECTIONS = ["account", "keys", "models", "devices", "appearance", "notifications", "plugins", "tools", "opensky", "privacy", "telemetry", "levels"] as const;

/** Where an old link into MOSS's Settings lands now (its section and the row to mark): the old one-page ids (`data-settings`), MOSS
 *  Code's section ids, and a bot's old page, which is its panel. */
export function settingsPlace(where: string | undefined): { section: string; item?: string } | { bot: string } {
  if (where === undefined || where === "") return { section: "account" };
  if (where.startsWith("bot:")) return { bot: where.slice(4) };
  // The item may hold slashes itself (a plugin's id, `keys/moss/model-anthropic#0`): only the first one ends the section.
  const cut = where.indexOf("/");
  const id = cut < 0 ? where : where.slice(0, cut);
  const item = cut < 0 ? undefined : where.slice(cut + 1);
  const section = ({ "menu-bar": "menu-bar", general: "account", account: "account", setup: "account", erase: "account", sandbox: "account", "open-source": "account", keys: "keys", "sign-ins": "keys", providers: "keys", level: "levels", levels: "levels", appearance: "appearance", theme: "appearance", notifications: "notifications", devices: "devices", relay: "devices", screen: "devices", pairing: "devices", archived: "archived", library: "library", models: "models", model: "models", plugins: "plugins", tools: "tools", opensky: "opensky", privacy: "privacy", telemetry: "telemetry", voice: "voice" } as Record<string, string>)[id] ?? "account";
  return { section, ...(item !== undefined && item !== "" ? { item } : {}) };
}

const ArchiveIcon = iconComponent("archive", 16, "cl-settings-icon");
const LibraryIcon = iconComponent("library", 16, "cl-settings-icon");

export interface SettingsPageProps {
  bots: BotRow[];
  strip?: ReactNode;
  /** A bot's settings: its panel (the old link to a bot's page lands there). */
  bot?: string;
  /** Where to open: a section (`keys`, `devices`, …) or an old link's id; and a row in it to mark. */
  section?: string;
  item?: string;
  onClose?: () => void;
  /** A card waits in the window: Settings steps aside (kept as it is) so the card is in front, and is back once it is answered. */
  aside?: boolean;
  /** The line that says a bot waits for the person under it. */
  waits?: ReactNode;
  /** What the person started and has to confirm, over the page, which stays as it is. */
  asks?: ReactNode;
  onSetupGuide?: () => void;
  onWatchScreen?: (computer: string) => void;
  pairing?: PairingRow | undefined;
  devicesRev?: number;
  /** Moves when any setting changed, wherever it was changed: the pages read theirs again. */
  settingsRev?: number;
  /** Moves when a bot changed, was archived or came back. */
  botsRev?: number;
  botsRun?: import("../../shared/view").BotsRunRow | undefined;
  /** How long a sign-in nobody finishes is waited for (the engine's 10 minutes; a test's shorter one). */
  accountWaitMs?: number;
}

export function SettingsPage(props: SettingsPageProps) {
  const close = props.onClose ?? (() => undefined);
  if (props.bot !== undefined) {
    const b = props.bots.find((x) => x.id === props.bot);
    return b === undefined ? null : <BotPanel bot={b} onClose={close} rev={(props.settingsRev ?? 0) + (props.botsRev ?? 0)} {...(props.aside !== undefined ? { aside: props.aside } : {})} waits={props.waits} asks={props.asks} />;
  }
  return (
    <div className="settings-layer" hidden={props.aside === true} data-page="settings" data-settings-layer onMouseDown={(e) => { if (e.target === e.currentTarget) close(); }}>
      {props.strip}
      <Settings {...props} onClose={close} />
      {props.asks}
      {props.waits}
    </div>
  );
}

const EMPTY_VALUES: Omit<SettingsValues, "levels" | "devices"> = {
  account: { name: "", main: "" },
  appearance: { theme: "system", textSize: "default", appIcon: "auto" },
  language: { id: "en-US", name: "English" },
  notifications: { needsYou: true, agentDone: true, sounds: false },
  plugins: [],
  themes: [],
  theme: "",
  get levelOptions() { return LEVELS.map((l) => ({ id: l.value, label: l.label })); },
};

const fail = <T,>(r: T | { waiting: true }): Promise<T> => ("waiting" in (r as object) ? Promise.reject(new Error("waiting")) : Promise.resolve(r as T));

function Settings(props: SettingsPageProps & { onClose: () => void }) {
  const start = settingsPlace(props.section);
  const [section, setSection] = useState<string>("section" in start ? start.section : "account");
  const [item, setItem] = useState<string | undefined>("section" in start ? (props.item ?? start.item) : undefined);
  // Opened again at another place while it is open: follow it.
  useEffect(() => {
    const p = settingsPlace(props.section);
    if ("section" in p) { setSection(p.section); setItem(props.item ?? p.item); }
  }, [props.section, props.item]);
  const [s, setS] = useState<SettingsView | undefined>(undefined);
  const lastRead = useRef(0);
  const load = (): void => {
    const mine = ++lastRead.current;
    void bridge().settings().then(next => { if (mine === lastRead.current) setS(next); });
  };
  const waiting = (section === "levels" && (!s || s.computers === "waiting")) || (section === "devices" && (!s || s.devices === "waiting"));
  useEffect(() => {
    if (!waiting || !s) return;
    const timer = setTimeout(load, 2000);
    return () => clearTimeout(timer);
  }, [waiting, s]);
  // Read again when a device came, went or was added by a pairing (the engine's `device_changed`).
  useEffect(load, [props.devicesRev, props.settingsRev]);
  const [failure, setFailure] = useState<string | undefined>(undefined);
  const listed = useListed(props.settingsRev ?? 0, props.devicesRev ?? 0, section, props.bots);
  const { door, call } = listed;
  const [space, setSpace] = useState<LibrarySpace | undefined>(undefined);
  useEffect(() => (section !== "devices" || call === undefined ? undefined : watchCopying(call, setSpace)), [section, call]);
  const act = (method: string, params: unknown, then: () => void, failed: string): void => {
    setFailure(undefined);
    void call?.(method, params).then(then, () => { setFailure(failed); then(); });
  };
  // A plugin's switch: one press at a time, and the line beside it when it wasn't kept.
  const [saves, setSaves] = useState<{ busy: ReadonlySet<string>; failed: ReadonlySet<string> }>({ busy: new Set(), failed: new Set() });
  const switchPlugin = (path: string, id: string, enabled: boolean): void => {
    if (call === undefined || saves.busy.has(path)) return;
    setSaves({ busy: new Set([path]), failed: new Set() });
    void call("plugin.setEnabled", { id, enabled }).then(() => listed.reload()).then(() => setSaves({ busy: new Set(), failed: new Set() }), () => setSaves({ busy: new Set(), failed: new Set([path]) }));
  };
  const [relay, setRelay] = useState<RelayChoice | undefined>(undefined);
  const readRelay = (): void => { void bridge().relay().then((r) => { if (!("waiting" in r)) setRelay({ mode: r.mode, ...(r.url !== undefined ? { url: r.url } : {}) }); }, () => undefined); };
  // Only its own page shows it.
  useEffect(() => { if (section === "devices") readRelay(); }, [props.settingsRev, section === "devices"]);
  const account = useAccount(s?.account, load, props.accountWaitMs);
  const signIns = s === undefined || s.signIns === "waiting" ? undefined : s.signIns;
  // What is left today of a provider reached with the person's account. Asked for apart: the engine may ask their own apps for their plans with it.
  const [plans, setPlans] = useState<readonly { source: string; window: string; usedPercent: number; resetsAt?: number; note?: string }[]>([]);
  const byAccount = section === "keys" && signIns?.some((r) => r.method === "core" && r.state === "signed-in") === true;
  useEffect(() => {
    if (!byAccount || call === undefined) return;
    let live = true;
    void call("usage.plans", {}).then((r) => { if (live) setPlans((r as { readings: typeof plans }).readings); }, () => undefined);
    return () => { live = false; };
  }, [byAccount, call]);
  const keys: KeyRow[] | undefined = signIns?.map((r) => {
    const connected = r.state === "signed-in";
    return {
      id: `${r.pluginId}#${r.index}`, name: r.name, method: r.method, connected,
      status: r.account ?? (r.method === "api-key" ? S.keysSaved : S.keysSignedIn),
      ...(r.saved !== undefined && !connected ? { saved: `${r.pluginId}#${r.saved}` } : {}),
      ...(r.method === "core" && !connected ? { byAccount: { signedIn: r.account !== undefined, waiting: r.state === "refreshing", ...(r.reason !== undefined ? { why: r.reason } : {}) } } : {}),
      lines: r.method === "core" ? <TodayLine text={connected ? todayLine(plans.find((p) => r.pluginId.endsWith(`/model-${p.source}`) && p.window === "other@1440"), Date.now()) : undefined} /> : <KeyLines row={r} onChanged={load} />,
    };
  });
  const byId = (id: string) => signIns?.find((r) => `${r.pluginId}#${r.index}` === id);
  /** A row's own sign-in, or the one that takes a saved key over for it. */
  const signInOf = (id: string) => byId(id) ?? signIns?.flatMap((r) => (r.saved !== undefined && `${r.pluginId}#${r.saved}` === id ? [{ ...r, index: r.saved }] : []))[0];
  const sandboxCall = useMemo(() => (m: string): Promise<unknown> => (m === "sandbox.setup" ? bridge().setUpSandbox() : bridge().sandbox()).then(fail), []);
  // "Use moss in the terminal": MOSS's own call (main lets the switch through only right after the person's press).
  const terminalCall = useMemo(() => (m: string, p: unknown): Promise<unknown> => (m === "cli.path.set" ? bridge().setCliPath((p as { on: boolean }).on) : bridge().cliPath()).then(fail), []);
  const versionCall = useMemo(() => (): Promise<unknown> => Promise.resolve(bridge().version?.()), []);
  // The look: the person's pick, shown at once, kept by the engine (MOSS Code's Settings sets the same one), put back if not.
  const [theme, setTheme] = useState<Theme | undefined>(undefined);
  // The initial read can land after the person's first pick. Never undo that newer choice.
  useEffect(() => { void bridge().appearance?.().then((r) => { if (r !== undefined && "theme" in r) setTheme((picked) => picked ?? r.theme); }, () => undefined); }, []);
  // Changed from elsewhere while Settings is open: what the engine holds now.
  const seen = useRef(props.settingsRev);
  useEffect(() => {
    if (seen.current === props.settingsRev) return;
    seen.current = props.settingsRev;
    void bridge().appearance?.().then((r) => { if (r !== undefined && "theme" in r) setTheme(r.theme); }, () => undefined);
  }, [props.settingsRev]);
  const pickTheme = (next: Theme): void => {
    const was = theme;
    setTheme(next);
    void bridge().setAppearance(next).then((ok) => { if (!ok) { setTheme(was); setFailure(windowText("moss.bots.theLookWasnTSaved")); } });
  };
  // The app icon: main keeps the choice (automatic, or one face) and wears it; a failed save puts the pick back.
  const [appIcon, setAppIcon] = useState<string>("auto");
  useEffect(() => { void bridge().appIcon?.().then((v) => { if (typeof v === "string") setAppIcon(v); }, () => undefined); }, [props.settingsRev]);
  const pickAppIcon = (next: string): void => {
    const was = appIcon;
    setAppIcon(next);
    void bridge().setAppIcon(next).then((ok) => { if (!ok) { setAppIcon(was); setFailure(windowText("moss.bots.theAppIconWasnTSaved")); } });
  };
  // The notifier's switches: the tab is listed from the first paint (the list never moves under a press) and reads until the
  // engine answers for them; a flip shows at once, is kept in the notifier's own field, and goes back with the engine's why when it isn't.
  const [notices, setNotices] = useState<NotificationSwitches | undefined>(undefined);
  const pendingNotices = useRef(new Set<NotificationKey>());
  const changedSinceRead = useRef(new Set<NotificationKey>());
  useEffect(() => {
    let live = true;
    const changed = changedSinceRead.current = new Set(pendingNotices.current);
    void bridge().notifications?.().then(saved => {
      if (!live || "waiting" in saved) return;
      setNotices(current => {
        if (!current || !changed.size) return saved;
        const next = { ...saved };
        for (const key of changed) next[key] = current[key];
        return next;
      });
    }, () => undefined);
    return () => { live = false; };
  }, [props.settingsRev]);
  const flip = (key: NotificationKey, on: boolean): void => {
    if (notices === undefined || pendingNotices.current.has(key)) return;
    pendingNotices.current.add(key);
    changedSinceRead.current.add(key);
    const put = (value: boolean) => setNotices(current => current && { ...current, [key]: value });
    const failed = (why: string) => { put(notices[key]); setFailure(why); };
    put(on);
    void bridge().setNotification(key, on).then(
      r => { if (!r.ok) failed(r.why); },
      () => failed(windowText("moss.bots.theSettingWasnTSaved")),
    ).finally(() => pendingNotices.current.delete(key));
  };
  const computers = s === undefined || s.computers === "waiting" ? [] : s.computers;
  const own = ownEnvironment(door);
  const language = ownEntry(door, "ui.language");
  const [choosingLanguage, chooseLanguage] = useState(false);
  const active = languageOf(windowLanguage());
  const phoneAlerts = own?.entries.flatMap((e) => (e.id.startsWith("push.") && isOn(e.id, "moss", "notifications") && e.change === "yes" && typeof e.value === "boolean" ? [{ id: e.id, title: e.title, ...(e.help !== undefined ? { help: e.help } : {}), value: e.value }] : []));
  const mode = ownEntry(door, "computers.mode");
  const attach = mode?.choices !== undefined ? { title: mode.title, ...(mode.help !== undefined ? { help: mode.help } : {}), value: String(mode.value ?? ""), choices: mode.choices.map((c) => ({ value: String(c.value), title: c.title })), change: mode.change } : undefined;
  const watchable = props.onWatchScreen === undefined ? [] : computers.filter((c) => c.self !== true);
  const values: SettingsValues = {
    ...EMPTY_VALUES,
    language: { id: active.id, name: active.native },
    levels: computers.map((c) => ({ computer: c.name, ...(c.self === true ? { here: true } : {}), ...botLevelView(c.level, door?.environments.find(e => e.computer === c.name)?.entries.find(e => e.id === "computer.level")), ...(c.screenUnavailable ? { screenUnavailable: c.screenUnavailable } : {}) })),
    devices: s === undefined || s.devices === "waiting" ? [] : [...s.devices.map((d) => ({
      ...filesOf(space, d.name), id: d.id, name: d.name, kind: d.kind === "phone" ? "phone" as const : d.kind === "browser" ? "web" as const : "computer" as const, ...(d.apps ? { apps: d.apps } : {}), ...(d.here ? { here: true } : {}), ...(d.main ? { main: true } : {}),
      ...(d.online ? { online: true } : {}), ...(d.lastSeen !== undefined ? { lastSeen: d.lastSeen } : {}), ...(d.since !== undefined ? { since: d.since } : {}),
    })), ...(s.removedHere ?? []).map((d) => ({ id: d.id, name: d.name, kind: d.kind === "phone" ? "phone" as const : "computer" as const, removedHere: true })),
    ...(s.unconfirmed ?? []).map((d) => ({ id: d.id, name: d.name, kind: d.kind === "phone" ? "phone" as const : d.kind === "browser" ? "web" as const : "computer" as const, unconfirmed: true }))],
    plugins: listed.plugins,
    ...(props.botsRun ? { botsRun: props.botsRun.state === "paused" ? windowText("moss.bots.pausedThere", { name: props.botsRun.name ?? windowText("moss.bots.otherEnvironment") }) : windowText("moss.bots.runningThere", { name: props.botsRun.name ?? windowText("moss.bots.anotherEnvironment") }) } : {}),
    appearance: { ...EMPTY_VALUES.appearance, theme: theme ?? "system", appIcon: appIcon as SettingsValues["appearance"]["appIcon"] },
    ...(notices !== undefined ? { notifications: notices } : {}),
    phoneAlerts,
  };
  const [menu, setMenu] = useState<MenuPreferences>();
  const [menuRead, setMenuRead] = useState(() => bridge().menuPreferences === undefined);
  useEffect(() => {
    let live = true;
    void Promise.resolve(bridge().menuPreferences?.()).then(
      prefs => { if (live) setMenu(prefs); }, () => undefined,
    ).finally(() => { if (live) setMenuRead(true); });
    return () => { live = false; };
  }, [props.settingsRev]);
  const extraSections: ExtraSection[] = [
    ...(menu ? [{ id: "menu-bar", title: windowText("moss.bots.menuBar"), index: ["Shortcut"], render: () => <MenuSettings initial={menu} onChange={setMenu} /> }] : []),
    { id: "voice", title: windowText("moss.bots.voice"), render: () => <Voice listed={listed} signIns={signIns} onSigned={load} onSwitch={switchPlugin} /> },
    { id: "library", title: windowText("moss.bots.library"), help: windowText("moss.bots.filesYourBotsAndSessionsSentAnd"), icon: <LibraryIcon />, index: ["Files", "Space"], render: () => <LibrarySpacePage call={call} /> },
    { id: "archived", title: windowText("moss.bots.archivedBots"), help: windowText("moss.bots.bringingOneBackBringsItsConversationMemory"), icon: <ArchiveIcon />, index: ["Bring back"], render: () => (s === undefined ? <Pending /> : <Archived rev={(props.settingsRev ?? 0) + (props.botsRev ?? 0)} />) },
    ...(notices === undefined ? [{ id: "notifications", title: windowText("moss.bots.notifications"), render: () => <Pending /> }] : []),
  ];
  if (choosingLanguage && own && door && language?.choices) {
    return <LanguageChooser languages={language.choices.map(c => languageOf(String(c.value)))} current={active.id}
      onClose={() => chooseLanguage(false)}
      onPick={(value) => {
        chooseLanguage(false);
        setFailure(undefined);
        void door.set(own.computer, "ui.language", value).then(setFailure, () => setFailure(S.choiceFailed(S.language)));
      }} />;
  }
  return (
    <SettingsModal
      {...(language?.choices && language.change === "yes" ? { onOpenLanguage: () => chooseLanguage(true) } : {})}
      app="moss"
      {...(failure !== undefined ? { failure } : {})}
      sections={MOSS_SECTIONS}
      waitingForMenu={!menuRead}
      waiting={waiting || (listed.waiting && (section === "models" || section === "telemetry"))}
      hideRows={["main", "themePlugin", "textSize"]}
      {...(door !== undefined ? { door } : {})}
      saves={saves}
      {...(listed.tools !== undefined ? { tools: listed.tools } : {})}
      {...(call !== undefined ? {
        onSetTool: (server, tool, permission) => act("tool.setPermission", toolChange(server, tool, permission), listed.reload, windowText("moss.bots.dynamic.toolFailed")),
        onSetAvailability: (server, tool, availability) => act("tool.setAvailability", { server, ...(tool !== undefined ? { tool } : {}), availability }, listed.reload, windowText("moss.bots.dynamic.toolFailed")),
        onTakeBackRule: (server, tool, bot) => act("tool.takeBackRule", { server, tool, ...(bot === undefined ? {} : { bot }) }, listed.reload, windowText("moss.bots.dynamic.ruleFailed")),
        onMakeMain: (device) => act("main.set", { device }, load, windowText("moss.bots.dynamic.mainFailed")),
        onLeave: () => act("device.leave", {}, load, windowText("moss.bots.dynamic.unchanged")),
        onAddBack: (id) => act("device.addBack", { id }, load, windowText("moss.bots.dynamic.addDeviceFailed")),
        ...(listed.oneAtATime !== undefined ? { oneAtATime: listed.oneAtATime, onPickActive: (point, entry) => act("point.active.set", { point, entry }, listed.reload, windowText("moss.bots.dynamic.choiceFailed")) } : {}),
      } satisfies Partial<Parameters<typeof SettingsModal>[0]> : {})}
      onRemoveDevice={(id) => { setFailure(undefined); void bridge().removeDevice(id).then((ok) => { if (!ok) setFailure(windowText("moss.bots.theEngineDidnTTakeIt")); }); }}
      {...(relay !== undefined ? { relay } : {})}
      onSetRelay={(choice) => { setFailure(undefined); void bridge().setRelay(choice).then((r) => { if (r.ok) setRelay({ mode: r.relay.mode, ...(r.relay.url !== undefined ? { url: r.relay.url } : {}) }); else { setFailure(r.why); readRelay(); } }); }}
      {...(attach !== undefined ? { attach } : {})}
      onSetAttach={(v) => void bridge().setAttachMode?.(v).then((ok) => { void listed.reload(); if (!ok) setFailure(windowText("moss.bots.theSettingWasnTSaved")); }, () => setFailure(windowText("moss.bots.theSettingWasnTSaved")))}
      onPairBegin={() => { setFailure(undefined); void bridge().pairBegin().then((r) => { if (!r.ok) setFailure(r.why); }, () => setFailure(windowText("moss.bots.noCodeCouldBeShownTryAgain"))); }}
      pairSlot={<PairDevice pairing={props.pairing} />}
      devicesSlot={<><ScreenCard />{watchable.map((c) => (
        <Row key={c.name} label={windowText("moss.bots.named.deviceScreen", { name: c.name })}>
          <button type="button" className="cl-settings__button" data-watch-screen disabled={!!c.screenUnavailable} onClick={() => props.onWatchScreen?.(c.name)}>{c.screenUnavailable ?? windowText("moss.bots.watch")}</button>
        </Row>
      ))}</>}
      section={section}
      onSection={(x) => { setSection(x); setItem(undefined); setFailure(undefined); }}
      {...(item !== undefined ? { item } : {})}
      onClose={props.onClose}
      values={values}
      onChange={(path, v) => {
        if (path === "appearance.theme" && (v === "light" || v === "dark" || v === "system")) { setFailure(undefined); pickTheme(v); }
        if (path === "appearance.appIcon" && typeof v === "string") { setFailure(undefined); pickAppIcon(v); }
        if (path.startsWith("push.") && typeof v === "boolean" && phoneAlerts?.some(e => e.id === path)) {
          setFailure(undefined);
          void bridge().setNotification(path as `push.${string}`, v).then(r => {
            if (!r.ok) setFailure(r.why);
            void listed.reload();
          }, () => setFailure(windowText("moss.bots.theSettingWasnTSaved")));
        }
        const plugin = /^plugins\.(.+)\.enabled$/.exec(path)?.[1];
        if (plugin !== undefined && typeof v === "boolean") switchPlugin(path, plugin, v);
        const key = path.startsWith("notifications.") ? path.slice("notifications.".length) : "";
        if ((NOTIFICATION_KEYS as readonly string[]).includes(key) && typeof v === "boolean") { setFailure(undefined); flip(key as NotificationKey, v); }
      }}
      {...(account !== undefined ? { account } : {})}
      {...(props.onSetupGuide !== undefined ? { onOpenSetup: props.onSetupGuide } : {})}
      onOpenLink={(url) => void bridge().openLink(url)}
      {...(s !== undefined && s.account !== "waiting" && s.account.signedIn ? { onDeleteAccount: () => void bridge().deleteAccount().then((ok) => { if (!ok) setFailure(windowText("moss.bots.theEngineDidnTTakeTheAsk")); }) } : {})}
      onEraseEverything={() => void bridge().eraseEverything().then((ok) => { if (!ok) setFailure(windowText("moss.bots.eraseFailed")); })}
      onRequestLevel={(computer, level) => { setFailure(undefined); void bridge().setLevel(computer, level).then((r) => { if (!r.ok) setFailure(r.why ?? windowText("moss.bots.theEngineDidnTTakeTheChange")); load(); }); }}
      {...(props.onWatchScreen !== undefined ? { onWatchScreen: props.onWatchScreen } : {})}
      sandboxCall={sandboxCall}
      terminalCall={terminalCall}
      versionCall={versionCall}
      changes={props.settingsRev ?? 0}
      keys={keys}
      onKeySave={async (id, key) => {
        const r = byId(id);
        if (r === undefined) return undefined;
        const res = await bridge().signIn(r.pluginId, r.index, key);
        load();
        return "ok" in res ? res.why : res.state === "signed-in" ? windowText("moss.bots.dynamic.keySaved") : windowText("moss.bots.dynamic.keyRefused");
      }}
      onKeySignIn={async (id) => {
        const r = signInOf(id);
        if (r === undefined) return undefined;
        const res = await bridge().signIn(r.pluginId, r.index);
        load();
        return "ok" in res ? res.why : res.state === "signed-in" ? windowText("moss.bots.dynamic.signedIn") : windowText("moss.bots.dynamic.finishLogin");
      }}
      onKeyRemove={async (id) => {
        const r = byId(id);
        if (r === undefined) return undefined;
        return (await bridge().signOut(r.pluginId, r.index)) ? (r.method === "api-key" ? windowText("moss.bots.named.keyRemoval") : windowText("moss.bots.named.signOut")) : windowText("moss.bots.dynamic.rejected");
      }}
      extraSections={extraSections}
    />
  );
}

/** How long the engine keeps a sign-in nobody finishes (10 minutes); the "Finish signing in" line goes with it. */
export const ACCOUNT_SIGN_IN_WAIT_MS = 10 * 60_000;

/** The waifucave account's controls for the shared Account row: a press asks the engine to start the sign-in (main opens its page in
 *  the person's browser); the row turns to signed in when the engine's `account_changed` makes Settings read the account again. */
export function useAccount(a: SettingsView["account"] | undefined, onChanged: () => void, waitMs = ACCOUNT_SIGN_IN_WAIT_MS): AccountControls | undefined {
  const signedIn = a !== undefined && a !== "waiting" && a.signedIn;
  const [busy, setBusy] = useState(false);
  const [waiting, setWaiting] = useState(0);
  const [note, setNote] = useState<string | undefined>(undefined);
  useEffect(() => {
    if (waiting === 0) return;
    const t = setTimeout(() => setWaiting(0), waitMs);
    return () => clearTimeout(t);
  }, [waiting, waitMs]);
  useEffect(() => { if (signedIn) { setWaiting(0); setNote(undefined); } }, [signedIn]);
  if (a === undefined || a === "waiting") return undefined;
  const run = async (f: () => Promise<{ ok: true } | { ok: false; why: string }>, then: () => void, fallback: string): Promise<void> => {
    setNote(undefined);
    setBusy(true);
    try {
      const r = await f();
      if (r.ok) then();
      else setNote(r.why);
    } catch {
      setNote(fallback);
    } finally {
      setBusy(false);
    }
  };
  return {
    signedIn, waiting: waiting > 0, busy, ...(note !== undefined ? { note } : {}),
    ...(a.signedIn && (a.name ?? a.email) !== undefined ? { who: (a.name ?? a.email)! } : {}),
    onSignIn: (provider, key) => {
      setWaiting(0);
      const at = key?.lastIndexOf("#") ?? -1;
      // A provider's row turns it on and signs in to the account it is reached with, by one press.
      const start = key === undefined ? () => bridge().accountSignIn(provider)
        : async () => { const r = await bridge().signIn(key.slice(0, at), Number(key.slice(at + 1)), undefined, { account: provider }); onChanged(); return "ok" in r ? r : { ok: true as const }; };
      void run(start, () => setWaiting((n) => n + 1), windowText("moss.bots.dynamic.loginFailed"));
    },
    onSignOut: () => void run(() => bridge().accountSignOut(), onChanged, windowText("moss.bots.dynamic.rejected")),
  };
}

type SignIn = Exclude<SettingsView["signIns"], "waiting">[number];

const TodayLine = (props: { text: string | undefined }) => (props.text === undefined ? null : <span className="cl-settings__detail" data-key-today>{props.text}</span>);

/** A key's own lines under its row: which computer added it, and which renews it (with "Renew here instead" and "sign in here"). */
function KeyLines(props: { row: SignIn; onChanged: () => void }) {
  const r = props.row;
  const [note, setNote] = useState<string | undefined>(undefined);
  const added = addedLine(r.from, Date.now());
  const renews = renewsLine(r.renewsOn);
  if (added === undefined && renews === undefined && note === undefined) return null;
  const renewHere = async (id: string): Promise<void> => {
    const b = bridge();
    if (b.renewHere === undefined) { setNote(windowText("moss.bots.renewingHereIsnTAvailableInThis")); return; }
    const res = await b.renewHere(id);
    setNote("ok" in res ? res.why : renewedNote(res.state));
    props.onChanged();
  };
  const browser = async (): Promise<void> => {
    const res = await bridge().signIn(r.pluginId, r.index);
    setNote("ok" in res ? res.why : res.state === "signed-in" ? windowText("moss.bots.signedIn") : windowText("moss.bots.finishSigningInInYourBrowser"));
    props.onChanged();
  };
  return (
    <>
      {added !== undefined ? <span className="cl-settings__detail" data-key-from>{added}</span> : null}
      {renews !== undefined ? (
        <span className="cl-settings__detail" data-key-renews>
          {renews.text}
          {renews.renewHere !== undefined ? <button type="button" className="cl-settings__button" data-key-renew-here onClick={() => void renewHere(renews.renewHere!)}>{windowText("moss.bots.renewHereInstead")}</button> : null}
          {renews.between}
          {renews.signInHere === true ? <button type="button" className="cl-settings__button" data-key-sign-in-here onClick={() => void browser()}>{renews.renewHere !== undefined ? windowText("moss.bots.signInHere") : windowText("moss.bots.signInHereOther")}</button> : null}
          {renews.end}
        </span>
      ) : null}
      {note !== undefined ? <span className="cl-settings__detail" role="status">{note}</span> : null}
    </>
  );
}

/** The active voice owns this page. Its public settings come from the same
 * environment list as the rest of Settings. The listener has a key picker. */
function Voice({ listed, signIns, onSigned, onSwitch }: { listed: Listed; signIns: SignIns; onSigned: () => void; onSwitch: (path: string, id: string, on: boolean) => void }) {
  const plugin = voiceSettings(listed.plugins, listed.oneAtATime ?? []) ?? listed.plugins.find(p => p.id === listed.voiceOwner);
  if (!listed.door || !plugin) return <Pending />;
  const path = `plugins.${plugin.id}.enabled`, prefix = `plugin:${plugin.id}.`;
  const entries = ownEnvironment(listed.door)?.entries.filter(e => e.id.startsWith(prefix) && !e.id.includes("@")) ?? [];
  // The speaker and live conversation selectors belong to coding sessions.
  const keys = entries.filter(e => e.id !== prefix + "speaker" && e.id !== prefix + "conversation").map(e => e.id);
  return (
    <>
      <Row label={plugin.name} help={windowText("moss.bots.eachBotSOwnVoiceIsIn")}><Toggle label={windowText("moss.bots.voice")} on={plugin.enabled} path={path} onChange={on => onSwitch(path, plugin.id, on)} /></Row>
      {keys.map(id => id === prefix + "listener" && ownEntry(listed.door, id)?.choicesFrom
        ? <Heard key={id} id={id} door={listed.door!} signIns={signIns} onSigned={onSigned} />
        : <OwnRow key={id} door={listed.door} id={id} />)}
    </>
  );
}

type SignIns = Exclude<SettingsView["signIns"], "waiting"> | undefined;

/** Who writes down what the person says: MOSS Voice's own list (MOSS Code's Voice page draws the same), over the setting's choices in the settings list. One that waits
 *  for his key alone takes it under its line, as the keys' own page does, and is his pick once it is there. */
function Heard({ id, door, signIns, onSigned }: { id: string; door: NonNullable<Listed["door"]>; signIns: SignIns; onSigned: () => void }) {
  const entry = ownEntry(door, id);
  const computer = ownEnvironment(door)?.computer;
  const list = entry?.choicesFrom;
  const [all, setAll] = useState<Listener[] | undefined>(undefined);
  const [giving, setGiving] = useState<string | undefined>(undefined);
  const [said, setSaid] = useState<string | undefined>(undefined);
  const chosen = entry?.value;
  const read = useCallback(async (): Promise<Listener[]> => {
    if (list === undefined || computer === undefined) return [];
    return (await door.choices(computer, list)).map((c) => ({
      id: c.value, name: c.title, ready: c.off === undefined, ...(c.off !== undefined ? { why: c.off } : {}), ...(c.needsKey !== undefined ? { needs: "key" as const } : {}), ...(c.value === chosen ? { chosen: true as const } : {}),
      ...(c.help !== undefined ? { about: c.help } : {}), ...(c.detail !== undefined ? { price: c.detail } : {}), ...(c.now === true ? { used: true as const } : {}),
    }));
  }, [door, computer, list, chosen]);
  // Read again with the list: a key added a moment ago counts at once.
  useEffect(() => {
    if (list === undefined || computer === undefined) return;
    let live = true;
    void read().then((ls) => { if (live) setAll(ls); }, () => undefined);
    return () => { live = false; };
  }, [read, list, computer]);
  if (entry === undefined || computer === undefined || all === undefined) return null;
  const pick = (id: string) => { setSaid(undefined); setGiving(undefined); void door.set(computer, entry.id, id).catch(() => setSaid(windowText("moss.bots.dynamic.choiceFailed"))); };
  const save = async (l: Listener, key: string) => {
    setGiving(undefined);
    const row = signIns?.find((r) => r.pluginId === l.id.slice(0, l.id.indexOf("#")) && r.method === "api-key");
    // The one press saves the key and makes its listener the pick.
    const res = row === undefined ? undefined : await bridge().signIn(row.pluginId, row.index, key, { pick: { computer, id: entry.id, value: l.id } }).catch(() => undefined);
    onSigned();
    if (res === undefined || "ok" in res || res.state !== "signed-in") { setSaid(res !== undefined && "ok" in res && res.why !== undefined ? res.why : windowText("moss.bots.dynamic.keyFailed")); return; }
    const now = await read().catch(() => [] as Listener[]);
    const got = now.find((x) => x.id === l.id);
    if (now.length > 0) setAll(now);
    if (res.picked !== true) setSaid(got !== undefined && !got.ready ? whyNot(got) : windowText("moss.bots.dynamic.choiceFailed"));
  };
  const entering = all.find((l) => l.id === giving && !l.ready);
  return (
    <>
      <WhoListens
        listeners={all} onPick={pick} onKey={(l) => { setSaid(undefined); setGiving(giving === l.id ? undefined : l.id); }}
        {...(entering !== undefined ? { entering: { id: entering.id, field: <KeyField key={entering.id} name={entering.name} onSave={(key) => void save(entering, key)} onCancel={() => setGiving(undefined)} /> } } : {})}
      />
      {said !== undefined ? <span className="cl-settings__save-failed" role="alert">{said}</span> : null}
    </>
  );
}

interface Listed {
  waiting: boolean;
  call: SettingsCall | undefined;
  door: ReturnType<typeof settingsDoor> | undefined;
  plugins: SettingsValues["plugins"];
  tools: ToolsView | undefined;
  oneAtATime: OneAtATimeView[] | undefined;
  voiceOwner: string | undefined;
  /** Reads everything again; settles once the settings list is in. */
  reload: () => Promise<void>;
}

/** What the pages draw from the engine through main's one gate (main/settings-calls.ts): the settings list, the plugins, and the
 *  tools while their page, or a plugin's, is open. Read again whenever a setting changed, here or anywhere else. */
function useListed(settingsRev: number, devicesRev: number, section: string, bots: readonly BotRow[]): Listed {
  const call = useMemo<SettingsCall | undefined>(() => {
    const b = bridge();
    return b.settingsCall === undefined ? undefined : async (method, params) => {
      const r = await b.settingsCall!(method, params);
      if (!r.ok) throw new Error(r.why ?? "");
      return r.value;
    };
  }, []);
  const [environments, setEnvironments] = useState<ListedEnvironment[]>();
  const [plugins, setPlugins] = useState<SettingsValues["plugins"]>([]);
  const [raw, setRaw] = useState<ToolsAnswer | undefined>(undefined);
  const [voiceOwner, setVoiceOwner] = useState<string>();
  const [points, setPoints] = useState<OneAtATimeView[] | undefined>(undefined);
  const at = useRef(section);
  at.current = section;
  // The newest read of each kind wins; a slower older one is let go.
  const turn = useRef(0);
  const readTools = useCallback(async (): Promise<void> => {
    if (at.current === "tools" || at.current === "plugins") setRaw((await call?.("tool.permissions", {})) as typeof raw);
  }, [call]);
  const reload = useCallback(async (): Promise<void> => {
    if (call === undefined) return;
    const mine = ++turn.current;
    void call("plugin.list", {}).then(async r => {
      if (mine !== turn.current) return;
      const rows = (r as { plugins: Parameters<typeof pluginRow>[0][] }).plugins;
      setPlugins(rows.map(pluginRow));
      // A switched-off declarer no longer has an active point. Keep its switch reachable.
      const off = rows.filter(p => !p.enabled && p.labels?.includes("Voice"));
      const owners = await Promise.all(off.map(async p => {
        const detail = await call("plugin.get", { id: p.id }).catch(() => undefined) as { plugin?: { manifest?: { host?: { declares?: Record<string, unknown> } } } } | undefined;
        return detail?.plugin?.manifest?.host?.declares?.["moss.voice.modes"] ? p.id : undefined;
      }));
      if (mine === turn.current) setVoiceOwner(owners.find(Boolean));
    }, () => undefined);
    void call("point.active.list", {}).then((r) => { if (mine === turn.current) setPoints((r as { points: (Omit<OneAtATimeView, "title"> & { title: string | { en: string } })[] }).points.map((p) => ({ ...p, title: fieldText(p.title) ?? p.point }))); }, () => undefined);
    void readTools().catch(() => undefined);
    await call("settings.list", { look: true, whole: true }).then((r) => { if (mine === turn.current) setEnvironments(((r as { computers?: ListedEnvironment[] }).computers ?? [])); },
      () => { if (mine === turn.current) setEnvironments(previous => previous ?? []); });
  }, [call, readTools]);
  useEffect(() => { void reload(); }, [reload, settingsRev, devicesRev]);
  useEffect(() => { void readTools().catch(() => undefined); }, [readTools, section]);
  const door = useMemo(() => (call === undefined ? undefined : settingsDoor(call, {
    environments: (environments ?? []).map(listedEnvironment), changed: reload, secrets: true, openLink: (url) => void bridge().openLink(url),
    // MOSS opens a sign-in's page itself, right after the press.
    signIn: async (id, index) => { const r = await bridge().signIn(id, index); if ("ok" in r) throw new Error(r.why); return r.state === "signed-in" ? undefined : S.setUpFinish; },
    signOut: async (id, index) => { if (!(await bridge().signOut(id, index))) throw new Error(""); return S.cardNote; },
  })), [call, environments, reload, windowLanguage()]);
  const nameOf = (id: string): string => bots.find((b) => b.id === id)?.name ?? id;
  const tools = raw && toolsView(raw, nameOf);
  return { call, door, plugins, tools, voiceOwner, oneAtATime: points, reload, waiting: call !== undefined && environments === undefined };
}

/** A provider reached with the person's MOSS account: they turn it on, or sign in to the account first and it goes on by itself. */
function AccountUseRow(props: { row: SignIn; underName?: true; onChanged: () => void }) {
  const r = props.row;
  const on = r.state === "signed-in";
  const [note, setNote] = useState<string | undefined>(undefined);
  const [started, setStarted] = useState(false);
  const waiting = r.state === "refreshing" || started;
  useEffect(() => { if (r.state !== "refreshing" && r.state !== "signed-out") setStarted(false); }, [r.state]);
  // It goes on (or is refused) once the browser came back: read again meanwhile.
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(props.onChanged, 2_000);
    return () => clearInterval(t);
  }, [waiting]);
  const turnOn = async (account?: "discord" | "google"): Promise<void> => {
    setNote(undefined);
    const res = await (account === undefined ? bridge().signIn(r.pluginId, r.index) : bridge().signIn(r.pluginId, r.index, undefined, { account }));
    if ("ok" in res) setNote(res.why);
    else if (account !== undefined) setStarted(true);
    props.onChanged();
  };
  const turnOff = async (): Promise<void> => { setNote((await bridge().signOut(r.pluginId, r.index)) ? windowText("moss.bots.lookForTheCardToConfirmTurning") : windowText("moss.bots.theEngineDidnTTakeIt")); };
  return (
    <li className="ma2-key" data-sign-in={`${r.pluginId}#${r.index}`} data-method="core">
      {/* Under the provider's own name (the setup guide) the name isn't said again, and off needs no word: the button says it. */}
      {on || props.underName !== true ? <span className="ma2-key__who">
        {props.underName === true ? null : <span>{r.name}</span>}
        <span className={`chip${on ? " chip--on" : " chip--paused"}`}>{on ? (r.account ?? windowText("moss.bots.on")) : windowText("moss.bots.off")}</span>
      </span> : null}
      <span className="ma2-key__do">
        {on ? <button type="button" className="text-button" onClick={() => void turnOff()} data-account-use="off">{windowText("moss.bots.turnOff")}</button>
          : r.account !== undefined ? <button type="button" className="text-button text-button--solid" onClick={() => void turnOn()} data-account-use="on">{windowText("moss.bots.use")} {r.name}</button>
            : <>
              <button type="button" className="text-button text-button--solid" onClick={() => void turnOn("discord")} data-account-use="discord">{windowText("moss.bots.signInWithDiscord")}</button>
              <button type="button" className="text-button text-button--solid" onClick={() => void turnOn("google")} data-account-use="google">{windowText("moss.bots.signInWithGoogle")}</button>
            </>}
      </span>
      {waiting && note === undefined && !on ? <p className="add__note ma2-key__note" role="status">{windowText("moss.bots.finishSigningInInYourBrowser")}</p> : null}
      {note ?? r.reason ? <p className="add__note ma2-key__note" role="status">{note ?? r.reason}</p> : null}
    </li>
  );
}

/** One of a plugin's sign-ins, by its kind; `underName` where the provider's name stands right above it. */
export function SignInRow(props: { row: SignIn; underName?: true; onChanged: () => void }) {
  return props.row.method === "core" ? <AccountUseRow {...props} /> : <KeyOrSignInRow {...props} />;
}

/** A key or a sign-in in the browser. A key goes from MOSS's own field to the engine once: the field is emptied the moment it is
 *  sent, and nothing the person typed is ever drawn back (no echo, no "last four"). */
/** How long a press on Sign in speaks for the row: by then the row was read again, and what it says holds. */
const STARTED_MS = 3_000;

function KeyOrSignInRow(props: { row: SignIn; onChanged: () => void }) {
  const r = props.row;
  const signedIn = r.state === "signed-in";
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [note, setNote] = useState<string | undefined>(undefined);
  /** The browser's page was opened by a press here, and the row hasn't been read again since. */
  const [started, setStarted] = useState(false);
  const seen = useRef(false);
  useEffect(() => {
    if (r.state === "refreshing") seen.current = true;
    else if (seen.current || r.state !== "signed-out") { seen.current = false; setStarted(false); }
  }, [r.state]);
  // One that ended again before the row was read shows no change of its state.
  useEffect(() => {
    if (!started) return;
    const t = setTimeout(() => setStarted(false), STARTED_MS);
    return () => clearTimeout(t);
  }, [started]);
  const sendKey = async (): Promise<void> => {
    const key = draft.trim();
    setDraft("");
    if (key === "") return;
    const res = await bridge().signIn(r.pluginId, r.index, key);
    if ("ok" in res) { setNote(res.why); return; }
    setNote(res.state === "signed-in" ? windowText("moss.bots.keySaved") : windowText("moss.bots.theKeyWasnTTaken"));
    setEditing(false);
    props.onChanged();
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === "Enter") { e.preventDefault(); void sendKey(); }
    if (e.key === "Escape") { setDraft(""); setEditing(false); }
  };
  const useSaved = async (index: number): Promise<void> => {
    const res = await bridge().signIn(r.pluginId, index);
    setNote("ok" in res ? res.why : res.state === "signed-in" ? windowText("moss.bots.keySaved") : windowText("moss.bots.theKeyWasnTTaken"));
    props.onChanged();
  };
  const browser = async (): Promise<void> => {
    setNote(undefined);
    const res = await bridge().signIn(r.pluginId, r.index);
    if ("ok" in res) setNote(res.why);
    else if (res.state === "signed-in") setNote(windowText("moss.bots.signedIn"));
    else setStarted(true);
    props.onChanged();
  };
  // "Renew here instead": this computer renews the sign-in from now on (the renewing one is off); the row reads again.
  const renewHere = async (id: string): Promise<void> => {
    const b = bridge();
    if (b.renewHere === undefined) { setNote(windowText("moss.bots.renewingHereIsnTAvailableInThis")); return; }
    const res = await b.renewHere(id);
    setNote("ok" in res ? res.why : renewedNote(res.state));
    props.onChanged();
  };
  const signOut = async (): Promise<void> => {
    setNote((await bridge().signOut(r.pluginId, r.index)) ? (r.method === "api-key" ? windowText("moss.bots.named.keyRemoval") : windowText("moss.bots.named.signOut")) : windowText("moss.bots.theEngineDidnTTakeIt"));
  };
  const askKey = r.method === "api-key" && (!signedIn || editing);
  // A browser sign-in says where it stands for as long as it stands there: open in the browser, or ended without one.
  const says = note ?? (r.method === "api-key" ? undefined : r.state === "refreshing" || started ? windowText("moss.bots.finishSigningInInYourBrowser")
    : r.state === "failed" ? windowText("moss.bots.signInNotFinished") : undefined);
  const added = addedLine(r.from, Date.now());
  const renews = renewsLine(r.renewsOn);
  return (
    <li className="ma2-key" data-sign-in={`${r.pluginId}#${r.index}`} data-method={r.method}>
      <span className="ma2-key__who">
        <span>{r.name}</span>
        <span className={`chip${signedIn ? " chip--on" : " chip--paused"}`}>{signedIn ? (r.account ?? (r.method === "api-key" ? S.keysSaved : S.keysSignedIn)) : r.method === "api-key" ? windowText("moss.bots.noKey") : windowText("moss.bots.signedOut")}</span>
      </span>
      <span className="ma2-key__do">
        {askKey && !signedIn && r.saved !== undefined ? <button type="button" className="text-button" data-key-use="saved" onClick={() => void useSaved(r.saved!)}>{windowText("moss.bots.useSavedKey")}</button> : null}
        {askKey ? (
          <>
            <input
              type="password" className="ma2-field" placeholder={windowText("moss.bots.pasteAKey")} value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={onKey}
              autoComplete="off" spellCheck={false} autoCapitalize="off" aria-label={windowText("moss.bots.named.serviceKey", { name: r.name })} data-key-field
            />
            <button type="button" className="text-button text-button--solid" disabled={draft.trim() === ""} onClick={() => void sendKey()}>{windowText("moss.bots.save")}</button>
            {editing ? <button type="button" className="text-button" onClick={() => { setDraft(""); setEditing(false); }}>{windowText("moss.bots.cancel")}</button> : null}
          </>
        ) : null}
        {r.method === "api-key" && signedIn && !editing ? <button type="button" className="text-button" onClick={() => setEditing(true)}>{windowText("moss.bots.replaceKey")}</button> : null}
        {(r.method === "oauth-pkce" || r.method === "custom") && !signedIn ? <button type="button" className="text-button text-button--solid" onClick={() => void browser()}>{windowText("moss.bots.signIn")}</button> : null}
        {signedIn && r.method !== "core" && !editing ? <button type="button" className="text-button" onClick={() => void signOut()}>{r.method === "api-key" ? windowText("moss.bots.removeKey") : windowText("moss.bots.signOut")}</button> : null}
      </span>
      {added !== undefined ? <p className="add__note ma2-key__note" data-key-from>{added}</p> : null}
      {renews !== undefined ? (
        <p className="add__note ma2-key__note" data-key-renews>
          {renews.text}
          {renews.renewHere !== undefined ? <button type="button" className="text-button" data-key-renew-here onClick={() => void renewHere(renews.renewHere!)}>{windowText("moss.bots.renewHereInstead")}</button> : null}
          {renews.between}
          {renews.signInHere === true ? <button type="button" className="text-button" data-key-sign-in-here onClick={() => void browser()}>{renews.renewHere !== undefined ? windowText("moss.bots.signInHere") : windowText("moss.bots.signInHereOther")}</button> : null}
          {renews.end}
        </p>
      ) : null}
      {says !== undefined ? <p className="add__note ma2-key__note" role="status">{says}</p> : null}
    </li>
  );
}

/** What the kept files take, and what is still being copied to the environment that keeps them (`library.space`), as the phones say it. */
function LibrarySpacePage({ call }: { call: SettingsCall | undefined }) {
  const [space, setSpace] = useState<LibrarySpace & { bytes: number } | undefined>(undefined);
  useEffect(() => (call === undefined ? undefined : watchCopying(call, (s) => setSpace(s as LibrarySpace & { bytes: number }))), [call]);
  if (space === undefined) return <Pending />;
  const waiting = space.waiting.reduce((n, w) => n + w.files, 0);
  return <>
    <Row label={windowText("moss.bots.named.librarySpace", { size: sizeOf(space.bytes), on: space.on })}>{null}</Row>
    {space.away === true ? <p className="cl-settings__note">{space.on}{lineGap()}{windowText("moss.bots.canTBeReachedNowOnlyWhat")}</p> : null}
    {waiting > 0 ? <p className="cl-settings__note">{waiting === 1 ? windowText("moss.bots.1FileIs") : windowText("moss.bots.named.pendingFiles", { waiting })}{lineGap()}{windowText("moss.bots.stillBeingCopiedThere")}</p> : null}
  </>;
}

/** The archived bots, each with Bring back (`bot.restore`: its conversation, memory and routines whole). */
function Archived({ rev }: { rev: number }) {
  const [bots, setBots] = useState<{ id: string; name: string }[] | "waiting" | undefined>(undefined);
  const [note, setNote] = useState<string | undefined>(undefined);
  const load = (): Promise<void> => bridge().archivedBots().then((b) => setBots((was) => (!("waiting" in b) ? b : Array.isArray(was) ? was : "waiting")));
  useEffect(() => { void load(); }, [rev]);
  /** The ones asked to go for good: the yes stands on its card, and nothing tells of an archived bot that went, so the list is read until they did. */
  const [going, setGoing] = useState<ReadonlySet<string>>(new Set());
  const leaving = Array.isArray(bots) && bots.some((b) => going.has(b.id));
  useEffect(() => {
    if (!leaving) return;
    // (As long as a card of the person's may stand unanswered, and no longer.)
    const t = setInterval(() => void load(), 1_500), over = setTimeout(() => clearInterval(t), 5 * 60_000);
    return () => { clearInterval(t); clearTimeout(over); };
  }, [leaving]);
  /** The ones on their way back, until the list says so: a second press is the same press, not a bot that can't come back. */
  const coming = useRef(new Set<string>());
  const restore = (b: { id: string; name: string }): void => {
    if (coming.current.has(b.id)) return;
    coming.current.add(b.id);
    void bridge().restoreBot(b.id).then((ok) => { setNote(ok ? windowText("moss.bots.named.backAgain", { name: b.name }) : windowText("moss.bots.theEngineDidnTBringTheBot")); return load(); }).finally(() => coming.current.delete(b.id));
  };
  if (bots === undefined) return <Pending />;
  return (
    <>
      {bots === "waiting" ? <Waiting what="archive" /> : bots.length === 0 ? <p className="cl-settings__note">{windowText("moss.bots.none")}</p> : bots.map((b) => (
        <div key={b.id} data-archived-bot={b.id}><Row label={b.name}>
          <button type="button" className="cl-settings__button" onClick={() => restore(b)}>{windowText("moss.bots.bringBack")}</button>
          <button type="button" className="cl-settings__button cl-settings__button--danger" data-delete-archived={b.id} onClick={() => void bridge().deleteBot(b.id).then((ok) => { if (ok) setGoing((now) => new Set(now).add(b.id)); else setNote(windowText("moss.bots.theEngineDidnTTakeTheAskOther")); })}>{windowText("moss.bots.delete")}</button>
        </Row></div>
      ))}
      {note !== undefined ? <p className="cl-settings__note" role="status">{note}</p> : null}
    </>
  );
}
