import { windowText } from "./window-text";
import { windowLanguage } from "@waifucave/moss-plugin-sdk/ui";
// The settings window: a dialog over the app, with a searchable list of sections on the left and the
// chosen section's page of settings on the right. The sections are MOSS's own (spec §5.8, §12): the
// account and devices, appearance and notifications, plugins with their states, OKs and logs, and each
// computer's level. Pages with nothing to set yet say so. It fills the shell's `settings.section` spot
// with its own sections; a plugin adds one there.
import { FadingText, HelpMark, SessionShard, ShardCreator, ShardProvider } from "@waifucave/moss-plugin-sdk/ui";
import { hasToolGroups, PermissionChoice, TOOL_WORDS, ToolGroups } from "@waifucave/moss-plugin-sdk/tool-groups";
import { Component, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { AccountControls } from "./account";
import { IconCheck, IconChevron, IconMenuBar, IconPlugin, IconSearch, IconToolType, IconVoice, SECTION_ICONS } from "./icons";
import { AppsPage, EntryRows, OwnRow, ownEntry, EnvironmentPage, environmentEntries, hasPluginPage, ownEnvironment, PluginPage, PluginRows, PrivateFilesPage, SavedSecrets, SubPage } from "./list";
import { placeOf } from "./places";
import { SettingsFrame, type SettingsTab } from "./SettingsFrame";
import { OpenSourceRow } from "./OpenSource";
import { unsaved, usePressBeside } from "./unsaved";
import { PAIR_APPS, pairingQrText, type PairApp } from "./pair-link";
import { qrEncode, qrPath } from "./qr";
import type { SetUpService } from "./door";
import { Choice, marks, moveAmong, Row, Saves, Subhead, Toggle } from "./rows";
import { SandboxRow } from "./SandboxRow";
import { TerminalRow } from "./TerminalRow";
import { VersionRow } from "./VersionRow";
import { CodingPage } from "./CodingPage";
import { ScreenRow } from "./ScreenRow";
import { S } from "./strings";
import type { KeyRow, OneAtATimeView, RelayChoice, SettingsDevice, SettingsModalProps, SettingsPlugin, SettingsSection, ToolAvailability, ToolsView } from "./types";

export const SECTIONS: readonly SettingsSection[] = ["account", "keys", "models", "devices", "appearance", "notifications", "coding", "plugins", "tools", "opensky", "privacy", "telemetry", "levels"];

const groups = S.groups;
const sectionGroup: Record<SettingsSection, string> = {
  get account() { return groups.account; }, get keys() { return groups.account; }, get models() { return groups.account; }, get appearance() { return groups.app; }, get notifications() { return groups.app; },
  get devices() { return groups.integrations; }, get plugins() { return groups.integrations; }, get coding() { return groups.coding; }, get tools() { return groups.coding; }, get opensky() { return groups.integrations; }, get telemetry() { return groups.privacy; }, get privacy() { return groups.privacy; }, get levels() { return groups.coding; },
};

/** The settings each page holds, for the search box. */
export const INDEX: Record<SettingsSection, string[]> = {
  get account() { return [S.main, S.setupGuide, S.sandbox, S.terminal, "CLI", S.version, S.settingsFile, S.signOut, S.deleteAccount, S.eraseEverything]; },
  get keys() { return [S.keysAdd, S.keysFind, "key", "sign in", S.secrets]; },
  get models() { return ["Default model"]; },
  get devices() { return [S.devices, S.relayTitle, S.rename, S.pairTitle, S.screen, "attach", "environments"]; },
  get appearance() { return [S.shard, S.theme, S.themePlugin, S.textSize, S.language]; },
  get telemetry() { return ["reporting", "startup", "failures", "speed"]; },
  get privacy() { return [S.privacyPlace, "read", "block"]; },
  get notifications() { return [S.notifyNeedsYou, S.notifyAgentDone, S.notifySounds]; },
  get coding() { return [S.codingProjects, S.codingNotes, S.takeOver, "MOSS.md", "AGENTS.md", "CLAUDE.md", "worktree"]; },
  get plugins() { return [S.plugins, S.pluginManager, S.pluginLogs]; },
  get tools() { return [S.toolsTitle, TOOL_WORDS.allow, TOOL_WORDS.deny, TOOL_WORDS.readOnly, "connectors"]; },
  get opensky() { return ["computer use", "apps", "mouse and keyboard"]; },
  get levels() { return [S.levels]; },
};

export function sectionsMatching(query: string, among: readonly SettingsSection[] = SECTIONS): SettingsSection[] {
  const q = query.trim().toLowerCase();
  if (q.length === 0) return [...among];
  return among.filter((s) => S.section[s].toLowerCase().includes(q) || INDEX[s].some((label) => label.toLowerCase().includes(q)));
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

const AVAILABILITIES = ["off", "on-demand", "always"] as const;
const AVAILABILITY_LABEL: Record<ToolAvailability, string> = { get off() { return S.toolOff; }, get "on-demand"() { return S.toolOnDemand; }, get always() { return S.toolAlways; } };
/** What a plugin's declaration gives with nothing chosen (spec §6.7): a preloaded tool is always on, the rest on demand. */
const declaredAvailability = (declared: "preload" | "on-demand" | undefined): ToolAvailability | undefined => (declared === undefined ? undefined : declared === "preload" ? "always" : "on-demand");

/** The tool setting's control: off, on demand or always on, the plugin's own default marked. Its own words, apart from the
 *  permission's: "Off" hides a tool, "Always block" refuses a call to one that is offered. */
function Availability({ label, value, mixed, fallback, onPick }: { label: string; value: ToolAvailability | undefined; mixed?: boolean; fallback?: ToolAvailability | undefined; onPick?: (v: ToolAvailability) => void }) {
  return (
    <span className="cl-tools__choice" role="radiogroup" aria-label={label} data-mixed={mixed ? "" : undefined}>
      {AVAILABILITIES.map((v) => (
        <button key={v} type="button" role="radio" aria-checked={value === v} data-value={v} {...(fallback === v ? { "data-default": "", title: S.toolDefaultMark } : {})} disabled={!onPick} onClick={() => onPick?.(v)}>
          {AVAILABILITY_LABEL[v]}{fallback === v ? S.toolDefaultSuffix : ""}
        </button>
      ))}
    </span>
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
  // Each plugin is one row; its tools open under it (a place that names a plugin opens it).
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set(item !== undefined ? [item] : []));
  if (tools === undefined) return <p className="cl-settings__note">{S.toolsLoading}</p>;
  const flip = (id: string): void => setOpen((o) => { const n = new Set(o); if (!n.delete(id)) n.add(id); return n; });
  return (
    <>
      <Subhead title={S.toolsTitle} help={[S.toolsDetail, S.toolsReadsDetail, S.toolsConnectorDetail, S.toolsAlwaysDetail, tools.plugins.some((p) => p.tools.some((t) => t.availability !== undefined)) ? S.toolsOfferedDetail : ""].filter(Boolean).join(" ")} />
      <p className="cl-settings__note">{S.toolsWarn}</p>
      {tools.plugins.length === 0 && <p className="cl-settings__note">{S.toolsNone}</p>}
      {tools.plugins.map((p) => {
        const every = p.tools.every((t) => t.permission === p.tools[0]!.permission) ? p.tools[0]!.permission : undefined;
        const offered = p.tools.every((t) => t.availability !== undefined);
        const everyOffered = offered && p.tools.every((t) => t.availability === p.tools[0]!.availability) ? p.tools[0]!.availability : undefined;
        const shown = open.has(p.pluginId);
        const fresh = p.tools.some((t) => t.isNew);
        return (
          <section key={p.server} className="cl-settings__tool-group" aria-label={p.name} data-item={p.pluginId} {...(item === p.pluginId ? { "data-marked": true } : {})}>
            <Row label={p.name} {...(fresh ? { detail: S.toolsNew } : {})}>
              <PermissionChoice label={S.toolsAllFor(p.name)} value={every} onPick={onSet && ((v) => onSet(p.server, undefined, v))} />
              <button type="button" className="cl-settings__fold" aria-expanded={shown} aria-label={S.toolsEachFor(p.name)} title={S.toolsEach} onClick={() => flip(p.pluginId)}><IconChevron /></button>
            </Row>
            {shown ? (
              <div className="cl-settings__folded">
                {offered && (
                  <Row label={S.toolOffered} detail={S.toolsAll}>
                    <Availability label={S.toolsAllOfferedFor(p.name)} value={everyOffered} mixed={everyOffered === undefined} {...(onSetAvailability ? { onPick: (v: ToolAvailability) => onSetAvailability(p.server, undefined, v) } : {})} />
                  </Row>
                )}
                <ToolGroups
                  name={p.name} tools={p.tools} unmarked={p.unmarked}
                  onSet={onSet && ((names, v) => onSet(p.server, names.length === 1 ? names[0] : names, v))}
                  onTakeBack={onTakeBack && ((tool, bot) => onTakeBack(p.server, tool, bot))}
                  mark={(g) => (p.tools.find((t) => t.name === g.name)?.availability === "on-demand" ? <HelpMark text={S.toolOnDemandRunning} /> : null)}
                  before={(g) => {
                    const t = p.tools.find((x) => x.name === g.name);
                    return t?.availability === undefined ? null : (
                      <Availability label={S.toolOfferedFor(t.name)} value={t.availability} fallback={declaredAvailability(t.declared)} {...(onSetAvailability ? { onPick: (v: ToolAvailability) => onSetAvailability(p.server, t.name, v) } : {})} />
                    );
                  }}
                />
              </div>
            ) : null}
          </section>
        );
      })}
    </>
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

const clock = (ms: number): string => new Date(ms).toLocaleTimeString(windowLanguage(), { hour: "2-digit", minute: "2-digit" });

/** Pairing a device without an account (§8.1): show a code here (and a picture of it for a phone), or enter the other device's. The
 *  joining screen shows the words to compare with the host's sealed card. */
export function CopyPairingText({ text }: { text: string }) {
  const [result, setResult] = useState<"copied" | "failed">();
  useEffect(() => { setResult(undefined); }, [text]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setResult("copied");
    } catch { setResult("failed"); }
  };
  return <>
    <button type="button" className="cl-settings__button" data-pair-copy onClick={() => void copy()}>{S.copyPairingText}</button>
    {result && <span role="status">{result === "copied" ? S.pairCopied : S.pairCopyFailed}</span>}
  </>;
}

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
      {joining ? <h3 className="cl-settings__subhead">{windowText("moss.settings.ui.joinYourEnvironments")}</h3> : <Subhead title={S.pairTitle} help={S.pairDetail} />}
      {joining && <p className="cl-settings__note">{windowText("moss.settings.ui.botsEligibleKeysAndSupportedSignIns")}</p>}
      {!p ? (
        <>
          {joining && <p className="cl-settings__note">{windowText("moss.settings.ui.enterTheCodeFromDevicesOnYour")}</p>}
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
                <input type="password" {...unsaved(code !== "")} autoComplete="off" maxLength={4096} className="cl-settings__input" aria-label={S.pairJoinLabel} placeholder={S.pairJoinLabel} value={code} onChange={(e) => setCode(e.target.value)} />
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
                    <div className="cl-settings__pair-text">
                      <div className="cl-settings__control"><span>{S.pairTextNote}</span><CopyPairingText text={p.qr} /></div>
                      <p className="cl-settings__pair-qrtext">{p.qr}</p>
                    </div>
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

const last = (d: SettingsDevice): string => (d.online || d.here ? S.online : d.lastSeen !== undefined ? S.lastSeen(new Date(d.lastSeen).toLocaleString(windowLanguage(), { dateStyle: "medium", timeStyle: "short" })) : S.neverSeen);

/** Which relay the links use (§8.3): n0's public relays (the default), a server of the person's own, or none; kept by the engine at the
 *  press. A server of one's own is kept once its address is. */
export function Relay({ held, onSet }: { held: RelayChoice | undefined; onSet: (choice: RelayChoice) => void }) {
  const [mode, setMode] = useState<RelayChoice["mode"]>(held?.mode ?? "n0");
  const [url, setUrl] = useState(held?.url ?? "");
  // What the engine holds is what the control shows: read again, or changed from elsewhere.
  useEffect(() => {
    if (held === undefined) return;
    setMode(held.mode);
    setUrl(held.url ?? "");
  }, [held]);
  const valid = /^https:\/\/[^\s/@]+/i.test(url.trim());
  const kept = held?.mode === "custom" && held.url === url.trim();
  const choose = (m: RelayChoice["mode"]): void => {
    setMode(m);
    if (m !== "custom") onSet({ mode: m });
    else if (held?.url !== undefined) onSet({ mode: m, url: held.url });
  };
  return (
    <>
      <Row label={S.relayTitle} help={S.relayDetail} mark={marks(undefined, "links.relay")}>
        <Choice label={S.relayTitle} value={mode} options={["n0", "custom", "off"] as const} labels={{ n0: S.relayN0, custom: S.relayCustom, off: S.relayOff }} disabled={held === undefined} onChange={choose} />
      </Row>
      {mode === "custom" ? (
        <form className="cl-settings__add" data-relay-custom onSubmit={(e) => { e.preventDefault(); if (valid && !kept) onSet({ mode: "custom", url: url.trim() }); }}>
          <input className="cl-settings__input" type="url" {...unsaved(!kept && url.trim() !== "")} aria-label={S.relayCustomLabel} placeholder="https://relay.example.com" value={url} onChange={(e) => setUrl(e.target.value)} />
          {kept ? null : <button type="submit" className="cl-settings__button" disabled={!valid}>{S.save}</button>}
          {!valid && url.trim() !== "" ? <span className="cl-settings__reason" role="alert">{S.relayInvalid}</span> : null}
        </form>
      ) : null}
    </>
  );
}

/** A device's name, changed in its place: Enter or Save keeps it. */
export function RenameField({ name, onKeep, onCancel }: { name: string; onKeep: (name: string) => void; onCancel: () => void }) {
  const [draft, setDraft] = useState(name);
  const ready = draft.trim() !== "";
  return (
    <form className="cl-settings__control" onSubmit={(e) => { e.preventDefault(); if (!ready) return; if (draft.trim() !== name) onKeep(draft.trim()); else onCancel(); }} onKeyDown={(e) => { if (e.key === "Escape" && !e.nativeEvent.isComposing && e.keyCode !== 229) { e.stopPropagation(); onCancel(); } }}>
      <input className="cl-settings__input" autoFocus {...unsaved(draft !== name)} aria-label={S.renameFor(name)} maxLength={63} value={draft} spellCheck={false} autoComplete="off" onChange={(e) => setDraft(e.target.value)} />
      <button type="submit" className="cl-settings__button" disabled={!ready}>{S.save}</button>
      <button type="button" className="cl-settings__button" onClick={onCancel}>{S.cancel}</button>
    </form>
  );
}

function DevicesPage({ props }: { props: SettingsModalProps }) {
  const { values, door } = props;
  const app = props.app ?? "code";
  const [opened, setOpened] = useState<string | undefined>(undefined);
  const [renaming, setRenaming] = useState<string | undefined>(undefined);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [passing, setPassing] = useState(false);
  /** The device that is about to leave or be removed, and which files that would put out of reach. */
  const [asking, setAsking] = useState<{ id: string; files: string } | undefined>(undefined);
  const env = door?.environments.find((e) => e.computer === opened && !e.self);
  if (env !== undefined && door !== undefined) return <EnvironmentPage env={env} door={door} app={app} onBack={() => setOpened(undefined)} />;
  const rename = (d: SettingsDevice, name: string): void => {
    setRenaming(undefined);
    void door?.renameDevice(d.id, name).then((note) => setNotes((n) => ({ ...n, [d.id]: note ?? "" })), () => setNotes((n) => ({ ...n, [d.id]: S.choiceFailed(S.rename) })));
  };
  // Listed here, but not one of the person's devices as this environment has them now.
  const apart = (d: SettingsDevice): boolean => d.removedHere === true || d.unconfirmed === true;
  // What a row offers: the main environment hands that role on, from any of them; this one leaves; any other device is removed.
  const others = values.devices.filter((x) => x.kind === "computer" && !x.main && !apart(x));
  const main = values.devices.find((x) => x.main);
  const act = (d: SettingsDevice): void => { if (d.here) props.onLeave?.(); else props.onRemoveDevice?.(d.id); };
  const filesOutOfReach = (d: SettingsDevice): string | undefined => {
    if (d.main) return typeof d.only === "number" && d.only > 0 ? S.filesLeaveMain(d.only) : undefined;
    if (d.copying !== undefined && d.copying.files > 0) return d.here ? S.filesLeave(d.copying.files, d.copying.to) : S.filesRemoved(d.copying.files, d.name, d.copying.to);
    return !d.here && d.kind === "computer" && !d.online && main?.only !== undefined ? S.filesRemovedOff(d.name, main.name) : undefined;
  };
  // Asked first only when files are at stake; the card comes after it as ever.
  const press = (d: SettingsDevice): void => { const files = filesOutOfReach(d); if (files === undefined) act(d); else setAsking({ id: d.id, files }); };
  // Two phones of one name are told apart by when each was paired.
  const twin = (d: SettingsDevice): boolean => d.kind === "phone" && values.devices.some((x) => x !== d && x.kind === "phone" && !apart(x) && x.name === d.name);
  const devices = [...values.devices].sort((a, b) => Number(apart(a)) - Number(apart(b)));
  return (
    <>
      <Subhead title={S.devices} help={S.devicesDetail} />
      {values.botsRun && <p className="cl-settings__note" role="status">{values.botsRun}</p>}
      {devices.map((d) => {
        if (d.unconfirmed) {
          return (
            <Row key={d.id} label={d.name} mark={marks(props.item, d.id)} detail={[S.kind[d.kind], S.unconfirmed].join(" · ")}>
              {props.onPairBegin && <button type="button" className="cl-settings__button" aria-label={S.pairAgainFor(d.name)} onClick={props.onPairBegin}>{S.pairAgain}</button>}
              {props.onRemoveDevice && <button type="button" className="cl-settings__button" aria-label={S.remove(d.name)} onClick={() => props.onRemoveDevice?.(d.id)}>{S.removeLabel}</button>}
            </Row>
          );
        }
        if (d.removedHere) {
          return (
            <Row key={d.id} label={d.name} mark={marks(props.item, d.id)} detail={[S.kind[d.kind], S.removedHere].join(" · ")}>
              {props.onAddBack && <button type="button" className="cl-settings__button" aria-label={S.addBackFor(d.name)} onClick={() => props.onAddBack?.(d.id)}>{S.addBack}</button>}
            </Row>
          );
        }
        const other = door?.environments.find((e) => e.computer === d.name && !e.self);
        return (
          <Row key={d.id} label={d.name} mark={marks(props.item, d.id)} detail={d.main && passing ? [S.transferMainTo, d.only === undefined || d.only === 0 ? "" : S.filesHandedOn(d.only, d.name)].filter(Boolean).join(" ") : asking?.id === d.id ? asking.files : [S.kind[d.kind], ...(d.apps ?? []).map((a) => a === "moss" ? "MOSS" : "MOSS Code"), d.here ? S.thisDevice : "", d.main ? S.mainDevice : "", twin(d) && d.since !== undefined ? S.pairedOn(new Date(d.since).toLocaleString(windowLanguage(), { dateStyle: "medium", timeStyle: "short" })) : "", last(d), ...(d.keys ?? []).map((k) => S.keyWords(k.program, k.words)), d.copying === undefined ? "" : S.copying(d.copying), notes[d.id] ?? ""].filter(Boolean).join(" · ")}>
            {renaming === d.id ? <RenameField name={d.name} onKeep={(name) => rename(d, name)} onCancel={() => setRenaming(undefined)} /> : d.main && passing ? (
              <span className="cl-settings__control" role="group" aria-label={S.transferMainTo} onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); setPassing(false); } }}>
                {others.map((x, i) => (
                  <button key={x.id} type="button" className="cl-settings__button" autoFocus={i === 0} disabled={!x.online && !x.here} aria-label={S.makeMain(x.name)} onClick={() => { setPassing(false); props.onMakeMain?.(x.id); }}>
                    {x.name}
                  </button>
                ))}
                <button type="button" className="cl-settings__button" onClick={() => setPassing(false)}>{S.cancel}</button>
              </span>
            ) : asking?.id === d.id ? (
              <span className="cl-settings__control" role="group" aria-label={asking.files} onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); setAsking(undefined); } }}>
                <button type="button" className="cl-settings__button" autoFocus aria-label={d.here ? S.leaveLabel : S.remove(d.name)} onClick={() => { setAsking(undefined); act(d); }}>{d.here ? S.leave : S.removeLabel}</button>
                <button type="button" className="cl-settings__button" onClick={() => setAsking(undefined)}>{S.cancel}</button>
              </span>
            ) : (
              <>
                {other !== undefined && environmentEntries(other, app).length > 0 && (
                  <button type="button" className="cl-settings__button" aria-label={S.environmentSettingsFor(d.name)} onClick={() => setOpened(d.name)}>
                    {S.environmentSettings}
                  </button>
                )}
                {door !== undefined && (
                  <button type="button" className="cl-settings__button" aria-label={S.renameFor(d.name)} onClick={() => setRenaming(d.id)}>
                    {S.rename}
                  </button>
                )}
                {d.main && others.length > 0 && props.onMakeMain && (
                  <button type="button" className="cl-settings__button" onClick={() => setPassing(true)}>
                    {S.transferMain}
                  </button>
                )}
                {d.here && !(d.main && others.length > 0) && values.devices.some((x) => !x.here && !apart(x)) && props.onLeave && (
                  <button type="button" className="cl-settings__button" aria-label={S.leaveLabel} onClick={() => press(d)}>
                    {S.leave}
                  </button>
                )}
                {!d.here && !d.main && props.onRemoveDevice && (
                  <button type="button" className="cl-settings__button" aria-label={S.remove(d.name)} onClick={() => press(d)}>
                    {S.removeLabel}
                  </button>
                )}
              </>
            )}
          </Row>
        );
      })}
      {props.pairSlot ?? ((props.onPairBegin || props.onPairJoin) && <Pairing props={props} />)}
      <Subhead title={S.connections} />
      {props.onSetRelay && <Relay held={props.relay} onSet={props.onSetRelay} />}
      {props.attach ? <AttachRow entry={props.attach} {...(props.onSetAttach ? { onPick: props.onSetAttach } : {})} path="computers.mode" /> : null}
      {props.screenCall ? <ScreenRow call={props.screenCall} /> : null}
      {props.devicesSlot}
    </>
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

/** Where one provider's key is typed: Enter or Save hands it on, Escape or Cancel puts it away. MOSS's Voice page has the same one. */
export function KeyField({ name, onSave, onCancel }: { name: string; onSave: (key: string) => void; onCancel: () => void }) {
  const [draft, setDraft] = useState("");
  const send = () => { const key = draft.trim(); setDraft(""); onSave(key); };
  return (
    <>
      <input
        className="cl-settings__input" type="password" {...unsaved(draft !== "")} placeholder={S.keysPaste} aria-label={S.keysKeyFor(name)} value={draft} autoFocus autoComplete="off" spellCheck={false} data-key-field
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); if (draft.trim() !== "") send(); } if (e.key === "Escape") { e.stopPropagation(); setDraft(""); onCancel(); } }}
      />
      <button type="button" className="cl-settings__button" disabled={draft.trim() === ""} onClick={send}>{S.keysSave}</button>
      <button type="button" className="cl-settings__button" onClick={() => { setDraft(""); onCancel(); }}>{S.keysCancel}</button>
    </>
  );
}

/** One provider: its name and state, and its one control (a key's field opens in place; a browser sign-in starts from its button). */
function KeyRowView({ row, props, item }: { row: KeyRow; props: SettingsModalProps; item: string | undefined }) {
  const [editing, setEditing] = useState(false);
  const [note, setNote] = useState<string | undefined>(undefined);
  /** The account's sign-in was asked for from this row: what it says stands here. */
  const [asked, setAsked] = useState(false);
  const accountNote = asked ? props.account?.note : undefined;
  const say = (p: Promise<string | undefined> | undefined) => void p?.then((n) => setNote(n), () => setNote(S.choiceFailed(row.name)));
  const askKey = row.method === "api-key" && editing;
  return (
    <div className="cl-settings__row cl-settings__key" role="group" aria-label={row.name} data-key-row={row.id} data-connected={row.connected || undefined} data-method={row.method} {...marks(item, row.id)}>
      <div className="cl-settings__text">
        <span className="cl-settings__label">
          {row.name}
          {row.byAccount !== undefined ? <HelpMark text={S.keysByAccountHelp} /> : null}
          {row.connected ? <span className="cl-settings__state" data-state="running">{row.status}</span> : null}
        </span>
        {row.lines}
        {row.byAccount !== undefined ? <span className="cl-settings__detail" data-key-by-account>{S.keysByAccount}</span> : null}
        {row.byAccount?.waiting === true ? <span className="cl-settings__detail" role="status">{S.finishSigningIn}</span> : null}
        {row.byAccount?.why !== undefined && note === undefined && accountNote === undefined ? <span className="cl-settings__detail" role="status">{row.byAccount.why}</span> : null}
        {accountNote !== undefined && row.byAccount !== undefined ? <span className="cl-settings__detail" role="status">{accountNote}</span> : null}
        {note !== undefined ? <span className="cl-settings__detail" role="status">{note}</span> : null}
      </div>
      <div className="cl-settings__control">
        {askKey ? (
          <KeyField name={row.name} onCancel={() => setEditing(false)} onSave={(key) => { if (!props.onKeySave) return; setEditing(false); say(props.onKeySave(row.id, key)); }} />
        ) : row.method === "api-key" ? (<>
          {row.saved !== undefined ? <button type="button" className="cl-settings__button" data-key-use="saved" onClick={() => say(props.onKeySignIn?.(row.saved!))}>{S.keysUseSaved}</button> : null}
          <button type="button" className="cl-settings__button" data-key-edit onClick={() => { setNote(undefined); if (props.onKeyDialog) say(props.onKeyDialog(row.id)); else setEditing(true); }}>{row.connected ? S.keysReplace : S.keysAddKey}</button>
        </>        ) : row.byAccount?.signedIn === true ? (
          <button type="button" className="cl-settings__button" data-key-use onClick={() => say(props.onKeySignIn?.(row.id))}>{S.keysUse(row.name)}</button>
        ) : row.byAccount !== undefined ? (
          (["discord", "google"] as const).map((by) => (
            <button key={by} type="button" className="cl-settings__button" data-key-use={by} disabled={props.account === undefined || props.account.busy} onClick={() => { setNote(undefined); setAsked(true); props.account?.onSignIn(by, row.id); }}>
              {by === "discord" ? S.signInWithDiscord : S.signInWithGoogle}
            </button>
          ))
        ) : row.method !== "core" && !row.connected ? (
          <button type="button" className="cl-settings__button" data-key-sign-in onClick={() => say(props.onKeySignIn?.(row.id))}>{S.keysSignIn}</button>
        ) : null}
        {row.connected && !askKey ? (
          <button type="button" className="cl-settings__button" data-key-remove onClick={() => say(props.onKeyRemove?.(row.id))}>{row.method === "api-key" ? S.keysRemove : row.method === "core" ? S.keysTurnOff : S.keysSignOut}</button>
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
  // MOSS's own first, as in the setup guide; the others by name.
  const rest = rows.filter((r) => !r.connected).sort((a, b) => Number(b.byAccount !== undefined) - Number(a.byAccount !== undefined) || a.name.localeCompare(b.name));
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

/** The phone's switches: the kinds first, then one per bot or session, folded (there are many). */
function PhoneAlerts({ rows, setUp, onChange }: { rows: NonNullable<SettingsModalProps["values"]["phoneAlerts"]>; /** Phones still need a step of their own: said behind the first switch's question mark. */ setUp: ReturnType<typeof ownEntry>; onChange: SettingsModalProps["onChange"] }) {
  const [open, setOpen] = useState(false);
  if (rows.length === 0) return null;
  const each = (id: string): boolean => id.startsWith("push.session.") || id.startsWith("push.bot.");
  const row = (e: (typeof rows)[number]) => {
    // The heading says it is the phone's: a bot's row is its name, in either language.
    const [before, after] = windowText("moss.settings.said.phoneAlertsForName", { name: "\n" }).split("\n") as [string, string];
    const whole = e.title.startsWith(before) && e.title.endsWith(after) ? e.title.slice(before.length, e.title.length - after.length) : e.title;
    const label = whole.replace(/ on your phone$/, "");
    const help = e.id === "push.enabled" && setUp !== undefined ? `${setUp.title}. ${String(setUp.value ?? "")}`.trim() : e.help;
    return (
      <Row key={e.id} label={label} {...(help ? { help } : {})} mark={marks(undefined, e.id)}>
        <Toggle label={e.title} on={e.value} path={e.id} onChange={(v) => onChange(e.id as `push.${string}`, v)} />
      </Row>
    );
  };
  const many = rows.filter((e) => each(e.id));
  const title = many.some((e) => e.id.startsWith("push.bot.")) ? S.notifyPerBot : S.notifyPerSession;
  return (
    <>
      <Subhead title={S.notifyPhone} />
      {rows.filter((e) => !each(e.id)).map(row)}
      {many.length > 0 ? <Fold title={title} count={many.length} open={open} onOpen={setOpen}>{many.map(row)}</Fold> : null}
    </>
  );
}

/** Many rows of one kind behind one: its name and how many, opening in place. */
function Fold({ title, count, open, onOpen, children }: { title: string; count: number; open: boolean; onOpen: (open: boolean) => void; children: ReactNode }) {
  return (
    <>
      <button type="button" className="cl-settings__row cl-settings__fold-row" aria-expanded={open} onClick={() => onOpen(!open)}>
        <span className="cl-settings__text"><span className="cl-settings__label">{title}</span></span>
        <span className="cl-settings__value">{count}</span>
        <IconChevron />
      </button>
      {open ? <div className="cl-settings__folded">{children}</div> : null}
    </>
  );
}

function PluginsPage({ props }: { props: SettingsModalProps }) {
  const { values, onChange, door } = props;
  const app = props.app ?? "code";
  // A place that names a plugin marks its row; one of its fields opens its page.
  const field = props.item !== undefined && props.item.startsWith("plugin:") ? /^plugin:(.+?)\./.exec(props.item)?.[1] : undefined;
  const [opened, setOpened] = useState<string | undefined>(field);
  useEffect(() => { if (field !== undefined) setOpened(field); }, [field]);
  const [providers, setProviders] = useState(false);
  const page = values.plugins.find((p) => p.id === opened);
  // The services set up once by hand stand first, each with its one next step.
  const [services, setServices] = useState<SetUpService[]>([]);
  useEffect(() => {
    let live = true;
    void door?.setUp?.services().then((r) => { if (live) setServices(r); }, () => undefined);
    return () => { live = false; };
  }, [door, opened]);
  const byHand = services.flatMap((s) => { const p = values.plugins.find((x) => x.id === s.plugin); return p === undefined ? [] : [{ s, p }]; });
  if (page !== undefined && door !== undefined && ownEnvironment(door) !== undefined) return <PluginPage plugin={page} door={door} app={app} item={props.item} tools={props.tools} onSetTool={props.onSetTool} onTakeBackRule={props.onTakeBackRule} onBack={() => setOpened(undefined)} />;
  const row = (p: SettingsPlugin) => (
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
        {(hasPluginPage(door, app, p) || (door !== undefined && hasToolGroups(props.tools, p.id))) && (
          <button type="button" className="cl-settings__button" aria-label={S.pluginSettingsFor(p.name)} data-plugin-settings={p.id} onClick={() => setOpened(p.id)}>
            {S.pluginSettings}
          </button>
        )}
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
  );
  const many = values.plugins.filter((p) => p.provider);
  return (
    <>
      {byHand.length > 0 ? <Subhead title={S.setUpOnce} /> : null}
      {byHand.map(({ s, p }) => (
        <Row key={p.id} label={s.name} detail={s.about} mark={marks(props.item, p.id)} icon={s.picture !== undefined ? <img className="cl-settings__app" alt="" src={`data:image/png;base64,${s.picture}`} /> : <span className="cl-settings__app" data-tile aria-hidden="true">{s.name.charAt(0)}</span>}>
          <button type="button" className="cl-settings__button" aria-label={p.enabled ? S.pluginSettingsFor(s.name) : S.setUpFor(s.name)} data-plugin-settings={p.id} onClick={() => setOpened(p.id)}>{p.enabled ? S.pluginSettings : S.setUp}</button>
        </Row>
      ))}
      <Subhead title={S.plugins} help={S.pluginsDetail} />
      <ActivePickers points={props.oneAtATime} onPick={props.onPickActive} />
      {values.plugins.filter((p) => !p.provider && !byHand.some((x) => x.p.id === p.id)).map(row)}
      {many.length > 0 ? <Fold title={S.pluginProviders} count={many.length} open={providers || many.some((p) => p.id === props.item)} onOpen={setProviders}>{many.map(row)}</Fold> : null}
      {props.onOpenPluginManager && (
        <button type="button" className="cl-settings__button cl-settings__button--wide" onClick={props.onOpenPluginManager}>
          {S.pluginManager}
        </button>
      )}
    </>
  );
}

/** One environment's level in MOSS Code's window: the one in force on a button, the others in a list that hangs from it. A pick only asks. */
function LevelRow({ level: l, options, asked, item, onPick, children }: { level: SettingsModalProps["values"]["levels"][number]; options: SettingsModalProps["values"]["levelOptions"]; asked: string | undefined; item: string | undefined; onPick: (level: string) => void; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const shut = useCallback(() => setOpen(false), []);
  usePressBeside(open, list, shut);
  useEffect(() => { if (open) list.current?.querySelector<HTMLElement>('[aria-checked="true"], button')?.focus(); }, [open]);
  const name = (id: string): string => options.find((o) => o.id === id)?.label ?? id;
  const close = (): void => { setOpen(false); button.current?.focus(); };
  return (
    <>
      <Row label={l.computer} mark={marks(item, l.computer)} detail={[l.here ? S.thisDevice : "", l.legacy ? S.previousLevel : "", asked ? S.levelAsked(name(asked)) : ""].filter(Boolean).join(" · ") || undefined}>
        {children}
        <button type="button" ref={button} className="cl-settings__button cl-settings__button--menu" data-pick-open data-level={l.level} aria-label={`${S.levelFor(l.computer)}: ${name(l.level)}`} aria-expanded={open} onClick={() => setOpen(!open)}>
          {name(l.level)}<IconChevron />
        </button>
      </Row>
      {open ? (
        <div className="cl-settings__pick" ref={list} data-pick="level" onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); close(); } else moveAmong(e); }}>
          <div role="radiogroup" aria-label={S.levelFor(l.computer)} className="cl-settings__pick-list">
            {options.map((o) => (
              <button key={o.id} type="button" role="radio" aria-checked={o.id === l.level} data-value={o.id} className="cl-settings__pick-option" onClick={() => { close(); if (o.id !== l.level) onPick(o.id); }}>
                <span>{o.label}</span>
                {o.id === l.level ? <IconCheck /> : null}
              </button>
            ))}
          </div>
        </div>
      ) : null}
    </>
  );
}

function Page({ props }: { props: SettingsModalProps }) {
  const { section, values, onChange } = props;
  const extra = props.extraSections?.find((x) => x.id === section);
  if (extra) return <>{extra.render()}</>;
  if (props.app === "moss" && props.waiting && (section === "levels" || section === "devices")) {
    return <p className="cl-settings__note" role="status">{S.loading}</p>;
  }
  if ((section === "models" || section === "telemetry" || section === "coding") && !ownEnvironment(props.door)) {
    return <p className="cl-settings__note" role={props.waiting ? "status" : "alert"}>{props.waiting ? S.loading : S.pageFailed}</p>;
  }
  if (section === "plugins" && props.logs) {
    const { name, lines, onBack } = props.logs;
    return (
      <SubPage title={S.pluginLogsFor(name)} onBack={onBack}>
        {lines.length === 0 ? (
          <p className="cl-settings__note">{S.noLogs}</p>
        ) : (
          <pre className="cl-settings__log" aria-label={S.pluginLogsFor(name)}>
            {lines.join("\n")}
          </pre>
        )}
      </SubPage>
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
          {props.onOpenFile ? (
            <Row label={S.settingsFile} help={S.settingsFileHelp}>
              <button type="button" className="cl-settings__button" data-open-file onClick={props.onOpenFile}>
                {S.settingsFileOpen}
              </button>
            </Row>
          ) : null}
          <SandboxRow call={props.sandboxCall} />
          <TerminalRow call={props.terminalCall} changes={props.changes} />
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
          <VersionRow call={props.versionCall} />
          <OpenSourceRow {...(props.onOpenLink !== undefined ? { onOpenLink: props.onOpenLink } : {})} />
        </>
      );
    case "appearance":
      // Theme can occupy several lines. Don't offer the controls below it at temporary positions.
      if (props.waitingForThemes) return <p className="cl-settings__note" role="status">{S.loading}</p>;
      return (
        <>
          {props.shard && <Row label={S.shard} help={S.shardHelp} mark={marks(props.item, "appearance.shard")}>
            <ShardProvider value={props.shard.value}><SessionShard size={32} calm /></ShardProvider>
            <button type="button" className="cl-settings__button" onClick={props.onEditShard}>{S.editShard}</button>
          </Row>}
          {!props.shard && props.waiting && <Row label={S.shard} help={S.shardHelp}>
            <span aria-hidden style={{ width: 32, height: 32 }} />
            <button type="button" className="cl-settings__button" disabled>{S.editShard}</button>
          </Row>}
          <Row label={S.theme}>
            <Choice label={S.theme} value={values.appearance.theme} options={["light", "dark", "system"] as const} labels={S.themes} onChange={(v) => onChange("appearance.theme", v)} />
          </Row>
          {props.hideRows?.includes("themePlugin") ? null : (
            <Row {...(values.themes.length > 4 ? { stacked: true } : { wraps: true })} label={S.themePlugin} help={S.themePluginDetail}>
              <Choice list={values.themes.length > 4} label={S.themePlugin} value={values.theme} options={values.themes.map((t) => t.id)} labels={Object.fromEntries(values.themes.map((t) => [t.id, t.name]))} onChange={(v) => onChange("theme", v)} />
            </Row>
          )}
          {props.hideRows?.includes("appIcon") ? null : (
            <Row label={S.appIcon} help={S.appIconDetail} wraps>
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
          <OwnRow door={props.door} id="ui.timeZone" item={props.item} />
          <OwnRow door={props.door} id="ui.deviceTimeZone" item={props.item} />
          <OwnRow door={props.door} id="ui.newSessionKey" item={props.item} waiting={props.waiting} />
          <OwnRow door={props.door} id="ui.newSessionKeyTaken" item={props.item} />
          <OwnRow door={props.door} id="ui.codeTheme" item={props.item} waiting={props.waiting} />
          <OwnRow door={props.door} id="ui.codeFont" item={props.item} waiting={props.waiting} />
          {props.onOpenLanguage ? (
            <Row label={S.language} help={S.languageDetail}>
              <span className="cl-settings__value">{values.language.name}</span>
              <button type="button" className="cl-settings__button" onClick={props.onOpenLanguage}>
                {S.change}
              </button>
            </Row>
          ) : null}
          <PluginRows door={props.door} app={props.app ?? "code"} page="appearance" item={props.item} />
        </>
      );
    case "notifications":
      return (
        <>
          {(props.app ?? "code") === "code" ? <OwnRow door={props.door} id="coding.notices" item={props.item} waiting={props.waiting} /> : null}
          <Row label={S.notifyNeedsYou} help={S.notifyNeedsYouDetail}>
            <Toggle label={S.notifyNeedsYou} on={values.notifications.needsYou} onChange={(v) => onChange("notifications.needsYou", v)} path="notifications.needsYou" />
          </Row>
          <Row label={S.notifyAgentDone}>
            <Toggle label={S.notifyAgentDone} on={values.notifications.agentDone} onChange={(v) => onChange("notifications.agentDone", v)} path="notifications.agentDone" />
          </Row>
          <Row label={S.notifySounds}>
            <Toggle label={S.notifySounds} on={values.notifications.sounds} onChange={(v) => onChange("notifications.sounds", v)} path="notifications.sounds" />
          </Row>
          {/* These arrive with settings.list. They come after, so a switch already under the pointer stays there. */}
          <PluginRows door={props.door} app={props.app ?? "code"} page="notifications" item={props.item} />
          <PhoneAlerts rows={values.phoneAlerts ?? []} setUp={ownEntry(props.door, "push.setup")} onChange={onChange} />
        </>
      );
    case "plugins":
      return <PluginsPage props={props} />;
    case "keys":
      return (
        <>
          <KeysPage props={props} />
          <SavedSecrets door={props.door} />
        </>
      );
    case "models":
      return <EntryRows door={props.door} app={props.app ?? "code"} page="models" item={props.item} />;
    case "coding":
      return <CodingPage door={props.door} item={props.item} />;
    case "telemetry":
      return <EntryRows door={props.door} app={props.app ?? "code"} page="telemetry" item={props.item} />;
    case "privacy":
      return <PrivateFilesPage door={props.door} />;
    case "opensky":
      return <AppsPage door={props.door} app={props.app ?? "code"} item={props.item} />;
    case "tools":
      return <ToolsPage tools={props.tools} onSet={props.onSetTool} onSetAvailability={props.onSetAvailability} onTakeBack={props.onTakeBackRule} item={props.item} />;
    case "levels":
      return (
        <>
          {values.levels.map((l) => {
            const name = (id: string) => values.levelOptions.find((o) => o.id === id)?.label ?? id;
            const asked = l.requested && l.requested !== l.level ? l.requested : undefined;
            const watch = props.onWatchScreen && !l.here ? (
              <button type="button" className="cl-settings__button" data-watch-screen disabled={!!l.screenUnavailable} aria-label={l.screenUnavailable ? `${l.computer} — ${l.screenUnavailable}` : S.watchScreenOf(l.computer)} onClick={() => props.onWatchScreen?.(l.computer)}>
                {l.screenUnavailable ?? S.watchScreen}
              </button>
            ) : null;
            const { onRequestLevel } = props;
            if (props.app !== "moss" && onRequestLevel && !l.fixed) return <LevelRow key={l.computer} level={l} options={values.levelOptions} asked={asked} item={props.item} onPick={(v) => onRequestLevel(l.computer, v)}>{watch}</LevelRow>;
            return (
              <Row stacked={props.onRequestLevel !== undefined && !l.fixed} key={l.computer} label={l.computer} mark={marks(props.item, l.computer)} detail={[l.here ? S.thisDevice : "", l.legacy ? S.previousLevel : "", asked ? S.levelAsked(name(asked)) : ""].filter(Boolean).join(" · ") || undefined}>
                {/* A pick only asks: the level that holds stays marked until the engine has it (in MOSS, once its card is answered).
                    Where a level can't be changed (an environment that is off), it is said, not drawn as a choice. */}
                {props.onRequestLevel && !l.fixed ? (
                  <Choice list label={S.levelFor(l.computer)} value={l.level} options={values.levelOptions.map((o) => o.id)} labels={Object.fromEntries(values.levelOptions.map((o) => [o.id, <FadingText key={o.id} className="cl-settings__level-label" text={o.label} />]))} requested={asked} onChange={(v) => props.onRequestLevel?.(l.computer, v)} />
                ) : (
                  <span className="cl-settings__level" data-level={l.level}>{l.oldTitle ?? name(l.level)}</span>
                )}
                {watch}
              </Row>
            );
          })}
          {props.app !== "moss" ? <OwnRow door={props.door} id="coding.startLevel" item={props.item} /> : null}
          {/* How many agents work at once, for a bot and for a coding session with many of them. */}
          <OwnRow door={props.door} id="bots.agentsPerBot" item={props.item} />
          <OwnRow door={props.door} id="bots.helperLimit" item={props.item} />
        </>
      );
    case "devices":
      return <DevicesPage props={props} />;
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
  const among = props.sections ?? SECTIONS.filter((s) => (s !== "models" && s !== "privacy" && s !== "telemetry" && s !== "opensky" && s !== "coding") || props.door !== undefined).filter((s) => s !== "coding" || props.app !== "moss").filter((s) => s !== "keys" || props.keysListed === true || props.onKeySave !== undefined || props.onKeyDialog !== undefined || props.onKeySignIn !== undefined);
  // The chosen section is kept by its id; one this app does not list (yet) shows the first section meanwhile, never an empty page.
  const code = props.app !== "moss";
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
  // The marked row is brought into view once per section and item; its rows may arrive after the page (a plugin's own page draws
  // them without a render here), so this looks again on each change of the page until the row is there.
  const shownItem = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (props.item === undefined) {
      shownItem.current = undefined;
      return;
    }
    const key = `${section}\n${props.item}`;
    if (shownItem.current === key) return;
    const look = (): boolean => {
      const row = [...(page.current?.querySelectorAll<HTMLElement>("[data-item]") ?? [])].find((el) => el.dataset.item === props.item);
      if (!row) return false;
      shownItem.current = key;
      row.scrollIntoView?.({ block: "center" });
      return true;
    };
    if (look() || page.current === null) return;
    const later = new MutationObserver(() => { if (look()) later.disconnect(); });
    later.observe(page.current, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-item"] });
    return () => later.disconnect();
  });
  const q = query.trim().toLowerCase();
  const extras = new Map(props.extraSections?.map(x => [x.id, x]));
  // Every listed setting is found by its own words, on the page that shows it.
  const listed = new Map<string, string[]>();
  if (!props.hideRows?.includes("appIcon")) listed.set("appearance", [S.appIcon, ...Object.values(S.appIcons)]);
  listed.set("plugins", props.values.plugins.map(p => p.name));
  for (const e of ownEnvironment(props.door)?.entries ?? []) {
    const p = placeOf(e.id, props.app ?? "code", e.section);
    if (p !== undefined && "page" in p) listed.set(p.page, [...(listed.get(p.page) ?? []), e.title, ...(e.choices ?? []).map((c) => c.title)]);
  }
  const all: SettingsTab[] = [];
  const add = (tab: SettingsTab, group: string, index: string[]) => {
    if (!q || [group, tab.title, ...index].some(word => word.toLowerCase().includes(q))) all.push({ ...tab, group });
  };
  for (const id of among) {
    const Icon = SECTION_ICONS[id];
    const replacement = extras.get(id);
    add({ id, title: S.section[id], icon: <Icon /> }, props.app === "moss" && id === "levels" ? groups.privacy : props.app === "moss" && id === "tools" ? groups.integrations : sectionGroup[id],
      [...(replacement?.index ?? INDEX[id]), ...(listed.get(id) ?? [])]);
    extras.delete(id);
  }
  for (const { id, title, icon, index } of extras.values()) {
    const group = id === "menu-bar" || id === "voice" ? groups.app : code && /^moss[/-]usage#/.test(id) ? groups.account : id === "archived" || id === "library" ? groups.privacy : id === "coding.toolType" ? groups.coding : groups.extensions;
    add({ id, title, icon: icon ?? (id === "menu-bar" ? <IconMenuBar /> : id === "voice" ? <IconVoice /> : <IconPlugin section={id} />) }, group, [...(index ?? []), ...(listed.get(id) ?? [])]);
  }
  const listedTabs = Object.values(groups).flatMap(group => all.filter(tab => tab.group === group));
  // MOSS Code's window has a thin line between the groups and no words over them.
  const tabs = code ? listedTabs.map(({ group, ...tab }, i) => ({ ...tab, ...(listedTabs[i + 1] !== undefined && listedTabs[i + 1]!.group !== group ? { groupEnd: true } : {}) })) : listedTabs;
  const title = (SECTIONS as readonly string[]).includes(section) ? S.section[section as SettingsSection] : (extras.get(section)?.title ?? "");
  // Keep the pairing page in its original capability-bearing frame. Only the
  // guide's entry omits the Settings navigation. Cards still render above it.
  if (section === "devices" && props.item === "setup-join" && props.onPairJoin) {
    return <section className="cl-settings cl-settings__join" role="dialog" aria-modal="true" aria-label={windowText("moss.settings.ui.joinYourEnvironments")}>
      {props.cards}
      <SessionShard size={70} mood={props.pairing?.joining ? "working" : "idle"} />
      <Pairing props={props} />
      {props.failure && <p role="alert">{props.failure}</p>}
      <div className="cl-settings__control">
        {!props.pairing && <button type="button" className="cl-settings__button" onClick={onClose}>{windowText("moss.settings.ui.skipForNow")}</button>}
        {props.onOpenSetup && (!props.pairing || props.pairing.ended !== undefined) &&
          <button type="button" className="cl-settings__button" onClick={props.onOpenSetup}>
            {windowText("moss.settings.ui.setUpSeparately")}
          </button>}
      </div>
    </section>;
  }
  // The question mark of a page that is one list (Approval level, Keys and sign-ins): on the page's title, not on a second heading of the same words.
  const help = section === "levels" ? (code ? S.levelsDetailCode : S.levelsDetail) : section === "keys" ? S.keysHelp : section === "privacy" ? S.privacyHelp : section === "opensky" ? S.appsHelp : extras.get(section)?.help;
  const shard = editing ? props.shard : undefined;
  return (
    <SettingsFrame
      title={S.title}
      closeLabel={S.close}
      {...(code ? { root: { "data-code-settings": true } } : { backLabel: S.backToApp })}
      onClose={onClose}
      above={props.cards}
      navLabel={S.sections}
      navTop={
        <label className="cl-settings__search">
          <IconSearch />
          <input ref={search} className="cl-settings__search-input" type="search" placeholder={S.search} aria-label={S.search} value={query} onChange={(e) => setQuery(e.target.value)} />
        </label>
      }
      tabs={props.listed === false ? [] : props.waitingForMenu && !q ? tabs.slice(0, tabs.findIndex(t => t.id === "notifications") + 1) : tabs}
      current={section}
      onPick={(id) => { setEditing(false); onSection(id); }}
      empty={props.listed === false ? null : <p className="cl-settings__note">{S.noMatch}</p>}
      pageLabel={title}
      pageRef={page}
      {...(code ? {} : { pageTitle: <>{title}{help !== undefined ? <HelpMark text={help} /> : null}</> })}
    >
      {props.failure !== undefined && <p role="alert" className="cl-settings__failure">{props.failure}</p>}
      <Saves.Provider value={props.saves ?? { busy: new Set(), failed: new Set() }}>
        <PageBoundary key={section}>
          {shard !== undefined ? (
            <div ref={editor} role="group" aria-label={S.shard} onKeyDown={(e) => {
              if (e.key !== "Escape" || e.nativeEvent.isComposing || e.keyCode === 229) return;
              e.stopPropagation();
              if (!e.currentTarget.querySelector("fieldset:disabled")) setEditing(false);
            }}>
              <ShardCreator value={shard.value} onCancel={() => setEditing(false)} onSave={async (design) => { await shard.save(design); setEditing(false); }} />
            </div>
          ) : (
            <>
              {/* MOSS Code's pages have no title of their own: one that is a single list begins with its name and question mark, as any group of rows does. */}
              {code && help !== undefined ? <Subhead title={title} help={help} /> : null}
              {ownEntry(props.door, "settings.partial") && <p role="status" className="cl-settings__note">{S.listLimited}</p>}
              <Page props={{ ...props, section, onEditShard: () => setEditing(true) }} />
            </>
          )}
        </PageBoundary>
      </Saves.Provider>
    </SettingsFrame>
  );
}
