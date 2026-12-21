// The settings window: a dialog over the app, with a searchable list of sections on the left and the
// chosen section's page of settings on the right. The sections are MOSS's own (spec §5.8, §12): the
// account and devices, appearance and notifications, plugins with their states, OKs and logs, and each
// computer's level. Pages with nothing to set yet say so. It fills the shell's `settings.section` spot
// with its own sections; a plugin adds one there.
import { HelpMark, SessionShard, ShardCreator, ShardProvider } from "@waifucave/moss-plugin-sdk/ui";
import { Component, createContext, useContext, useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type { AccountControls } from "./account";
import { IconMenuBar, IconPlugin, IconSearch, IconToolType, SECTION_ICONS } from "./icons";
import { SettingsFrame, type SettingsTab } from "./SettingsFrame";
import { OpenSourceRow } from "./OpenSource";
import { PAIR_APPS, pairingQrText, type PairApp } from "./pair-link";
import { qrEncode, qrPath } from "./qr";
import { SandboxRow } from "./SandboxRow";
import { TerminalRow } from "./TerminalRow";
import { ScreenRow } from "./ScreenRow";
import { S } from "./strings";
import type { KeyRow, OneAtATimeView, RelayChoice, SettingsDevice, SettingsModalProps, SettingsSection, ToolAvailability, ToolPermission, ToolsView } from "./types";

export const SECTIONS: readonly SettingsSection[] = ["account", "keys", "devices", "appearance", "notifications", "plugins", "tools", "levels"];

const groups = S.groups;
const sectionGroup: Record<SettingsSection, string> = {
  account: groups.account, keys: groups.account, appearance: groups.app, notifications: groups.app,
  devices: groups.integrations, plugins: groups.integrations, tools: groups.coding, levels: groups.coding,
};

/** The settings each page holds, for the search box. */
const INDEX: Record<SettingsSection, string[]> = {
  account: [S.main, S.setupGuide, S.sandbox, S.deleteAccount, S.eraseEverything],
  keys: [S.keysAdd, S.keysFind, "key", "sign in"],
  devices: [S.devices, "attach", "environments"],
  appearance: [S.shard, S.theme, S.themePlugin, S.textSize, S.language],
  notifications: [S.notifyNeedsYou, S.notifyAgentDone, S.notifyRoutineFailed, S.notifySounds],
  plugins: [S.plugins, S.pluginManager, S.pluginLogs],
  tools: [S.toolsTitle, S.toolAllow, S.toolDeny],
  levels: [S.levels],
};

export function sectionsMatching(query: string, among: readonly SettingsSection[] = SECTIONS): SettingsSection[] {
  const q = query.trim().toLowerCase();
  if (q.length === 0) return [...among];
  return among.filter((s) => S.section[s].toLowerCase().includes(q) || INDEX[s].some((label) => label.toLowerCase().includes(q)));
}

/** What marks the row a place opened Settings at. */
const marks = (item: string | undefined, id: string) =>
  ({ "data-item": id, ...(item === id ? { "data-marked": true, "aria-current": true } : {}) }) as const;

/** `stacked`: the control goes on its own line under the label and detail, the row's full width (a list of options too long to sit beside them). */
function Row({ label, detail, help, mark, stacked, children }: { label: string; detail?: string; /** What is useful but not needed to choose: behind the question mark beside the label. */ help?: string; mark?: ReturnType<typeof marks>; stacked?: boolean; children: ReactNode }) {
  const id = useId();
  return (
    <div className={stacked ? "cl-settings__row cl-settings__row--stacked" : "cl-settings__row"} role="group" aria-labelledby={id} {...mark}>
      <div className="cl-settings__text">
        <span className="cl-settings__label" id={id}>
          {label}
          {help && <HelpMark text={help} />}
        </span>
        {detail && <span className="cl-settings__detail">{detail}</span>}
      </div>
      <div className="cl-settings__control">{children}</div>
    </div>
  );
}

/** A page's subheading, with the question mark for what is useful but not needed. */
function Subhead({ title, help }: { title: string; help?: string }) {
  return (
    <h3 className="cl-settings__subhead">
      {title}
      {help && <HelpMark text={help} />}
    </h3>
  );
}

/** The waifucave account: signed out, the sentence, the two sign-in buttons and what the engine said; signed in, Sign out. */
function AccountRow({ account }: { account: AccountControls }) {
  if (account.signedIn) {
    return (
      <>
        <Row label={S.section.account} detail={account.who !== undefined ? `${S.accountSignedIn} · ${account.who}` : S.accountSignedIn}>
          <button type="button" className="cl-settings__button" data-account-sign-out disabled={account.busy} onClick={account.onSignOut}>
            {S.signOut}
          </button>
        </Row>
        {account.note !== undefined ? <p className="cl-settings__note" role="status" data-account-note>{account.note}</p> : null}
      </>
    );
  }
  return (
    <>
      <Row label={S.section.account} detail={S.accountSignedOut} help={S.accountSignedOutHelp}>
        <button type="button" className="cl-settings__button" data-account-sign-in="discord" disabled={account.busy} onClick={() => account.onSignIn("discord")}>
          {S.signInWithDiscord}
        </button>
        <button type="button" className="cl-settings__button" data-account-sign-in="google" disabled={account.busy} onClick={() => account.onSignIn("google")}>
          {S.signInWithGoogle}
        </button>
      </Row>
      {account.waiting ? <p className="cl-settings__note" role="status" data-account-waiting>{S.finishSigningIn}</p> : null}
      {account.note !== undefined ? <p className="cl-settings__note" role="status" data-account-note>{account.note}</p> : null}
    </>
  );
}

const TOOL_VALUES = ["allow", "ask", "deny"] as const;
const TOOL_LABEL: Record<ToolPermission, string> = { allow: S.toolAllow, ask: S.toolAsk, deny: S.toolDeny };

/** The three-way control: one radio group, the value that holds pressed. */
function ThreeWay({ label, value, mixed, onPick }: { label: string; value: ToolPermission | undefined; mixed?: boolean; onPick?: (v: ToolPermission) => void }) {
  return (
    <div className="cl-settings__three" role="radiogroup" aria-label={label} data-mixed={mixed ? "" : undefined}>
      {TOOL_VALUES.map((v) => (
        <button key={v} type="button" role="radio" aria-checked={value === v} data-value={v} className="cl-settings__three-option" disabled={!onPick} onClick={() => onPick?.(v)}>
          {TOOL_LABEL[v]}
        </button>
      ))}
    </div>
  );
}

const AVAILABILITIES = ["off", "on-demand", "always"] as const;
const AVAILABILITY_LABEL: Record<ToolAvailability, string> = { off: S.toolOff, "on-demand": S.toolOnDemand, always: S.toolAlways };
/** What a plugin's declaration gives with nothing chosen (spec §6.7): a preloaded tool is always on, the rest on demand. */
const declaredAvailability = (declared: "preload" | "on-demand" | undefined): ToolAvailability | undefined => (declared === undefined ? undefined : declared === "preload" ? "always" : "on-demand");

/** The tool setting's control: off, on demand or always on, the plugin's own default marked. Its own words, apart from the
 *  permission's: "Off" hides a tool, "Always block" refuses a call to one that is offered. */
function Availability({ label, value, mixed, fallback, onPick }: { label: string; value: ToolAvailability | undefined; mixed?: boolean; fallback?: ToolAvailability | undefined; onPick?: (v: ToolAvailability) => void }) {
  return (
    <div className="cl-settings__three" role="radiogroup" aria-label={label} data-mixed={mixed ? "" : undefined}>
      {AVAILABILITIES.map((v) => (
        <button key={v} type="button" role="radio" aria-checked={value === v} data-value={v} {...(fallback === v ? { "data-default": "", title: S.toolDefaultMark } : {})} className="cl-settings__three-option" disabled={!onPick} onClick={() => onPick?.(v)}>
          {AVAILABILITY_LABEL[v]}{fallback === v ? S.toolDefaultSuffix : ""}
        </button>
      ))}
    </div>
  );
}

const sameRef = (a: { pluginId: string; entryId: string } | undefined, b: { pluginId: string; entryId: string }) => a !== undefined && a.pluginId === b.pluginId && a.entryId === b.entryId;

/** One picker per point that takes one filler at a time and has two or more (spec §5.4 "One at a time"), titled by the
 *  point's own title: one radio group, the active filler pressed. Only the user's press here picks it. */
function ActivePickers({ points, onPick }: { points: OneAtATimeView[] | undefined; onPick: SettingsModalProps["onPickActive"] }) {
  const shown = (points ?? []).filter((p) => p.fillers.length >= 2);
  if (shown.length === 0) return null;
  return (
    <>
      {shown.map((p) => {
        const standIn = p.chosen !== undefined && !p.fillers.some((f) => sameRef(p.chosen, f)) ? p.fillers.find((f) => sameRef(p.active, f)) : undefined;
        return (
          <section key={p.point} className="cl-settings__one" aria-label={p.title} data-point={p.point}>
            <Row label={p.title} {...(standIn !== undefined ? { detail: S.oneStandIn(standIn.name) } : { help: S.oneDetail })}>
              <div className="cl-settings__three cl-settings__one-options" role="radiogroup" aria-label={p.title}>
                {p.fillers.map((f) => (
                  <button key={`${f.pluginId}/${f.entryId}`} type="button" role="radio" aria-checked={sameRef(p.active, f)} data-plugin={f.pluginId} data-entry={f.entryId}
                    className="cl-settings__three-option" disabled={!onPick} onClick={() => onPick?.(p.point, { pluginId: f.pluginId, entryId: f.entryId })}>
                    {f.name}
                  </button>
                ))}
              </div>
            </Row>
          </section>
        );
      })}
    </>
  );
}

function ToolsPage({ tools, onSet, onSetAvailability, onTakeBack, item }: { tools: ToolsView | undefined; onSet: SettingsModalProps["onSetTool"]; onSetAvailability: SettingsModalProps["onSetAvailability"]; onTakeBack: SettingsModalProps["onTakeBackRule"]; item: string | undefined }) {
  if (tools === undefined) return <p className="cl-settings__note">{S.toolsLoading}</p>;
  return (
    <>
      <Subhead title={S.toolsTitle} help={[S.toolsDetail, S.toolsReadsDetail, S.toolsAlwaysDetail, tools.plugins.some((p) => p.tools.some((t) => t.availability !== undefined)) ? S.toolsOfferedDetail : ""].filter(Boolean).join(" ")} />
      <p className="cl-settings__note">{S.toolsWarn}</p>
      {tools.plugins.length === 0 && <p className="cl-settings__note">{S.toolsNone}</p>}
      {tools.plugins.map((p) => {
        const every = p.tools.every((t) => t.permission === p.tools[0]!.permission) ? p.tools[0]!.permission : undefined;
        const offered = p.tools.every((t) => t.availability !== undefined);
        const everyOffered = offered && p.tools.every((t) => t.availability === p.tools[0]!.availability) ? p.tools[0]!.availability : undefined;
        return (
          <section key={p.server} className="cl-settings__tool-group" aria-label={p.name} data-item={p.pluginId} {...(item === p.pluginId ? { "data-marked": true } : {})}>
            <Row label={p.name} detail={S.toolsAll}>
              <ThreeWay label={S.toolsAllFor(p.name)} value={every} mixed={every === undefined} {...(onSet ? { onPick: (v: ToolPermission) => onSet(p.server, undefined, v) } : {})} />
            </Row>
            {offered && (
              <Row label={S.toolOffered} detail={S.toolsAll}>
                <Availability label={S.toolsAllOfferedFor(p.name)} value={everyOffered} mixed={everyOffered === undefined} {...(onSetAvailability ? { onPick: (v: ToolAvailability) => onSetAvailability(p.server, undefined, v) } : {})} />
              </Row>
            )}
            {p.tools.map((t) => (
              <Row key={t.name} label={t.title ?? t.name} detail={t.isNew ? S.toolsNew : undefined} {...(t.availability === "on-demand" ? { help: S.toolOnDemandRunning } : {})}>
                {t.availability !== undefined && (
                  <Availability label={S.toolOfferedFor(t.name)} value={t.availability} fallback={declaredAvailability(t.declared)} {...(onSetAvailability ? { onPick: (v: ToolAvailability) => onSetAvailability(p.server, t.name, v) } : {})} />
                )}
                <ThreeWay label={S.toolFor(t.name)} value={t.permission} {...(onSet ? { onPick: (v: ToolPermission) => onSet(p.server, t.name, v) } : {})} />
                {t.cardRules.map((r) => (
                  <span key={r.bot} className="cl-settings__tool-rule">
                    {S.toolRule(r.botName, r.computers)}
                    {onTakeBack && (
                      <button type="button" className="cl-settings__button" aria-label={S.toolTakeBackFor(r.botName, t.name)} onClick={() => onTakeBack(p.server, t.name, r.bot)}>
                        {S.toolTakeBack}
                      </button>
                    )}
                  </span>
                ))}
              </Row>
            ))}
          </section>
        );
      })}
    </>
  );
}

/** Which controls are saving and which failed to save (SettingsModalProps.saves). */
const Saves = createContext<{ busy: ReadonlySet<string>; failed: ReadonlySet<string> }>({ busy: new Set(), failed: new Set() });

/** A control's save: while it is under way the control takes no second press; when it failed, one plain line beside it
 *  says so (read out at once) and the control is back on its stored value. */
function useSave(path: string | undefined): { busy: boolean; failed: boolean } {
  const s = useContext(Saves);
  return { busy: path !== undefined && s.busy.has(path), failed: path !== undefined && s.failed.has(path) };
}

function SaveFailed({ label }: { label: string }) {
  return <span className="cl-settings__save-failed" role="alert">{S.choiceFailed(label)}</span>;
}

function Toggle({ label, on, onChange, path }: { label: string; on: boolean; onChange: (on: boolean) => void; path?: string }) {
  const save = useSave(path);
  return (
    <span className="cl-settings__control">
      {save.failed && <SaveFailed label={label} />}
      <button type="button" role="switch" aria-checked={on} aria-label={label} aria-busy={save.busy || undefined} className="cl-settings__switch" onClick={() => { if (!save.busy) onChange(!on); }}>
        <span className="cl-settings__knob" />
      </button>
    </span>
  );
}

/** The arrow keys move between the options of a group of buttons; choosing is the press (Enter or Space) on the one focused. */
function moveAmong(e: KeyboardEvent<HTMLElement>): void {
  const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
  if (step === 0) return;
  const all = [...e.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
  const at = all.indexOf(document.activeElement as HTMLButtonElement);
  if (all.length === 0 || at < 0) return;
  e.preventDefault();
  all[(at + step + all.length) % all.length]!.focus();
}

/** A choice drawn in the page as buttons (never a native menu: a gated setting goes on the press of the option itself, not on the
 *  pick in a popup, which is not a press in this page). `wrap` lets a long list (the theme plugins) wrap and scroll in the page. */
function Choice<T extends string>({ label, value, options, labels, onChange, path, wrap, list, disabled, requested }: { label: string; value: T; options: readonly T[]; labels: Record<T, string>; onChange: (value: T) => void; path?: string; wrap?: boolean; /** One option a line: for long labels, which never wrap mid-choice. */ list?: boolean; disabled?: boolean; requested?: string | undefined }) {
  const save = useSave(path);
  return (
    <span className="cl-settings__control">
      {save.failed && <SaveFailed label={label} />}
      <div className={list ? "cl-settings__segmented cl-settings__segmented--list" : wrap ? "cl-settings__segmented cl-settings__segmented--wrap" : "cl-settings__segmented"} role="radiogroup" aria-label={label} aria-busy={save.busy || undefined} aria-disabled={disabled || undefined} data-requested={requested} onKeyDown={moveAmong}>
        {options.map((o) => (
          <button key={o} type="button" role="radio" aria-checked={o === value} disabled={disabled} className="cl-settings__segment" onClick={() => { if (!save.busy && o !== value) onChange(o); }}>
            {labels[o]}
          </button>
        ))}
      </div>
    </span>
  );
}

/** The picture of a pairing's text a phone can scan (drawn here from the text; nothing leaves the page). */
function QrPicture({ text, label }: { text: string; label: string }) {
  let drawn: { viewBox: string; d: string } | undefined;
  try {
    drawn = qrPath(qrEncode(text), 4);
  } catch {
    drawn = undefined;
  }
  if (!drawn) return null;
  return (
    <svg className="cl-settings__qr" role="img" aria-label={label} viewBox={drawn.viewBox} shapeRendering="crispEdges" data-qr-text={text}>
      <rect width="100%" height="100%" fill="#fff" stroke="none" />
      <path d={drawn.d} fill="#000" stroke="none" />
    </svg>
  );
}

const clock = (ms: number): string => new Date(ms).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });

/** Pairing a device without an account (§8.1): show a code here (and a picture of it for a phone), or enter the other device's. The
 *  joining screen shows the words to compare with the host's sealed card. */
function Pairing({ props }: { props: SettingsModalProps }) {
  const [code, setCode] = useState("");
  // The QR is a link the phone's own Camera can open, in the app the person picks (the code itself doesn't say which).
  const [phoneApp, setPhoneApp] = useState<PairApp>("moss");
  const p = props.pairing;
  const joining = props.item === "setup-join";
  // The code's own clock: it stops working at its expiry whether or not the engine has said so.
  const [now, setNow] = useState(() => Date.now());
  const ticking = p !== undefined && p.ended === undefined && p.checking !== true && p.expiresAt !== undefined && p.expiresAt > 0;
  useEffect(() => {
    if (!ticking) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [ticking, p?.expiresAt]);
  const lapsed = ticking && p!.expiresAt! <= now;
  return (
    <section className="cl-settings__pairing" aria-label={S.pairTitle}>
      <h3 className="cl-settings__subhead">{joining ? "Join your environments" : S.pairTitle}</h3>
      {joining && <p className="cl-settings__note">Bots, eligible keys and supported sign-ins sync. Folders, agents and approval levels stay on each environment. Compare all four words. Only the other environment can confirm.</p>}
      {!p ? (
        <>
          <p className="cl-settings__note">{joining ? "Enter the code from Devices on your other environment." : S.pairDetail}</p>
          <div className="cl-settings__control cl-settings__pair-row">
            {!joining && props.onPairBegin && (
              <button type="button" className="cl-settings__button" onClick={props.onPairBegin}>
                {S.pairBegin}
              </button>
            )}
            {props.onPairJoin && (
              <form
                className="cl-settings__control"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (code.trim()) { props.onPairJoin?.(code.trim()); setCode(""); }
                }}
              >
                <input type="password" autoComplete="off" maxLength={4096} className="cl-settings__input" aria-label={S.pairJoinLabel} placeholder={S.pairJoinLabel} value={code} onChange={(e) => setCode(e.target.value)} />
                <button type="submit" className="cl-settings__button" disabled={code.trim() === ""}>
                  {S.pairJoin}
                </button>
              </form>
            )}
          </div>
        </>
      ) : (
        <div className="cl-settings__pair" role="status">
          {p.ended !== undefined ? (
            <p className="cl-settings__note">{p.ended}</p>
          ) : p.joining ? (
            <p className="cl-settings__note" data-pairing-step="joining">{S.pairWaitingHost(p.peerName)}<br /><strong>{p.words?.join(" ")}</strong></p>
          ) : p.checking ? (
            <p className="cl-settings__note" data-pairing-step="card">{S.pairWaitingCard(p.peerName)}</p>
          ) : lapsed ? (
            <p className="cl-settings__note" data-pairing-step="lapsed">{S.pairLapsed}</p>
          ) : (
            (p.code || p.qr) && (
              <div data-pairing-step="code">
                {p.note && <p className="cl-settings__note" role="alert" data-pairing-note>{p.note}</p>}
                {p.code && (
                  <>
                    <p className="cl-settings__note">{S.pairCodeNote}</p>
                    <p className="cl-settings__pair-code">{p.code}</p>
                  </>
                )}
                {p.qr && (
                  <>
                    <p className="cl-settings__note">{S.pairQrNote}</p>
                    <div className="cl-settings__segmented" role="radiogroup" aria-label={S.pairAppLabel} data-pairing-app={phoneApp}>
                      {PAIR_APPS.map((a) => (
                        <button key={a.app} type="button" role="radio" aria-checked={a.app === phoneApp} className="cl-settings__segment" onClick={() => setPhoneApp(a.app)}>
                          {a.name}
                        </button>
                      ))}
                    </div>
                    <QrPicture text={pairingQrText(phoneApp, p.qr)} label={S.pairQrNote} />
                    <p className="cl-settings__note">{S.pairPhoneNote}</p>
                    <details className="cl-settings__pair-text">
                      <summary>{S.pairTextNote}</summary>
                      <p className="cl-settings__pair-qrtext">{p.qr}</p>
                    </details>
                  </>
                )}
                {p.expiresAt !== undefined && p.expiresAt > 0 && <p className="cl-settings__note" data-pairing-expiry>{S.pairExpires(clock(p.expiresAt))}</p>}
              </div>
            )
          )}
          <div className="cl-settings__control">
            <button type="button" className="cl-settings__button" onClick={props.onPairCancel}>
              {p.ended !== undefined || lapsed ? S.pairClose : S.pairCancel}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

const last = (d: SettingsDevice): string => (d.online || d.here ? S.online : d.lastSeen !== undefined ? S.lastSeen(new Date(d.lastSeen).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })) : S.neverSeen);

/** Which relay the links use (§8.3): n0's public relays (the default), a server of the person's own, or none; saved at once by the
 *  engine. A relay plugin that is installed is listed and not offered, as the setup guide's page does. */
function Relay({ props }: { props: SettingsModalProps }) {
  const held = props.relay;
  const [mode, setMode] = useState<RelayChoice["mode"]>(held?.mode ?? "n0");
  const [url, setUrl] = useState(held?.url ?? "");
  const [saved, setSaved] = useState(false);
  // What the engine holds is what the control shows: read again, or changed from elsewhere.
  useEffect(() => {
    if (held === undefined) return;
    setMode(held.mode);
    setUrl(held.url ?? "");
  }, [held]);
  if (!props.onSetRelay) return null;
  const valid = mode !== "custom" || /^https:\/\/[^\s/@]+/i.test(url.trim());
  const choose = (m: RelayChoice["mode"]) => {
    setMode(m);
    setSaved(false);
  };
  const options: { value: RelayChoice["mode"]; title: string; detail?: string }[] = [
    { value: "n0", title: S.relayN0, detail: S.relayN0Detail },
    { value: "custom", title: S.relayCustom },
    { value: "off", title: S.relayOff, detail: S.relayOffDetail },
  ];
  return (
    <section className="cl-settings__relay" aria-label={S.relayTitle}>
      <h3 className="cl-settings__subhead">{S.relayTitle}</h3>
      <p className="cl-settings__note">{S.relayDetail}</p>
      <div className="cl-settings__three cl-settings__relay-options" role="radiogroup" aria-label={S.relayTitle}>
        {options.map((o) => (
          <button key={o.value} type="button" role="radio" aria-checked={mode === o.value} data-relay={o.value} className="cl-settings__three-option" disabled={held === undefined} onClick={() => choose(o.value)} title={o.detail}>
            {o.title}
          </button>
        ))}
      </div>
      {mode === "custom" && (
        <div className="cl-settings__control cl-settings__pair-row">
          <input className="cl-settings__input" type="url" aria-label={S.relayCustomLabel} placeholder="https://relay.example.com" value={url} onChange={(e) => { setUrl(e.target.value); setSaved(false); }} />
          {!valid && url.trim() !== "" && <span className="cl-settings__reason" role="alert">{S.relayInvalid}</span>}
        </div>
      )}
      <div className="cl-settings__control">
        <button
          type="button"
          className="cl-settings__button"
          disabled={held === undefined || !valid || (mode === "custom" && url.trim() === "") || (held.mode === mode && (mode !== "custom" || held.url === url.trim()))}
          onClick={() => { props.onSetRelay?.(mode === "custom" ? { mode, url: url.trim() } : { mode }); setSaved(true); }}
        >
          {S.relaySave}
        </button>
        {saved && held?.mode === mode && <span className="cl-settings__detail" role="status">{S.relaySaved}</span>}
      </div>
    </section>
  );
}

/** How agents reach other environments (`computers.mode`): the row both apps draw in Devices, from the one settings
 *  list's entry as it stands (its title, choices and help), never a second copy of them. A pick goes back through
 *  the host's `onPick` (the list's `settings.set`); where the caller may not change it, the choice in force is said. */
export function AttachRow({ entry, onPick, path }: { entry: NonNullable<SettingsModalProps["attach"]>; onPick?: (value: string) => void; path?: string }) {
  const current = entry.choices.find((c) => c.value === entry.value);
  const canPick = entry.change === "yes" || entry.change === "confirm";
  return (
    <Row label={entry.title} {...(entry.help !== undefined ? { help: entry.help } : {})} mark={marks(undefined, path ?? "computers.mode")}>
      {canPick && onPick !== undefined ? (
        <Choice
          label={entry.title}
          value={entry.value}
          options={entry.choices.map((c) => c.value)}
          labels={Object.fromEntries(entry.choices.map((c) => [c.value, c.title]))}
          onChange={onPick}
          {...(path !== undefined ? { path } : {})}
        />
      ) : (
        <span className="cl-settings__value" data-attach-mode-value={entry.value}>{current?.title ?? entry.value}</span>
      )}
    </Row>
  );
}

/** How many providers "Add a provider" lists before a search narrows them. */
export const KEYS_SHOWN = 12;

/** One provider: its name and state, and its one control (a key's field opens in place; a browser sign-in starts from its button). */
function KeyRowView({ row, props, item }: { row: KeyRow; props: SettingsModalProps; item: string | undefined }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [note, setNote] = useState<string | undefined>(undefined);
  const say = (p: Promise<string | undefined> | undefined) => void p?.then((n) => setNote(n), () => setNote(S.choiceFailed(row.name)));
  const send = () => {
    const key = draft.trim();
    setDraft("");
    if (key === "" || !props.onKeySave) return;
    setEditing(false);
    say(props.onKeySave(row.id, key));
  };
  const askKey = row.method === "api-key" && editing;
  return (
    <div className="cl-settings__row cl-settings__key" role="group" aria-label={row.name} data-key-row={row.id} data-connected={row.connected || undefined} data-method={row.method} {...marks(item, row.id)}>
      <div className="cl-settings__text">
        <span className="cl-settings__label">
          {row.name}
          {row.connected ? <span className="cl-settings__state" data-state="running">{row.status}</span> : null}
        </span>
        {row.lines}
        {note !== undefined ? <span className="cl-settings__detail" role="status">{note}</span> : null}
      </div>
      <div className="cl-settings__control">
        {askKey ? (
          <>
            <input
              className="cl-settings__input" type="password" placeholder={S.keysPaste} aria-label={S.keysKeyFor(row.name)} value={draft} autoFocus autoComplete="off" spellCheck={false} data-key-field
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); send(); } if (e.key === "Escape") { e.stopPropagation(); setDraft(""); setEditing(false); } }}
            />
            <button type="button" className="cl-settings__button" disabled={draft.trim() === ""} onClick={send}>{S.keysSave}</button>
            <button type="button" className="cl-settings__button" onClick={() => { setDraft(""); setEditing(false); }}>{S.keysCancel}</button>
          </>
        ) : row.method === "api-key" ? (
          <button type="button" className="cl-settings__button" data-key-edit onClick={() => { setNote(undefined); if (props.onKeyDialog) say(props.onKeyDialog(row.id)); else setEditing(true); }}>{row.connected ? S.keysReplace : S.keysAddKey}</button>
        ) : row.method !== "core" && !row.connected ? (
          <button type="button" className="cl-settings__button" data-key-sign-in onClick={() => say(props.onKeySignIn?.(row.id))}>{S.keysSignIn}</button>
        ) : null}
        {row.connected && row.method !== "core" && !askKey ? (
          <button type="button" className="cl-settings__button" data-key-remove onClick={() => say(props.onKeyRemove?.(row.id))}>{row.method === "api-key" ? S.keysRemove : S.keysSignOut}</button>
        ) : null}
      </div>
    </div>
  );
}

/** Keys and sign-ins: the connected ones first; the rest only by a search or "Add a provider", never a wall of empty fields. */
function KeysPage({ props }: { props: SettingsModalProps }) {
  const [adding, setAdding] = useState(false);
  const [query, setQuery] = useState("");
  const rows = props.keys;
  // A place that names a provider opens it among the rest.
  useEffect(() => { if (props.item !== undefined && rows?.some((r) => r.id === props.item && !r.connected)) setAdding(true); }, [props.item, rows]);
  if (rows === undefined) return <p className="cl-settings__note">{S.keysLoading}</p>;
  const connected = rows.filter((r) => r.connected);
  const q = query.trim().toLowerCase();
  const rest = rows.filter((r) => !r.connected).sort((a, b) => a.name.localeCompare(b.name));
  const found = q === "" ? rest : rest.filter((r) => r.name.toLowerCase().includes(q));
  const marked = props.item !== undefined ? found.find((r) => r.id === props.item) : undefined;
  const shown = [...(marked !== undefined ? [marked] : []), ...found.filter((r) => r !== marked)].slice(0, KEYS_SHOWN);
  return (
    <>
      {rows.length === 0 ? <p className="cl-settings__note">{S.keysNoneAtAll}</p> : connected.length === 0 ? <p className="cl-settings__note" data-keys-none>{S.keysNone}</p> : null}
      {connected.map((r) => <KeyRowView key={r.id} row={r} props={props} item={props.item} />)}
      {rest.length > 0 ? (
        adding ? (
          <section className="cl-settings__keys-add" aria-label={S.keysAdd} data-keys-add>
            <label className="cl-settings__search">
              <IconSearch />
              <input className="cl-settings__search-input" type="search" autoFocus placeholder={S.keysFind} aria-label={S.keysFind} value={query} onChange={(e) => setQuery(e.target.value)} data-keys-find />
            </label>
            {shown.map((r) => <KeyRowView key={r.id} row={r} props={props} item={props.item} />)}
            {found.length === 0 ? <p className="cl-settings__note">{S.keysNoMatch}</p> : found.length > shown.length ? <p className="cl-settings__note" data-keys-more>{S.keysMore(found.length - shown.length)}</p> : null}
          </section>
        ) : (
          <button type="button" className="cl-settings__button cl-settings__button--wide" data-keys-add-open onClick={() => setAdding(true)}>
            {S.keysAdd}
          </button>
        )
      ) : null}
    </>
  );
}

function Page({ props }: { props: SettingsModalProps }) {
  const { section, values, onChange } = props;
  const extra = props.extraSections?.find((x) => x.id === section);
  if (extra) return <>{extra.render()}</>;
  if (section === "plugins" && props.logs) {
    const { name, lines, onBack } = props.logs;
    return (
      <>
        <div className="cl-settings__logs-head">
          <button type="button" className="cl-settings__button" onClick={onBack}>
            {S.back}
          </button>
          <h3 className="cl-settings__subhead">{S.pluginLogsFor(name)}</h3>
        </div>
        {lines.length === 0 ? (
          <p className="cl-settings__note">{S.noLogs}</p>
        ) : (
          <pre className="cl-settings__log" aria-label={S.pluginLogsFor(name)}>
            {lines.join("\n")}
          </pre>
        )}
      </>
    );
  }
  switch (section) {
    case "account":
      return (
        <>
          {props.account ? <AccountRow account={props.account} /> : null}
          {props.hideRows?.includes("main") ? null : (
            <Row label={S.main} help={S.mainDetail}>
              <span className="cl-settings__value">{values.account.main}</span>
            </Row>
          )}
          {props.onOpenSetup ? (
            <Row label={S.setupGuide} help={S.setupGuideDetail}>
              <button type="button" className="cl-settings__button" data-open-setup onClick={props.onOpenSetup}>
                {S.setupGuideOpen}
              </button>
            </Row>
          ) : null}
          <SandboxRow call={props.sandboxCall} />
          <TerminalRow call={props.terminalCall} />
          {props.onDeleteAccount ? (
            <Row label={S.deleteAccount} help={`${S.deleteAccountDetail} ${S.deleteAccountHelp}`}>
              <button type="button" className="cl-settings__button" data-delete-account onClick={props.onDeleteAccount}>
                {S.deleteAccountButton}
              </button>
            </Row>
          ) : null}
          {props.onEraseEverything ? (
            <Row label={S.eraseEverything} help={`${S.eraseEverythingDetail} ${S.eraseEverythingHelp}`}>
              <button type="button" className="cl-settings__button" data-erase-everything onClick={props.onEraseEverything}>
                {S.eraseEverythingButton}
              </button>
            </Row>
          ) : null}
          <OpenSourceRow {...(props.onOpenLink !== undefined ? { onOpenLink: props.onOpenLink } : {})} />
        </>
      );
    case "appearance":
      return (
        <>
          {props.shard && <Row label={S.shard} help={S.shardHelp} mark={marks(props.item, "appearance.shard")}>
            <ShardProvider value={props.shard.value}><SessionShard size={32} calm /></ShardProvider>
            <button type="button" className="cl-settings__button" onClick={props.onEditShard}>{S.editShard}</button>
          </Row>}
          <Row label={S.theme}>
            <Choice label={S.theme} value={values.appearance.theme} options={["light", "dark", "system"] as const} labels={S.themes} onChange={(v) => onChange("appearance.theme", v)} />
          </Row>
          {props.hideRows?.includes("themePlugin") ? null : (
            <Row stacked label={S.themePlugin} help={S.themePluginDetail}>
              <Choice wrap label={S.themePlugin} value={values.theme} options={values.themes.map((t) => t.id)} labels={Object.fromEntries(values.themes.map((t) => [t.id, t.name]))} onChange={(v) => onChange("theme", v)} />
            </Row>
          )}
          {props.hideRows?.includes("appIcon") ? null : (
            <Row label={S.appIcon} help={S.appIconDetail}>
              <Choice
                label={S.appIcon}
                value={values.appearance.appIcon ?? "auto"}
                options={["auto", "1", "2", "3", "4", "5", "6"] as const}
                labels={S.appIcons}
                onChange={(v) => onChange("appearance.appIcon", v)}
                path="appearance.appIcon"
              />
            </Row>
          )}
          {props.hideRows?.includes("textSize") ? null : (
            <Row label={S.textSize}>
              <Choice label={S.textSize} value={values.appearance.textSize} options={["small", "default", "large"] as const} labels={S.textSizes} onChange={(v) => onChange("appearance.textSize", v)} path="appearance.textSize" />
            </Row>
          )}
          {props.onOpenLanguage ? (
            <Row label={S.language} help={S.languageDetail}>
              <span className="cl-settings__value">{values.language.name}</span>
              <button type="button" className="cl-settings__button" onClick={props.onOpenLanguage}>
                {S.change}
              </button>
            </Row>
          ) : null}
        </>
      );
    case "notifications":
      return (
        <>
          <Row label={S.notifyNeedsYou} help={S.notifyNeedsYouDetail}>
            <Toggle label={S.notifyNeedsYou} on={values.notifications.needsYou} onChange={(v) => onChange("notifications.needsYou", v)} path="notifications.needsYou" />
          </Row>
          <Row label={S.notifyAgentDone}>
            <Toggle label={S.notifyAgentDone} on={values.notifications.agentDone} onChange={(v) => onChange("notifications.agentDone", v)} path="notifications.agentDone" />
          </Row>
          <Row label={S.notifyRoutineFailed}>
            <Toggle label={S.notifyRoutineFailed} on={values.notifications.routineFailed} onChange={(v) => onChange("notifications.routineFailed", v)} path="notifications.routineFailed" />
          </Row>
          <Row label={S.notifySounds}>
            <Toggle label={S.notifySounds} on={values.notifications.sounds} onChange={(v) => onChange("notifications.sounds", v)} path="notifications.sounds" />
          </Row>
          {/* These arrive with settings.list. Append them so a switch already
              under the pointer stays there while the environment answers. */}
          {values.phoneAlerts?.map(e => (
            <Row key={e.id} label={e.title} help={e.help}>
              <Toggle label={e.title} on={e.value} path={e.id} onChange={v => onChange(e.id, v)} />
            </Row>
          ))}
        </>
      );
    case "plugins":
      return (
        <>
          <Subhead title={S.plugins} help={S.pluginsDetail} />
          <ActivePickers points={props.oneAtATime} onPick={props.onPickActive} />
          {values.plugins.map((p) => (
            <div key={p.id} className="cl-settings__row cl-settings__plugin" role="group" aria-label={p.name} data-state={p.state} {...marks(props.item, p.id)}>
              <div className="cl-settings__text">
                <span className="cl-settings__label">
                  {p.name}
                  <span className="cl-settings__state" data-state={p.state}>
                    {S.pluginState[p.state]}
                  </span>
                </span>
                <span className="cl-settings__detail">{p.source}</span>
                {p.reason && <span className="cl-settings__detail cl-settings__reason">{p.reason}</span>}
                {p.oks && <span className="cl-settings__detail cl-settings__oks">{S.pluginOks(p.oks)}</span>}
              </div>
              {/* Not available in this build yet: the reason is its one line, nothing to open, read or switch. */}
              {!p.notYet && <div className="cl-settings__control">
                {props.onOpenPlugin && (
                  <button type="button" className="cl-settings__button" aria-label={S.pluginOpenFor(p.name)} onClick={() => props.onOpenPlugin?.(p.id)}>
                    {S.pluginOpen}
                  </button>
                )}
                {props.onOpenPluginLogs && (
                  <button type="button" className="cl-settings__button" aria-label={S.pluginLogsFor(p.name)} onClick={() => props.onOpenPluginLogs?.(p.id)}>
                    {S.pluginLogs}
                  </button>
                )}
                <Toggle label={p.name} on={p.enabled} onChange={(v) => onChange(`plugins.${p.id}.enabled`, v)} path={`plugins.${p.id}.enabled`} />
              </div>}
            </div>
          ))}
          {props.onOpenPluginManager && (
            <button type="button" className="cl-settings__button cl-settings__button--wide" onClick={props.onOpenPluginManager}>
              {S.pluginManager}
            </button>
          )}
        </>
      );
    case "keys":
      return <KeysPage props={props} />;
    case "tools":
      return <ToolsPage tools={props.tools} onSet={props.onSetTool} onSetAvailability={props.onSetAvailability} onTakeBack={props.onTakeBackRule} item={props.item} />;
    case "levels":
      return (
        <>
          {values.levels.map((l) => {
            const name = (id: string) => values.levelOptions.find((o) => o.id === id)?.label ?? id;
            const asked = l.requested && l.requested !== l.level ? l.requested : undefined;
            return (
              <Row stacked={props.onRequestLevel !== undefined} key={l.computer} label={l.computer} mark={marks(props.item, l.computer)} detail={[l.here ? S.thisDevice : "", asked ? S.levelAsked(name(asked)) : ""].filter(Boolean).join(" · ") || undefined}>
                {/* A pick only asks: the level that holds stays marked until the card is answered. Where a level can't be
                    changed (MOSS Code's window: the core takes a level only from MOSS), it is said, not drawn as a choice. */}
                {props.onRequestLevel ? (
                  <Choice list label={S.levelFor(l.computer)} value={l.level} options={values.levelOptions.map((o) => o.id)} labels={Object.fromEntries(values.levelOptions.map((o) => [o.id, o.label]))} requested={asked} onChange={(v) => props.onRequestLevel?.(l.computer, v)} />
                ) : (
                  <span className="cl-settings__level" data-level={l.level}>{name(l.level)}</span>
                )}
                {props.onWatchScreen && !l.here ? (
                  <button type="button" className="cl-settings__button" data-watch-screen disabled={!!l.screenUnavailable} aria-label={l.screenUnavailable ? `${l.computer} — ${l.screenUnavailable}` : S.watchScreenOf(l.computer)} onClick={() => props.onWatchScreen?.(l.computer)}>
                    {l.screenUnavailable ?? S.watchScreen}
                  </button>
                ) : null}
              </Row>
            );
          })}
        </>
      );
    case "devices":
      return (
        <>
          <h3 className="cl-settings__subhead">{S.devices}</h3>
          <p className="cl-settings__note">{S.devicesDetail}</p>
          {values.botsRun && <p className="cl-settings__note" role="status">{values.botsRun}</p>}
          {values.devices.map((d) => (
            <Row key={d.id} label={d.name} mark={marks(props.item, d.id)} detail={[S.kind[d.kind], ...(d.apps ?? []).map((app) => app === "moss" ? "MOSS" : "MOSS Code"), d.here ? S.thisDevice : "", d.main ? S.mainDevice : "", last(d), ...(d.keys ?? []).map((k) => S.keyWords(k.program, k.words))].filter(Boolean).join(" · ")}>
              {d.kind === "computer" && !d.main && props.onMakeMain && (
                <button type="button" className="cl-settings__button" aria-label={S.makeMain(d.name)} onClick={() => props.onMakeMain?.(d.id)}>
                  {S.makeMainLabel}
                </button>
              )}
              {!d.here && props.onRemoveDevice && (
                <button type="button" className="cl-settings__button" aria-label={S.remove(d.name)} onClick={() => props.onRemoveDevice?.(d.id)}>
                  {S.removeLabel}
                </button>
              )}
            </Row>
          ))}
          {(props.onPairBegin || props.onPairJoin) && <Pairing props={props} />}
          {props.onSetRelay && <Relay props={props} />}
          {props.screenCall ? <ScreenRow call={props.screenCall} /> : null}
          {props.attach ? <AttachRow entry={props.attach} {...(props.onSetAttach ? { onPick: props.onSetAttach } : {})} path="computers.mode" /> : null}
        </>
      );
    default:
      return (
        <div className="cl-settings__later">
          <p className="cl-settings__later-title">{S.later}</p>
        </div>
      );
  }
}

/** A section page that throws draws one plain line in its place, never an empty dialog; choosing another section draws afresh. */
class PageBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }
  override componentDidCatch(error: unknown): void {
    console.error("settings: a section page could not be drawn:", error instanceof Error ? (error.stack ?? error.message) : String(error));
  }
  override render(): ReactNode {
    return this.state.failed ? <p className="cl-settings__note" role="alert" data-page-failed>{S.pageFailed}</p> : this.props.children;
  }
}

export function SettingsModal(input: SettingsModalProps) {
  const { onSection, onClose, toolType } = input;
  // Follow links from before Tool type had its own page.
  const asked = input.section === "devices" && input.item === "coding.toolType" && toolType ? "coding.toolType" : input.section;
  const props: SettingsModalProps = toolType ? { ...input, extraSections: [...(input.extraSections ?? []), {
    id: "coding.toolType", title: toolType.title, icon: <IconToolType />,
    index: toolType.choices.map(c => c.title),
    render: () => <AttachRow entry={toolType} onPick={input.onSetToolType} path="coding.toolType" />,
  }] } : input;
  // MOSS's own sections this app shows; an added section with a section's id is that section's page, listed in its place.
  const among = props.sections ?? SECTIONS.filter((s) => s !== "keys" || props.keysListed === true || props.onKeySave !== undefined || props.onKeyDialog !== undefined || props.onKeySignIn !== undefined);
  // The chosen section is kept by its id; one this app does not list (yet) shows the first section meanwhile, never an empty page.
  const section = (among as readonly string[]).includes(asked) || (props.extraSections ?? []).some((x) => x.id === asked) ? asked : (among[0] ?? asked);
  const [editing, setEditing] = useState(false);
  const [query, setQuery] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const page = useRef<HTMLElement>(null);
  const editor = useRef<HTMLDivElement>(null);
  const wasEditing = useRef(false);
  useEffect(() => {
    if (editing) editor.current?.querySelector("button")?.focus();
    else if (wasEditing.current) page.current?.querySelector<HTMLButtonElement>('[data-item="appearance.shard"] button.cl-settings__button')?.focus();
    else search.current?.focus();
    wasEditing.current = editing;
  }, [editing]);
  // The marked row is brought into view once per section and item; its rows may arrive after the page, so this looks
  // again on each render until the row is there.
  const shownItem = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (props.item === undefined) {
      shownItem.current = undefined;
      return;
    }
    const key = `${section}\n${props.item}`;
    if (shownItem.current === key) return;
    const row = [...(page.current?.querySelectorAll<HTMLElement>("[data-item]") ?? [])].find((el) => el.dataset.item === props.item);
    if (!row) return;
    shownItem.current = key;
    row.scrollIntoView?.({ block: "center" });
  });
  const q = query.trim().toLowerCase();
  const extras = new Map(props.extraSections?.map(x => [x.id, x]));
  const all: SettingsTab[] = [];
  const add = (tab: SettingsTab, group: string, index: string[]) => {
    if (!q || [group, tab.title, ...index].some(word => word.toLowerCase().includes(q))) all.push({ ...tab, group });
  };
  for (const id of among) {
    const Icon = SECTION_ICONS[id];
    const replacement = extras.get(id);
    add({ id, title: S.section[id], icon: <Icon /> }, id === "levels" && props.app === "moss" ? groups.privacy : sectionGroup[id],
      replacement ? replacement.index ?? [] : INDEX[id]);
    extras.delete(id);
  }
  for (const { id, title, icon, index } of extras.values()) {
    const group = id === "menu-bar" ? groups.app : id === "archived" ? groups.privacy : id === "coding.toolType" ? groups.coding : groups.extensions;
    add({ id, title, icon: icon ?? (id === "menu-bar" ? <IconMenuBar /> : <IconPlugin section={id} />) }, group, index ?? []);
  }
  const tabs = Object.values(groups).flatMap(group => all.filter(tab => tab.group === group));
  const title = (SECTIONS as readonly string[]).includes(section) ? S.section[section as SettingsSection] : (extras.get(section)?.title ?? "");
  // Keep the pairing page in its original capability-bearing frame. Only the
  // guide's entry omits the Settings navigation. Cards still render above it.
  if (section === "devices" && props.item === "setup-join" && props.onPairJoin) {
    return <section className="cl-settings cl-settings__join" role="dialog" aria-modal="true" aria-label="Join your environments">
      {props.cards}
      <SessionShard size={70} mood={props.pairing?.joining ? "working" : "idle"} />
      <Pairing props={props} />
      {props.failure && <p role="alert">{props.failure}</p>}
      <div className="cl-settings__control">
        {!props.pairing && <button type="button" className="cl-settings__button" onClick={onClose}>Skip for now</button>}
        {props.onOpenSetup && (!props.pairing || props.pairing.ended !== undefined) &&
          <button type="button" className="cl-settings__button" onClick={props.onOpenSetup}>
            Set up separately
          </button>}
      </div>
    </section>;
  }
  if (editing && props.shard) {
    const { value, save } = props.shard;
    return <div ref={editor} className="cl-settings" role="dialog" aria-modal="true" aria-label="Your shard"
      style={{ overflow: "auto", padding: 24 }} onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          if (!e.currentTarget.querySelector("fieldset:disabled")) setEditing(false);
        }
      }}>
      {props.cards}
      <small>Settings　 /　 MOSS Code</small>
      <ShardCreator value={value} onCancel={() => setEditing(false)} onSave={async (design) => {
        await save(design);
        setEditing(false);
      }} />
    </div>;
  }
  return (
    <SettingsFrame
      title={S.title}
      closeLabel={S.close}
      backLabel={S.backToApp}
      onClose={onClose}
      above={props.cards}
      navLabel={S.sections}
      navTop={
        <label className="cl-settings__search">
          <IconSearch />
          <input ref={search} className="cl-settings__search-input" type="search" placeholder={S.search} aria-label={S.search} value={query} onChange={(e) => setQuery(e.target.value)} />
        </label>
      }
      tabs={tabs}
      current={section}
      onPick={onSection}
      empty={<p className="cl-settings__note">{S.noMatch}</p>}
      pageLabel={title}
      pageRef={page}
      pageTitle={
        <>
          {title}
          {/* A page that is one list (Approval level, Keys and sign-ins) has its question mark on its title, not on a second heading of the same words. */}
          {section === "levels" ? <HelpMark text={props.onRequestLevel ? S.levelsDetail : S.levelsDetailFixed} /> : section === "keys" ? <HelpMark text={S.keysHelp} /> : null}
        </>
      }
    >
      {props.failure !== undefined && <p role="alert" className="cl-settings__failure">{props.failure}</p>}
      <Saves.Provider value={props.saves ?? { busy: new Set(), failed: new Set() }}>
        <PageBoundary key={section}>
          <Page props={{ ...props, section, onEditShard: () => setEditing(true) }} />
        </PageBoundary>
      </Saves.Provider>
    </SettingsFrame>
  );
}
