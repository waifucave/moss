import { fades } from "./fades";
import { roomText } from "./words";
// Alpha's own controls, drawn by her plugin in her own frame where her layout puts them (`bot.controls`): no title bar; the sidebar's button, a handle
// that drags the window, and her buttons sit in one line of her scene. They start at her tab's left edge plus her margin, and further in only where the
// window's own buttons reach into her tab (`shell.state`'s `safeArea` less the sidebar beside it; none while the sidebar lies under them). What they do
// is the plugin API's `shell.*` (the window's own state and acts, each act the user's own press): nothing here is special-cased for Alpha by the app, and
// another bot's plugin can draw its own the same way.
import { useEffect, useRef, useState } from "react";
import { MossIcon, usePluginApi } from "@waifucave/moss-plugin-sdk/ui";
import type { ShellState } from "@waifucave/moss-plugin-sdk";
import { useStageState } from "./stage-store";
import { DARK_SCENES } from "./backdrop";
import { useDark } from "./live";
import { controlsInset, EDGE_PX, WIDE_MIN_PX } from "./room-size";

interface BotRef { id: string; name: string }
const FONT = 'var(--alpha-display, ui-rounded, "SF Pro Rounded", "Hiragino Maru Gothic ProN", system-ui, sans-serif)';

const CSS = `
${fades}
html, body { background: transparent !important; margin: 0; overflow: hidden; font-family: var(--moss-font-family, system-ui, sans-serif); color: var(--moss-color-text, #221A33); -webkit-font-smoothing: antialiased; }
.ac { --glass: rgba(255,253,247,.72); --edge: rgba(27,34,71,.12); --ink: #1B2247; --soft: #465078; --accent: #8C6A28; --wash: rgba(27,34,71,.07);
  box-sizing: border-box; height: 64px; display: flex; align-items: center; gap: 10px; padding: 14px 64px 0 ${EDGE_PX}px; user-select: none; }
.ac[data-dark] { --glass: rgba(16,22,52,.66); --edge: rgba(255,255,255,.12); --ink: #EEF0FB; --soft: #B9BFDC; --accent: #D9B46A; --wash: rgba(255,255,255,.09); }
.ac__btn { all: unset; box-sizing: border-box; width: 38px; height: 38px; border-radius: 999px; display: grid; place-items: center; cursor: pointer; flex: none; color: var(--ink);
  background: var(--glass); border: 1px solid var(--edge); box-shadow: 0 10px 24px -16px rgba(60,36,130,.5); transition: transform .18s ease, background-color .18s ease; }
.ac__btn:hover { background: var(--wash); color: var(--accent); transform: translateY(-1px); }
.ac__btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.ac__btn[aria-pressed="true"] { background: var(--wash); color: var(--accent); border-color: var(--accent); }
.ac__who { all: unset; display: flex; align-items: center; gap: 10px; padding: 4px 16px 4px 5px; border-radius: 999px; min-width: 0; cursor: pointer; background: var(--glass); border: 1px solid var(--edge); box-shadow: 0 10px 24px -16px rgba(60,36,130,.5); }
.ac__who:hover { background: var(--wash); }
.ac__who:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.ac__face { width: 34px; height: 34px; border-radius: 50%; flex: none; display: grid; place-items: center; overflow: hidden; background: radial-gradient(circle at 35% 30%, #fff, var(--wash)); box-shadow: 0 0 0 2px var(--accent); color: var(--accent); }
.ac__face img { width: 100%; height: 100%; object-fit: cover; }
.ac__face[data-state="thinking"] { animation: ac-breathe 2.2s ease-in-out infinite; }
@keyframes ac-breathe { 0%,100% { box-shadow: 0 0 0 2px var(--accent); } 50% { box-shadow: 0 0 0 5px var(--wash), 0 0 22px 2px var(--accent); } }
.ac__text { min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.ac__name { font: 650 16px/1 ${FONT}; letter-spacing: .01em; color: var(--ink); display: flex; align-items: baseline; gap: 6px; white-space: nowrap; }
.ac__sig { font-size: 13px; color: var(--accent); display: inline-block; transform: rotate(-8deg); }
.ac__state { font-size: 11.5px; color: var(--soft); display: flex; align-items: center; gap: 6px; overflow: hidden; white-space: nowrap; text-overflow: clip; animation: cl-fade-end linear both; animation-timeline: scroll(self inline); max-width: 34ch; }
.ac__dot { width: 6px; height: 6px; border-radius: 50%; flex: none; background: #1F9E7A; }
.ac[data-state="thinking"] .ac__dot { background: var(--accent); animation: ac-pulse 1.1s ease-in-out infinite; }
.ac[data-state="asleep"] .ac__dot, .ac[data-state="paused"] .ac__dot { background: var(--soft); }
@keyframes ac-pulse { 0%,100% { transform: scale(1); } 50% { transform: scale(1.7); } }
.ac__credit { overflow: hidden; text-overflow: clip; animation: cl-fade-end linear both; animation-timeline: scroll(self inline); }
.ac__drag { flex: 1 1 auto; align-self: stretch; min-width: 24px; cursor: grab; }
.ac__chip { font-size: 11.5px; padding: 5px 11px; border-radius: 999px; color: var(--soft); background: var(--glass); border: 1px solid var(--edge); white-space: nowrap; max-width: 22ch; overflow: hidden; text-overflow: clip; animation: cl-fade-end linear both; animation-timeline: scroll(self inline); }
.ac__group { display: flex; align-items: center; gap: 2px; flex: none; padding: 4px; border-radius: 14px; background: var(--glass); border: 1px solid var(--edge); backdrop-filter: blur(16px); }
.ac__act { all: unset; box-sizing: border-box; height: 32px; padding: 0 12px; border-radius: 10px; display: flex; align-items: center; gap: 7px; font-size: 13.5px; color: var(--soft); cursor: pointer; }
.ac__act:hover, .ac__act[aria-pressed="true"] { background: var(--wash); color: var(--ink); }
.ac__act:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
@media (max-width: ${WIDE_MIN_PX - 1}px) { .ac__lbl { display: none; } .ac__act { padding: 0 9px; } }
@media (prefers-reduced-motion: reduce) { .ac__face, .ac__dot, .ac__btn { animation: none !important; transition: none !important; } }
`;

const SIDEBAR = <MossIcon name="sidebar" size={18} />;
const EDIT = <MossIcon name="edit" size={17} />;
const PANEL_NAMES: Record<string, string> = { get browser() { return roomText("alpha.room.browser"); }, get session() { return roomText("alpha.room.session"); } };
const PANEL = <MossIcon name="panel" size={17} />;
const GLOBE = <MossIcon name="browser" size={17} />;

interface BotNow { state: string; portrait?: string; model: string; credit?: string }

export function AlphaControls({ props }: { props: { bot: BotRef } }) {
  const api = usePluginApi();
  const shell = api.shell;
  const stage = useStageState();
  const dark = useDark();
  const [win, setWin] = useState<ShellState | undefined>();
  const [bot, setBot] = useState<BotNow | undefined>();
  const styled = useRef(false);

  useEffect(() => {
    if (styled.current) return;
    styled.current = true;
    const el = document.createElement("style");
    el.textContent = CSS;
    document.head.append(el);
  }, []);
  useEffect(() => shell?.watch?.(setWin), [shell]);
  // These controls offer the two handles the window must always have, so the app adds none of its own.
  useEffect(() => {
    void shell?.provide?.(["sidebar", "drag"]).catch(() => undefined);
    return () => void shell?.provide?.([]).catch(() => undefined);
  }, [shell]);
  useEffect(() => {
    let live = true;
    const take = (b: any) => { if (!live) return; const next = { state: b.state, portrait: b.portrait, model: b.model, ...(typeof b.avatar?.credit === "string" && b.avatar.credit !== "" ? { credit: b.avatar.credit } : {}) }; setBot((was) => (was !== undefined && JSON.stringify(was) === JSON.stringify(next) ? was : next)); };
    void api.bots?.get(props.bot.id).then(take, () => undefined);
    const stop = api.bots?.watch((b: any) => { if (b.id === props.bot.id) take(b); });
    return () => { live = false; stop?.(); };
  }, [api, props.bot.id]);

  const open = new Set(win?.panels.open ?? []);
  const state = bot?.state ?? "idle";
  const run = (p: Promise<void> | undefined) => void p?.catch(() => undefined);
  const drag = (e: { button: number; target: EventTarget }) => { if (e.button === 0 && (e.target as HTMLElement).closest("button") === null) run(shell?.dragWindow?.()); };
  return (
    <div className="ac" data-state={state} data-dark={DARK_SCENES.has(stage.scene) || dark || undefined} style={{ paddingLeft: controlsInset(win) }} onMouseDown={drag}>
      <button type="button" className="ac__btn" aria-label={win?.sidebar.collapsed ? roomText("alpha.room.showSidebar") : roomText("alpha.room.hideSidebar")} aria-pressed={win ? !win.sidebar.collapsed : undefined} onClick={() => run(win ? shell?.setSidebar?.(!win.sidebar.collapsed) : shell?.toggleSidebar?.())}>{SIDEBAR}</button>
      <div className="ac__drag" aria-hidden="true" />
      <div className="ac__group" role="toolbar" aria-label="Alpha">
        {(win?.panels.available ?? []).map((view) => (
          <button key={view} type="button" className="ac__act" aria-label={PANEL_NAMES[view] ?? win?.panels.titles?.[view] ?? view} title={PANEL_NAMES[view] ?? win?.panels.titles?.[view] ?? view} aria-pressed={open.has(view)} onClick={() => run(shell?.togglePanel?.(view))}>{view === "browser" ? GLOBE : PANEL}<span className="ac__lbl">{PANEL_NAMES[view] ?? win?.panels.titles?.[view] ?? view}</span></button>
        ))}
        <button type="button" className="ac__act" aria-label={roomText("alpha.room.edit", { name: props.bot.name })} title={roomText("alpha.room.edit", { name: props.bot.name })} onClick={() => run(shell?.openBotEditor?.())}>{EDIT}<span className="ac__lbl">{roomText("alpha.room.edit", { name: props.bot.name })}</span></button>
      </div>
    </div>
  );
}
