import { showLanguage, windowText } from "./window-text";
import { followView } from "../shared/view-pictures";
import { MossIcon } from "@waifucave/moss-plugin-sdk/ui";
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { FaceCanvas, faceCss, makeBot, NEUTRAL } from "@waifucave/moss-plugin-sdk/ui/faces";
import type { AtWork } from "@waifucave/moss-protocol";
import type { MenuPreferences, MossView } from "../shared/view";
import { Conversation } from "./conversation/Conversation";
import { bridge } from "./bridge";
import { WORK_WORDS, workLine, workParts } from "../../../../packages/app-release/src/menu-work";
import { Row, Toggle } from "../../../../plugins/moss/plugins/settings/client/rows";

const keys = (shortcut: string) => shortcut.startsWith("Control") ? ["Ctrl", "Alt", "Shift", shortcut.slice(-1)] : ["⌘", "⌥", "⇧", shortcut.slice(-1)];

export function MenuSettings({ initial: prefs, onChange }: { initial: MenuPreferences; onChange: (prefs: MenuPreferences) => void }) {
  // Kept with its own button: the system's list can stay open longer than main's press lasts.
  const [shortcut, setShortcut] = useState(prefs.shortcut);
  const [failed, setFailed] = useState(false);
  useEffect(() => { setShortcut(prefs.shortcut); }, [prefs.shortcut]);
  const change = (enabled: boolean, shortcut: string) => {
    setFailed(false);
    void bridge().menuPreferences?.({ enabled, shortcut }).then(next => {
      if (next) onChange(next);
      setFailed(next?.enabled !== enabled || next.shortcut !== shortcut);
    }, () => setFailed(true));
  };
  const save = () => { if (shortcut !== prefs.shortcut) change(prefs.enabled, shortcut); };
  return <>
    <Row label={windowText("moss.bots.showBotInMenuBar")}><Toggle label={windowText("moss.bots.showBotInMenuBar")} on={prefs.enabled} onChange={on => change(on, prefs.shortcut)} /></Row>
    <Row label={windowText("moss.bots.shortcut")} {...(prefs.unavailable ? { detail: windowText("moss.bots.shortcutUnavailableChooseAnotherLetter") } : {})}>
      <select className="cl-settings__input cl-settings__input--short" aria-label={windowText("moss.bots.shortcut")} disabled={!prefs.enabled} value={shortcut} onChange={e => setShortcut(e.target.value)} onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); save(); } }}>
        {Array.from("ABCDEFGHIJKLMNOPQRSTUVWXYZ", letter => <option key={letter} value={prefs.shortcut.slice(0, -1) + letter}>{keys(letter).join(" ")}</option>)}
      </select>
      {shortcut !== prefs.shortcut ? <button type="button" className="cl-settings__button" onClick={save}>{windowText("moss.bots.save")}</button> : null}
    </Row>
    {failed ? <p className="cl-settings__note" role="alert">{windowText("moss.bots.theSettingWasnTSaved")}</p> : null}
  </>;
}

/** `work`: the pictures' own rows. */
export function MenuPanel({ preview, work }: { preview?: string; work?: AtWork[] }) {
  const [view, setView] = useState<MossView>();
  const [prefs, setPrefs] = useState<MenuPreferences>();
  const [selected, select] = useState<string>();
  const [greeting, greet] = useState(true);
  const [list, showList] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const api = bridge();
  useEffect(() => {
    const off = followView(api, (v) => { showLanguage(v.language); setView(v); });
    if (preview) setPrefs({ selected: preview, enabled: true, shortcut: "Command+Option+Shift+M", tip: true });
    else void api.menuPreferences?.().then(setPrefs);
    return off;
  }, [api, preview]);
  const bot = view?.bots.find(b => b.id === (selected ?? prefs?.selected)) ?? view?.bots.find(b => b.default) ?? view?.bots[0];
  const ready = !!view && !!prefs;
  useLayoutEffect(() => {
    if (!ready || !box.current) return;
    const panel = box.current;
    let opened = false;
    let greetingTimer: ReturnType<typeof setTimeout> | undefined;
    // Keep the initial 340 pt layout until a waiting card has measured and painted.
    // Once open, later cards and ordinary height changes never block the composer.
    const publish = () => {
      if (!opened) {
        opened = true;
        panel.dataset.menuLaidOut = "true";
        mutations.disconnect();
        clearTimeout(fallback);
        greetingTimer = setTimeout(() => greet(false), 480);
      }
      api.menuAction?.({ height: panel.clientHeight, reduced });
    };
    const layout = () => {
      if (opened || !panel.querySelector(".card:not([data-card-painted])")) publish();
    };
    const mutations = new MutationObserver(layout);
    mutations.observe(panel, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-card-painted"] });
    const observer = new window.ResizeObserver(layout);
    observer.observe(panel);
    // Keep the panel usable even if a sealed document fails to load.
    const fallback = setTimeout(publish, 3000);
    return () => {
      mutations.disconnect();
      observer.disconnect();
      clearTimeout(fallback);
      clearTimeout(greetingTimer);
    };
  }, [ready, reduced, api]);
  useEffect(() => {
    if (ready && bot) api.menuAction?.({ select: bot.id });
  }, [ready, bot?.id, api]);
  const [stopFailure, setStopFailure] = useState<string>();
  const latestStop = useRef(0);
  if (!view || !prefs) return null;
  const cards = view.cards.filter(c => !c.own && (!c.bot || c.bot === bot?.id));
  const mood = cards.length ? "asking" : view.botsRun?.state === "paused" ? "asleep" : bot?.mood ?? "idle";
  const look = makeBot(bot?.name ?? "MOSS", bot?.face as Parameters<typeof makeBot>[1]);
  // On the neutral bot's black or white the send arrow flips too; on every other colour it is the panel's text.
  const tint = { "--tint": faceCss(look), ...(look.colorName === NEUTRAL[0] ? { "--tint-ink": "var(--on-primary)" } : {}) };
  const at = work ?? view.atWork ?? [];
  const stop = async (session: string) => {
    const mine = ++latestStop.current;
    setStopFailure(undefined);
    try {
      const why = await api.menuAction?.({ stopWork: session });
      if (mine === latestStop.current && why) setStopFailure(why);
    } catch { if (mine === latestStop.current) setStopFailure(windowText("moss.bots.engine.stopFailed")); }
  };
  const working = at.length > 0 ? <div className="menu-work" role="group" aria-label={windowText("moss.bots.atWorkHere")}>{at.map(w => {
    const { who, does } = workParts(w);
    return <div key={w.session + (w.on ?? "")} role="status" aria-label={workLine(w)} title={workLine(w)}><MossIcon name="computer-use" size={15} />{who && <b>{who}</b>}<span>{does}</span>
      {!w.unreached && <button aria-label={windowText("moss.bots.menuStop", { name: w.name })} onClick={() => void stop(w.session)}>{WORK_WORDS.stop}</button>}</div>;
  })}</div> : null;
  return <div className="menu-bar-panel" ref={box} style={tint as CSSProperties}>
    <button className="menu-full icon-button" aria-label={windowText("moss.bots.openConversationInMOSS")} onClick={() => api.menuAction?.({ open: "conversation" })}>
      <MossIcon name="sidebar" size={17} />
    </button>
    {bot ? <>
      <div className="menu-face" role="img" aria-label={bot.name + ", " + mood}>
        {bot.portrait !== undefined ? <img className="bot-portrait" src={bot.portrait} alt="" draggable={false} style={{ width: 44, height: 44 }} /> : <FaceCanvas name={bot.name} face={bot.face} mood={!reduced && greeting ? "listening" : mood} size={44} />}
      </div>
      <button className="menu-name" aria-label={windowText("moss.bots.menuSwitch", { name: bot.name })} aria-expanded={list} onClick={() => showList(!list)}><span>{bot.name}</span></button>
      {list && <div className="menu-bots">{view.bots.map(b => {
        const status = view.cards.some(c => c.bot === b.id) ? windowText("moss.bots.dynamic.needs") : b.unread ? windowText("moss.bots.menuUnread") : undefined;
        return <button key={b.id} aria-pressed={b.id === bot.id} aria-label={status ? b.name + ", " + status : b.name}
          onClick={() => { select(b.id); showList(false); }}><span>{b.name}</span>{status && <MossIcon name="dot" size={20} />}</button>;
      })}</div>}
      {working}{stopFailure && <p role="alert">{stopFailure}</p>}
      <div className="menu-field">
        {prefs.tip && !prefs.unavailable && <div className="menu-tip">
          <button aria-label={windowText("moss.bots.dismissShortcutTip")} onClick={() => { setPrefs({ ...prefs, tip: false }); api.menuAction?.({ dismiss: true }); }}><MossIcon name="close" size={12} /></button>
          <div><strong>{windowText("moss.bots.toggleWith")} {keys(prefs.shortcut).map(k => <kbd key={k}>{k}</kbd>)}</strong>
          <div>{windowText("moss.bots.changeTheShortcutIn")} <button onClick={() => api.menuAction?.({ open: "settings" })}>{windowText("moss.bots.settings")}</button></div></div>
        </div>}
        <Conversation key={bot.id} compact bot={bot} cards={cards} talk={view.talk} panelOpen={false} onPanel={() => {}} />
      </div>
    </> : <>{working}{stopFailure && <p role="alert">{stopFailure}</p>}<p>{view.botsLoading ? windowText("moss.bots.loadingBots") : windowText("moss.bots.addABotInMOSS")}</p></>}
  </div>;
}
