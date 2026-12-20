// MOSS's Settings IS MOSS Code's (the owner, 2026-12-16: "make settings look like moss code settings"): the settings plugin's own
// dialog (plugins/moss/plugins/settings, SettingsModal), drawn over MOSS's window in the same form, with the same list of sections,
// "Find a setting", rows and words. This file is the wiring: MOSS's bridge feeds the dialog's values and its doors. Only what MOSS
// alone has differs: its Devices tab keeps MOSS's own content (pairing, relay, screen) for now, and Archived bots is MOSS's tab.
// No bot is in Settings: a bot's own settings are its panel (../bots/BotPanel.tsx).
//
// Every change calls the bridge straight from the person's click, change or Enter (main takes it only after a press).
import { addedLine, renewedNote, renewsLine } from "../../shared/key-origin-text";
import { useEffect, useMemo, useState, type KeyboardEvent, type ReactNode } from "react";
import { MenuSettings } from "../MenuPanel";
import type { MenuPreferences } from "../../shared/view";
import { bridge } from "../bridge";
import { ScreenCard } from "./ScreenCard";
import { AttachRow, SettingsModal } from "../../../../../plugins/moss/plugins/settings/client/SettingsModal";
import type { ExtraSection, KeyRow, SettingsValues } from "../../../../../plugins/moss/plugins/settings/client/types";
import type { AccountControls } from "../../../../../plugins/moss/plugins/settings/client/account";
import { NOTIFICATION_KEYS } from "../../shared/view";
import type { BotRow, NotificationKey, NotificationSwitches, PairingRow, RelayRow, SettingsView, Theme } from "../../shared/view";
import type { Level } from "@waifucave/moss-protocol";
import { PAIR_APPS, pairingQrText, type PairApp } from "./pair-link";
import { qrEncode, qrPath } from "@waifucave/moss-plugin-sdk/qr";
import { Card, Pending, Waiting } from "./card";
import { HelpMark } from "@waifucave/moss-plugin-sdk/ui/help-mark";
import { BotPanel } from "../bots/BotPanel";

export const LEVELS: readonly { value: Level; label: string }[] = [
  { value: "read-only", label: "Read only" },
  { value: "ask", label: "Ask before every action" },
  { value: "ask-risky", label: "Ask before risky actions" },
  { value: "accept-edits", label: "Ask before risky actions, edits allowed" },
  { value: "automatic", label: "Fully automatic" },
];

/** The sections MOSS shows, in MOSS Code's order: MOSS has no theme, notification, plugin or tool settings of its own here. */
export const MOSS_SECTIONS = ["account", "keys", "devices", "appearance", "notifications", "levels"] as const;

/** Where an old link into MOSS's Settings lands now (its section and the row to mark): the old one-page ids (`data-settings`), MOSS
 *  Code's section ids, and a bot's old page, which is its panel. */
export function settingsPlace(where: string | undefined): { section: string; item?: string } | { bot: string } {
  if (where === undefined || where === "") return { section: "account" };
  if (where.startsWith("bot:")) return { bot: where.slice(4) };
  // The item may hold slashes itself (a plugin's id, `keys/moss/model-anthropic#0`): only the first one ends the section.
  const cut = where.indexOf("/");
  const id = cut < 0 ? where : where.slice(0, cut);
  const item = cut < 0 ? undefined : where.slice(cut + 1);
  const section = ({ "menu-bar": "menu-bar", general: "account", account: "account", setup: "account", erase: "account", sandbox: "account", "open-source": "account", keys: "keys", "sign-ins": "keys", providers: "keys", level: "levels", levels: "levels", appearance: "appearance", theme: "appearance", notifications: "notifications", devices: "devices", relay: "devices", screen: "devices", pairing: "devices", archived: "archived" } as Record<string, string>)[id] ?? "account";
  return { section, ...(item !== undefined && item !== "" ? { item } : {}) };
}

const ArchiveIcon = () => (
  <svg className="cl-settings-icon" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">
    <rect x="2" y="3" width="12" height="3" rx="0.8" /><path d="M3 6v6.2c0 .5.4.8.8.8h8.4c.4 0 .8-.3.8-.8V6M6.5 8.5h3" />
  </svg>
);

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
  onSetupGuide?: () => void;
  onWatchScreen?: (computer: string) => void;
  pairing?: PairingRow | undefined;
  devicesRev?: number;
  botsRun?: import("../../shared/view").BotsRunRow | undefined;
  /** How long a sign-in nobody finishes is waited for (the engine's 10 minutes; a test's shorter one). */
  accountWaitMs?: number;
}

export function SettingsPage(props: SettingsPageProps) {
  const close = props.onClose ?? (() => undefined);
  if (props.bot !== undefined) {
    const b = props.bots.find((x) => x.id === props.bot);
    return b === undefined ? null : <BotPanel bot={b} onClose={close} {...(props.aside !== undefined ? { aside: props.aside } : {})} />;
  }
  return (
    <div className="settings-layer" hidden={props.aside === true} data-page="settings" data-settings-layer onMouseDown={(e) => { if (e.target === e.currentTarget) close(); }}>
      {props.strip}
      <Settings {...props} onClose={close} />
    </div>
  );
}

const EMPTY_VALUES: Omit<SettingsValues, "levels" | "devices"> = {
  account: { name: "", main: "" },
  appearance: { theme: "system", textSize: "default", appIcon: "auto" },
  language: { id: "en-US", name: "English" },
  notifications: { needsYou: true, agentDone: true, routineFailed: true, sounds: false },
  plugins: [],
  themes: [],
  theme: "",
  levelOptions: LEVELS.map((l) => ({ id: l.value, label: l.label })),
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
  const load = (): void => { void bridge().settings().then(setS); };
  // Read again when a device came, went or was added by a pairing (the engine's `device_changed`).
  useEffect(load, [props.devicesRev]);
  const [failure, setFailure] = useState<string | undefined>(undefined);
  const account = useAccount(s?.account, load, props.accountWaitMs);
  const signIns = s === undefined || s.signIns === "waiting" ? undefined : s.signIns;
  const keys: KeyRow[] | undefined = signIns?.map((r) => {
    const connected = r.state === "signed-in";
    return {
      id: `${r.pluginId}#${r.index}`, name: r.name, method: r.method, connected,
      status: r.account ?? (r.method === "api-key" ? "Key saved" : "Signed in"),
      lines: <KeyLines row={r} onChanged={load} />,
    };
  });
  const byId = (id: string) => signIns?.find((r) => `${r.pluginId}#${r.index}` === id);
  const sandboxCall = useMemo(() => (m: string): Promise<unknown> => (m === "sandbox.setup" ? bridge().setUpSandbox() : bridge().sandbox()).then(fail), []);
  // "Use moss in the terminal": MOSS's own call (main lets the switch through only right after the person's press).
  const terminalCall = useMemo(() => (m: string, p: unknown): Promise<unknown> => (m === "cli.path.set" ? bridge().setCliPath((p as { on: boolean }).on) : bridge().cliPath()).then(fail), []);
  // The look: the person's pick, shown at once, kept by the engine (MOSS Code's Settings sets the same one), put back if not.
  const [theme, setTheme] = useState<Theme | undefined>(undefined);
  // The initial read can land after the person's first pick. Never undo that newer choice.
  useEffect(() => { void bridge().appearance?.().then((r) => { if (r !== undefined && "theme" in r) setTheme((picked) => picked ?? r.theme); }, () => undefined); }, []);
  const pickTheme = (next: Theme): void => {
    const was = theme;
    setTheme(next);
    void bridge().setAppearance(next).then((ok) => { if (!ok) { setTheme(was); setFailure("The look wasn't saved."); } });
  };
  // The app icon: main keeps the choice (automatic, or one face) and wears it; a failed save puts the pick back.
  const [appIcon, setAppIcon] = useState<string>("auto");
  useEffect(() => { void bridge().appIcon?.().then((v) => { if (typeof v === "string") setAppIcon(v); }, () => undefined); }, []);
  const pickAppIcon = (next: string): void => {
    const was = appIcon;
    setAppIcon(next);
    void bridge().setAppIcon(next).then((ok) => { if (!ok) { setAppIcon(was); setFailure("The app icon wasn't saved."); } });
  };
  // The notifier's switches: the tab is listed from the first paint (the list never moves under a press) and reads until the
  // engine answers for them; a flip shows at once, is kept in the notifier's own field, and goes back with the engine's why when it isn't.
  const [notices, setNotices] = useState<NotificationSwitches | undefined>(undefined);
  useEffect(() => { void bridge().notifications?.().then((r) => { if (r !== undefined && !("waiting" in r)) setNotices(r); }, () => undefined); }, []);
  const flip = (key: NotificationKey, on: boolean): void => {
    if (notices === undefined) return;
    const was = notices;
    setNotices({ ...notices, [key]: on });
    void bridge().setNotification(key, on).then((r) => { if (!r.ok) { setNotices(was); setFailure(r.why); } }, () => { setNotices(was); setFailure("The setting wasn't saved."); });
  };
  const computers = s === undefined || s.computers === "waiting" ? [] : s.computers;
  const values: SettingsValues = {
    ...EMPTY_VALUES,
    levels: computers.map((c) => ({ computer: c.name, ...(c.self === true ? { here: true } : {}), level: c.level, ...(c.screenUnavailable ? { screenUnavailable: c.screenUnavailable } : {}) })),
    devices: [],
    appearance: { ...EMPTY_VALUES.appearance, theme: theme ?? "system", appIcon: appIcon as SettingsValues["appearance"]["appIcon"] },
    ...(notices !== undefined ? { notifications: notices } : {}),
    phoneAlerts: s?.phoneAlerts,
  };
  const [menu, setMenu] = useState<MenuPreferences>();
  useEffect(() => { void bridge().menuPreferences?.().then(setMenu); }, []);
  const extraSections: ExtraSection[] = [
    ...(menu ? [{ id: "menu-bar", title: "Menu bar", index: ["Shortcut"], render: () => <MenuSettings initial={menu} onChange={setMenu} /> }] : []),
    { id: "devices", title: "Devices", index: ["Pair a device", "Relay", "Screen viewing"], render: () => <Devices s={s} botsRun={props.botsRun} pairing={props.pairing} onChanged={load} watch={props.onWatchScreen} /> },
    { id: "archived", title: "Archived bots", icon: <ArchiveIcon />, index: ["Bring back"], render: () => (s === undefined ? <Pending /> : <Archived />) },
    ...(notices === undefined ? [{ id: "notifications", title: "Notifications", render: () => <Pending /> }] : []),
  ];
  return (
    <SettingsModal
      app="moss"
      {...(failure !== undefined ? { failure } : {})}
      sections={MOSS_SECTIONS}
      hideRows={["main", "themePlugin", "textSize"]}
      section={section}
      onSection={(x) => { setSection(x); setItem(undefined); setFailure(undefined); }}
      {...(item !== undefined ? { item } : {})}
      onClose={props.onClose}
      values={values}
      onChange={(path, v) => {
        if (path === "appearance.theme" && (v === "light" || v === "dark" || v === "system")) { setFailure(undefined); pickTheme(v); }
        if (path === "appearance.appIcon" && typeof v === "string") { setFailure(undefined); pickAppIcon(v); }
        if (path.startsWith("push.") && typeof v === "boolean" && s?.phoneAlerts?.some(e => e.id === path)) {
          setFailure(undefined);
          void bridge().setNotification(path as `push.${string}`, v).then(r => {
            if (!r.ok) setFailure(r.why);
            load();
          }, () => setFailure("The setting wasn't saved."));
        }
        const key = path.startsWith("notifications.") ? path.slice("notifications.".length) : "";
        if ((NOTIFICATION_KEYS as readonly string[]).includes(key) && typeof v === "boolean") { setFailure(undefined); flip(key as NotificationKey, v); }
      }}
      {...(account !== undefined ? { account } : {})}
      {...(props.onSetupGuide !== undefined ? { onOpenSetup: props.onSetupGuide } : {})}
      onOpenLink={(url) => void bridge().openLink(url)}
      {...(s !== undefined && s.account !== "waiting" && s.account.signedIn ? { onDeleteAccount: () => void bridge().deleteAccount().then((ok) => { if (!ok) setFailure("The engine didn't take the ask to delete your account."); }) } : {})}
      onEraseEverything={() => void bridge().eraseEverything().then((ok) => { if (!ok) setFailure("The engine didn't take the ask to erase."); })}
      onRequestLevel={(computer, level) => void bridge().setLevel(computer, level).then((ok) => { if (!ok) setFailure("The engine didn't take the change."); load(); })}
      {...(props.onWatchScreen !== undefined ? { onWatchScreen: props.onWatchScreen } : {})}
      sandboxCall={sandboxCall}
      terminalCall={terminalCall}
      keys={keys}
      onKeySave={async (id, key) => {
        const r = byId(id);
        if (r === undefined) return undefined;
        const res = await bridge().signIn(r.pluginId, r.index, key);
        load();
        return "ok" in res ? res.why : res.state === "signed-in" ? "Key saved." : "The key wasn't taken.";
      }}
      onKeySignIn={async (id) => {
        const r = byId(id);
        if (r === undefined) return undefined;
        const res = await bridge().signIn(r.pluginId, r.index);
        load();
        return "ok" in res ? res.why : res.state === "signed-in" ? "Signed in." : "Finish signing in in your browser.";
      }}
      onKeyRemove={async (id) => {
        const r = byId(id);
        if (r === undefined) return undefined;
        return (await bridge().signOut(r.pluginId, r.index)) ? `Look for the card to confirm ${r.method === "api-key" ? "removing the key" : "signing out"}.` : "The engine didn't take it.";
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
    onSignIn: (provider) => { setWaiting(0); void run(() => bridge().accountSignIn(provider), () => setWaiting((n) => n + 1), "The engine didn't take the sign-in."); },
    onSignOut: () => void run(() => bridge().accountSignOut(), onChanged, "The engine didn't take it."),
  };
}

type SignIn = Exclude<SettingsView["signIns"], "waiting">[number];

/** A key's own lines under its row: which computer added it, and which renews it (with "Renew here instead" and "sign in here"). */
function KeyLines(props: { row: SignIn; onChanged: () => void }) {
  const r = props.row;
  const [note, setNote] = useState<string | undefined>(undefined);
  const added = addedLine(r.from, Date.now());
  const renews = renewsLine(r.renewsOn);
  if (added === undefined && renews === undefined && note === undefined) return null;
  const renewHere = async (id: string): Promise<void> => {
    const b = bridge();
    if (b.renewHere === undefined) { setNote("Renewing here isn't available in this version."); return; }
    const res = await b.renewHere(id);
    setNote("ok" in res ? res.why : renewedNote(res.state));
    props.onChanged();
  };
  const browser = async (): Promise<void> => {
    const res = await bridge().signIn(r.pluginId, r.index);
    setNote("ok" in res ? res.why : res.state === "signed-in" ? "Signed in." : "Finish signing in in your browser.");
    props.onChanged();
  };
  return (
    <>
      {added !== undefined ? <span className="cl-settings__detail" data-key-from>{added}</span> : null}
      {renews !== undefined ? (
        <span className="cl-settings__detail" data-key-renews>
          {renews.text}
          {renews.renewHere !== undefined ? <button type="button" className="cl-settings__button" data-key-renew-here onClick={() => void renewHere(renews.renewHere!)}>Renew here instead</button> : null}
          {renews.between}
          {renews.signInHere === true ? <button type="button" className="cl-settings__button" data-key-sign-in-here onClick={() => void browser()}>{renews.renewHere !== undefined ? "sign in here" : "Sign in here"}</button> : null}
          {renews.end}
        </span>
      ) : null}
      {note !== undefined ? <span className="cl-settings__detail" role="status">{note}</span> : null}
    </>
  );
}

const KIND_WORDS: Record<string, string> = { desktop: "Environment", laptop: "Environment", phone: "Phone", tablet: "Tablet", cloud: "Cloud environment", browser: "Browser" };

/** MOSS's Devices tab: its own content as it was (the devices, Pair a device, Relay, Screen viewing) until the pairing lane's
 *  changes are in; then it becomes the shared Devices page. */
function Devices(props: { botsRun: SettingsPageProps["botsRun"]; watch: SettingsPageProps["onWatchScreen"]; s: SettingsView | undefined; pairing: PairingRow | undefined; onChanged: () => void }) {
  const s = props.s;
  const [deviceNote, setDeviceNote] = useState<string | undefined>(undefined);
  return (
    <div className="ma2-tab" data-settings-tab="devices">
      {props.botsRun && <p className="muted small" role="status">{props.botsRun.state === "paused"
        ? `Bots paused. Can't reach ${props.botsRun.name ?? "the other environment"}`
        : `Bots running on ${props.botsRun.name ?? "another environment"}`}</p>}
      {s?.attach !== undefined && s.attach !== "waiting" ? (
        <AttachRow
          entry={s.attach}
          path="computers.mode"
          onPick={(v) => void bridge().setAttachMode?.(v).then((ok) => { if (ok) props.onChanged(); else setDeviceNote("The setting wasn't saved."); }, () => setDeviceNote("The setting wasn't saved."))}
        />
      ) : null}
      <Card title="Devices" id="devices">
        {s === undefined ? <Pending /> : s.devices === "waiting" ? <Waiting what="devices" /> : s.devices.length === 0 ? <p className="muted">Only this environment.</p> : (
          <ul className="kv">
            {s.devices.map((d) => (
              <li key={d.id} data-device={d.id}>
                <span>{d.name}{d.here === true ? " (this environment)" : ""}</span>
                <span className="muted" data-device-seen>{[KIND_WORDS[d.kind] ?? d.kind, ...(d.apps ?? []).map((app) => app === "moss" ? "MOSS" : "MOSS Code"), seenWords(d)].join(" · ")}</span>
                {d.here === true ? null : <button type="button" className="text-button" aria-label={`Remove ${d.name}`} onClick={() => void bridge().removeDevice(d.id).then(() => setDeviceNote("Look for the card to confirm removing it."))}>Remove</button>}
              </li>
            ))}
          </ul>
        )}
        {deviceNote !== undefined ? <p className="add__note" role="status">{deviceNote}</p> : null}
        {s === undefined || s.devices === "waiting" ? null : <PairDevice pairing={props.pairing} />}
      </Card>
      <Card title="Relay" id="relay" help="When two of your devices can't connect directly (strict routers, a mobile network), a relay carries their traffic. Everything stays end-to-end encrypted: a relay sees which of your devices are online, never what they say.">
        <RelayChoice />
      </Card>
      <ScreenCard />
      {props.watch && s && s.computers !== "waiting" ? s.computers.filter(c => !c.self).map(c => (
        <button key={c.name} type="button" className="text-button" disabled={!!c.screenUnavailable} onClick={() => props.watch?.(c.name)}>
          {c.screenUnavailable ? `${c.name} — ${c.screenUnavailable}` : `Watch ${c.name}’s screen`}
        </button>
      )) : null}
    </div>
  );
}

function seenWords(d: { here?: boolean; online?: boolean; lastSeen?: number }): string {
  if (d.here === true || d.online === true) return "online now";
  return d.lastSeen === undefined ? "not seen yet" : `last seen ${new Date(d.lastSeen).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}`;
}

/** The picture of a pairing's text a phone can scan, drawn here from the text. */
function QrPicture(props: { text: string }) {
  let drawn: { viewBox: string; d: string } | undefined;
  try { drawn = qrPath(qrEncode(props.text), 4); } catch { drawn = undefined; }
  if (drawn === undefined) return null;
  return (
    <svg className="ma2-pair__qr" role="img" aria-label="Scan this with the other device's camera" viewBox={drawn.viewBox} shapeRendering="crispEdges" data-pair-qr data-qr-text={props.text}>
      {/* No outline: the window draws its icons' svgs with a stroke (window.css), which would fill the gaps a camera reads. */}
      <rect width="100%" height="100%" fill="#fff" stroke="none" />
      <path d={drawn.d} fill="#000" stroke="none" />
    </svg>
  );
}

/** Pairing another device without an account (spec §8.1): show a code here (and a picture of it for a phone), or enter the code
 *  the other device shows. The joiner shows the comparison words while the host approves its sealed card. */
export function PairDevice(props: { pairing: PairingRow | undefined }) {
  const p = props.pairing;
  const [code, setCode] = useState("");
  const [why, setWhy] = useState<string | undefined>(undefined);
  // The QR is a link the phone's own Camera can open, in the app the person picks (the code itself doesn't say which).
  const [phoneApp, setPhoneApp] = useState<PairApp>("moss");
  const run = (r: Promise<{ ok: true } | { ok: false; why: string }>): void => { void r.then((x) => setWhy(x.ok ? undefined : x.why)); };
  // The code's own clock: it stops working at its expiry whether or not the engine has said so.
  const [now, setNow] = useState(() => Date.now());
  const ticking = p !== undefined && p.ended === undefined && p.checking !== true && p.expiresAt !== undefined;
  useEffect(() => {
    if (!ticking) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [ticking, p?.expiresAt]);
  const lapsed = ticking && p.expiresAt! <= now;
  return (
    <div className="ma2-pair" data-pairing>
      <h3 className="small">Pair a device<HelpMark text="Show a code here and enter it on the other device, or enter the code another device shows. No account needed." /></h3>
      {p === undefined ? (
        <>
          <div className="ma2-pair__row">
            <button type="button" className="text-button" data-pair-begin onClick={() => run(bridge().pairBegin())}>Show a code</button>
            <form className="ma2-pair__row" onSubmit={(e) => { e.preventDefault(); if (code.trim() !== "") { run(bridge().pairJoin(code.trim())); setCode(""); } }}>
              <input className="field" autoComplete="off" type="password" maxLength={4096} aria-label="Code from another device" placeholder="Code from another device" value={code} onChange={(e) => setCode(e.target.value)} data-pair-code />
              <button type="submit" className="text-button" data-pair-join disabled={code.trim() === ""}>Join</button>
            </form>
          </div>
        </>
      ) : (
        <div role="status">
          {p.ended !== undefined ? <p>{p.ended}</p> : p.joining ? (
            <p className="muted small" data-pair-checking>Waiting for approval on <bdi>{p.peerName ?? "the other device"}</bdi>.<br /><strong>{p.words?.join(" ")}</strong></p>
          ) : p.checking === true ? (
            <p className="muted small" data-pair-checking>Compare the four words on the card with {p.peerName ?? "the other device"}.</p>
          ) : lapsed ? (
            <p className="muted small" data-pair-lapsed>The code stopped working. Show a new one to try again.</p>
          ) : (
            <>
              {p.note !== undefined ? <p className="muted small" role="alert" data-pair-note>{p.note}</p> : null}
              {p.code !== undefined ? (
                <>
                  <p className="muted small">Enter this code on the other device:</p>
                  <p className="ma2-pair__code" data-pair-shown><code>{p.code}</code></p>
                </>
              ) : null}
              {p.qr !== undefined ? (
                <>
                  <p className="muted small">Or scan this with the other device's camera:</p>
                  <div className="ma2-pair__row" role="radiogroup" aria-label="Which app is on the phone?" data-pair-app={phoneApp}>
                    {PAIR_APPS.map((a) => (
                      <button key={a.app} type="button" role="radio" aria-checked={a.app === phoneApp} className="text-button ma2-pair__app" data-pair-app-choice={a.app} onClick={() => setPhoneApp(a.app)}>{a.name}</button>
                    ))}
                  </div>
                  <QrPicture text={pairingQrText(phoneApp, p.qr)} />
                  <p className="muted small">On a phone, point its own Camera at this code and tap the banner: the app opens on the same four-word check.</p>
                  <details className="ma2-pair__text"><summary className="muted small">The same, as text to type or paste on the other device</summary><p className="ma2-pair__code" data-pair-text><code>{p.qr}</code></p></details>
                </>
              ) : null}
              {p.expiresAt !== undefined ? <p className="muted small" data-pair-expiry>{`Works until ${new Date(p.expiresAt).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}.`}</p> : null}
            </>
          )}
          <div className="ma2-pair__row">
            <button type="button" className="text-button" data-pair-cancel onClick={() => { setWhy(undefined); void bridge().pairCancel(); }}>{p.ended !== undefined || lapsed ? "OK" : "Cancel"}</button>
          </div>
        </div>
      )}
      {why !== undefined ? <p className="add__note" role="alert">{why}</p> : null}
    </div>
  );
}

/** Which relay the links use (spec §8.3): n0's public relays (the default), a server of the person's own, or none. Saved by the
 *  engine at once. A relay plugin that is installed is listed and not offered: the links take none yet. */
export function RelayChoice() {
  const [saved, setSaved] = useState<RelayRow | undefined>(undefined);
  const [mode, setMode] = useState<RelayRow["mode"]>("n0");
  const [url, setUrl] = useState("");
  const [note, setNote] = useState<string | undefined>(undefined);
  useEffect(() => {
    void bridge().relay().then((r) => { if ("waiting" in r) { setNote("The engine didn't answer yet."); return; } setSaved(r); setMode(r.mode); setUrl(r.url ?? ""); });
  }, []);
  const changed = saved !== undefined && (saved.mode !== mode || (mode === "custom" && (saved.url ?? "") !== url.trim()));
  const valid = mode !== "custom" || /^https:\/\/[^\s/@]+/i.test(url.trim());
  const save = async (): Promise<void> => {
    const r = await bridge().setRelay({ mode, ...(mode === "custom" ? { url: url.trim() } : {}) });
    if (r.ok) { setSaved({ ...r.relay, ...(saved?.plugins !== undefined ? { plugins: saved.plugins } : {}) }); setUrl(r.relay.url ?? ""); setNote("Saved. The links use it now."); } else { setNote(r.why); if (saved !== undefined) { setMode(saved.mode); setUrl(saved.url ?? ""); } }
  };
  const option = (value: RelayRow["mode"], title: string, detail?: string) => (
    <label className="ma2-relay__option" data-relay={value}>
      <input type="radio" name="relay" value={value} disabled={saved === undefined} checked={mode === value} onChange={() => { setNote(undefined); setMode(value); }} />
      <span><strong>{title}</strong>{detail !== undefined ? <> <span className="muted small">{detail}</span></> : null}</span>
    </label>
  );
  return (
    <div className="ma2-relay" data-relay-settings>
      {option("n0", "n0's public relays", "On by default. Run by n0, free to use.")}
      {option("custom", "A server of your own")}
      {mode === "custom" ? <input className="field" type="url" placeholder="https://relay.example.com" aria-label="Relay server's address" value={url} onChange={(e) => { setNote(undefined); setUrl(e.target.value); }} data-relay-url /> : null}
      {option("off", "No relay", "Devices that can't reach each other directly won't connect at all.")}
      <div className="ma2-pair__row">
        <button type="button" className="text-button" data-relay-save disabled={!changed || !valid || (mode === "custom" && url.trim() === "")} onClick={() => void save()}>Save</button>
      </div>
      {note !== undefined ? <p className="add__note" role="status" data-relay-note>{note}</p> : null}
    </div>
  );
}

/** One of a plugin's sign-ins. A key goes from MOSS's own field to the engine once: the field is emptied the moment it is
 *  sent, and nothing the person typed is ever drawn back (no echo, no "last four"). */
export function SignInRow(props: { row: SignIn; onChanged: () => void }) {
  const r = props.row;
  const signedIn = r.state === "signed-in";
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [note, setNote] = useState<string | undefined>(undefined);
  const sendKey = async (): Promise<void> => {
    const key = draft.trim();
    setDraft("");
    if (key === "") return;
    const res = await bridge().signIn(r.pluginId, r.index, key);
    if ("ok" in res) { setNote(res.why); return; }
    setNote(res.state === "signed-in" ? "Key saved." : "The key wasn't taken.");
    setEditing(false);
    props.onChanged();
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === "Enter") { e.preventDefault(); void sendKey(); }
    if (e.key === "Escape") { setDraft(""); setEditing(false); }
  };
  const browser = async (): Promise<void> => {
    const res = await bridge().signIn(r.pluginId, r.index);
    setNote("ok" in res ? res.why : res.state === "signed-in" ? "Signed in." : "Finish signing in in your browser.");
    props.onChanged();
  };
  // "Renew here instead": this computer renews the sign-in from now on (the renewing one is off); the row reads again.
  const renewHere = async (id: string): Promise<void> => {
    const b = bridge();
    if (b.renewHere === undefined) { setNote("Renewing here isn't available in this version."); return; }
    const res = await b.renewHere(id);
    setNote("ok" in res ? res.why : renewedNote(res.state));
    props.onChanged();
  };
  const signOut = async (): Promise<void> => {
    setNote((await bridge().signOut(r.pluginId, r.index)) ? `Look for the card to confirm ${r.method === "api-key" ? "removing the key" : "signing out"}.` : "The engine didn't take it.");
  };
  const askKey = r.method === "api-key" && (!signedIn || editing);
  const added = addedLine(r.from, Date.now());
  const renews = renewsLine(r.renewsOn);
  return (
    <li className="ma2-key" data-sign-in={`${r.pluginId}#${r.index}`} data-method={r.method}>
      <span className="ma2-key__who">
        <span>{r.name}</span>
        <span className={`chip${signedIn ? " chip--on" : " chip--paused"}`}>{signedIn ? (r.account ?? (r.method === "api-key" ? "Key saved" : "Signed in")) : r.method === "api-key" ? "No key" : "Signed out"}</span>
      </span>
      <span className="ma2-key__do">
        {askKey ? (
          <>
            <input
              type="password" className="ma2-field" placeholder="Paste a key" value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={onKey}
              autoComplete="off" spellCheck={false} autoCapitalize="off" aria-label={`${r.name}'s key`} data-key-field
            />
            <button type="button" className="text-button text-button--solid" disabled={draft.trim() === ""} onClick={() => void sendKey()}>Save</button>
            {editing ? <button type="button" className="text-button" onClick={() => { setDraft(""); setEditing(false); }}>Cancel</button> : null}
          </>
        ) : null}
        {r.method === "api-key" && signedIn && !editing ? <button type="button" className="text-button" onClick={() => setEditing(true)}>Replace key</button> : null}
        {(r.method === "oauth-pkce" || r.method === "custom") && !signedIn ? <button type="button" className="text-button text-button--solid" onClick={() => void browser()}>Sign in…</button> : null}
        {signedIn && r.method !== "core" && !editing ? <button type="button" className="text-button" onClick={() => void signOut()}>{r.method === "api-key" ? "Remove key" : "Sign out"}</button> : null}
      </span>
      {added !== undefined ? <p className="add__note ma2-key__note" data-key-from>{added}</p> : null}
      {renews !== undefined ? (
        <p className="add__note ma2-key__note" data-key-renews>
          {renews.text}
          {renews.renewHere !== undefined ? <button type="button" className="text-button" data-key-renew-here onClick={() => void renewHere(renews.renewHere!)}>Renew here instead</button> : null}
          {renews.between}
          {renews.signInHere === true ? <button type="button" className="text-button" data-key-sign-in-here onClick={() => void browser()}>{renews.renewHere !== undefined ? "sign in here" : "Sign in here"}</button> : null}
          {renews.end}
        </p>
      ) : null}
      {note !== undefined ? <p className="add__note ma2-key__note" role="status">{note}</p> : null}
    </li>
  );
}

/** The archived bots, each with Bring back (`bot.restore`: its conversation, memory and routines whole). */
function Archived() {
  const [bots, setBots] = useState<{ id: string; name: string }[] | "waiting" | undefined>(undefined);
  const [note, setNote] = useState<string | undefined>(undefined);
  const load = (): void => { void bridge().archivedBots().then((b) => setBots("waiting" in b ? "waiting" : b)); };
  useEffect(load, []);
  if (bots === undefined) return <Pending />;
  return (
    <Card title="Archived bots" id="archived" help="Bots you archived. Bringing one back brings its conversation, memory and routines with it.">
      {bots === "waiting" ? <Waiting what="archive" /> : bots.length === 0 ? <p className="muted">None.</p> : (
        <ul className="kv">
          {bots.map((b) => (
            <li key={b.id} data-archived-bot={b.id}>
              <span>{b.name}</span>
              <button type="button" className="text-button" onClick={() => void bridge().restoreBot(b.id).then((ok) => { setNote(ok ? `${b.name} is back.` : "The engine didn't bring the bot back."); load(); })}>Bring back</button>
              <button type="button" className="text-button text-button--danger" data-delete-archived={b.id} onClick={() => void bridge().deleteBot(b.id).then((ok) => { if (!ok) setNote("The engine didn't take the ask to delete the bot."); })}>Delete</button>
            </li>
          ))}
        </ul>
      )}
      {note !== undefined ? <p className="add__note" role="status">{note}</p> : null}
    </Card>
  );
}
