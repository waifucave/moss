import { fades } from "./fades";
import { roomText } from "./words";
// Alpha's room: everything she keeps in front of her stage, in one frame of her plugin that fills the scene's left part. Her name in a big italic, how
// she is and the scene and mood chips; a pinned paper note; the day's tally in serif; a speech bubble for what she is doing now; and the grass (in
// front of the figure and behind everything else here). The way to the other tabs is the window's own sidebar, beside her tab as on every tab (Bots
// doesn't offer a bot the sidebar). Her figure and its tools are the avatar plugin's. Nothing here is special-cased for Alpha by the app: any bot
// plugin can draw its own.
import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { MossIcon, usePluginApi, windowLanguage } from "@waifucave/moss-plugin-sdk/ui";
import type { ShellState } from "@waifucave/moss-plugin-sdk";
import { useStageState } from "./stage-store";
import { DARK_SCENES } from "./backdrop";
import { Grass } from "./grass";
import { NOW, useBot, useDark, useSeen, type BotRef } from "./live";
import { localDay } from "./seen";
import { controlsInset, roomSize, tabWidth, TOGGLE_GAP_PX, TOGGLE_PX } from "./room-size";

const SERIF = '"Iowan Old Style", "Palatino", "Hoefler Text", ui-serif, Georgia, serif';
const UI = 'ui-rounded, "SF Pro Rounded", system-ui, "Hiragino Sans", sans-serif';
const SCENE_NAMES: Record<string, string> = { get meadow() { return roomText("alpha.room.meadow"); }, get study() { return roomText("alpha.room.study"); }, get starry() { return roomText("alpha.room.starry"); }, get rain() { return roomText("alpha.room.rain"); } };
const MOOD_NAMES: Record<string, string> = { get calm() { return roomText("alpha.room.calm"); }, get focused() { return roomText("alpha.room.focused"); }, get alert() { return roomText("alpha.room.alert"); }, get joy() { return roomText("alpha.room.joy"); }, get sad() { return roomText("alpha.room.sad"); } };

/** The furthest left the bubble may start: its own width (260 px, at most 30% of the frame) and a 16 px margin short of the frame's right edge. */
export const SAY_RIGHT = "calc(100% - min(260px, 30%) - 16px)";

const CSS = `
${fades}
html, body { background: transparent !important; margin: 0; height: 100%; overflow: hidden; -webkit-font-smoothing: antialiased; font-family: ${UI}; }
.rm { --ink: #1B2247; --ink2: #465078; --ink3: #6D7598; --glass: rgba(255,253,247,.72); --glass-line: rgba(27,34,71,.10); --field: rgba(27,34,71,.06);
  --gold: #A8823A; --gold-soft: rgba(168,130,58,.25); --moss: #2F9E6A; --cyan: #1D86CF; --paper: #FFFAF0; --paper-ink: #2A2A44; --seg-on: #1B2247; --seg-on-ink: #FFFAF0; --shadow-ink: 255,255,255;
  position: relative; box-sizing: border-box; height: 100vh; width: 100vw; overflow: hidden; color: var(--ink); user-select: none; }
.rm[data-dark] { --ink: #EEF0FB; --ink2: #B9BFDC; --ink3: #8A90B4; --glass: rgba(16,22,52,.62); --glass-line: rgba(255,255,255,.10); --field: rgba(255,255,255,.07);
  --gold: #D9B46A; --gold-soft: rgba(217,180,106,.28); --moss: #5FD29A; --cyan: #74D2FF; --paper: #F3EAD3; --seg-on: #EEF0FB; --seg-on-ink: #141A3C; --shadow-ink: 0,0,0; }
.rm [data-moss-icon] { flex: none; }
:where(.rm) button { all: unset; box-sizing: border-box; cursor: pointer; }
:where(.rm) button:focus-visible { outline: 2px solid var(--gold); outline-offset: 2px; }

/* The grass band along the bottom of the room (300px; in the narrow band, across its lower part down under the pane's top edge, so the
   band's foot, where the figure stops and the stage puts a credit plate, lies under the pane): she stands in it. */
.rm__grass { position: absolute; left: 0; right: 0; bottom: 0; height: 300px; contain: strict; pointer-events: none; }
.rm .rm__grass svg { width: 100%; height: 100%; stroke: none; }
.rm[data-size="wide"] .rm__grass { -webkit-mask-image: linear-gradient(to right, #000 calc(100% - 220px), transparent); mask-image: linear-gradient(to right, #000 calc(100% - 220px), transparent); }
.rm[data-size="narrow"] .rm__grass { top: 140px; bottom: auto; height: 120px; }
/* In front of the figure, behind everything below: the scene's foreground fills this slot. */
.rm__fore { position: absolute; inset: 0; pointer-events: none; }

.rm__title { position: absolute; left: clamp(20px, 4.6%, 96px); top: 72px; max-width: 46%; }
.rm__name { margin: 0; font: italic 400 clamp(44px, 5.6vh, 76px)/.95 ${SERIF}; letter-spacing: -.01em; color: var(--ink); text-shadow: 0 2px 24px rgba(var(--shadow-ink),.3); }
.rm__status { display: flex; align-items: center; gap: 8px; margin-top: 12px; font-size: 15px; color: var(--ink2); }
.rm__dot { width: 8px; height: 8px; border-radius: 50%; background: var(--moss); box-shadow: 0 0 0 3px color-mix(in srgb, var(--moss) 22%, transparent); }
.rm[data-state="thinking"] .rm__dot { animation: rm-pulse 1.1s ease-in-out infinite; }
.rm[data-state="asleep"] .rm__dot, .rm[data-state="paused"] .rm__dot { background: var(--ink3); box-shadow: none; }
@keyframes rm-pulse { 50% { transform: scale(1.6); } }
.rm__credit { font-size: 11px; color: var(--ink3); margin-top: 6px; max-width: 46ch; overflow: hidden; max-block-size: 2lh; animation: cl-fade-below linear both; animation-timeline: scroll(self block); }
.rm__chips { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 16px; }
.rm__chip { display: flex; align-items: center; gap: 7px; padding: 6px 12px 6px 9px; border-radius: 999px; background: var(--glass); border: 1px solid var(--glass-line); font-size: 13px; color: var(--ink2); backdrop-filter: blur(12px); }
.rm__chip b { font-weight: 600; color: var(--ink); }

.rm__left { position: absolute; left: clamp(20px, 4.8%, 100px); top: calc(72px + clamp(170px, 20vh, 240px)); width: 200px; display: flex; flex-direction: column; gap: clamp(18px, 3.2vh, 40px); }
.rm__pin { position: relative; padding: 22px 18px 16px; background: var(--paper); color: var(--paper-ink); border-radius: 3px 3px 10px 3px; transform: rotate(-3deg); box-shadow: 0 18px 30px -12px rgba(0,0,0,.5), 0 2px 0 rgba(255,255,255,.4) inset; animation: rm-pin .5s ease both; }
.rm__pin::before { content: ""; position: absolute; top: -7px; left: 50%; width: 14px; height: 14px; margin-left: -7px; border-radius: 50%; background: radial-gradient(circle at 35% 35%, #7fdcff, #2a6fb8 70%); box-shadow: 0 2px 3px rgba(0,0,0,.35); }
.rm__pin p { margin: 0; font: 400 19px/1.25 ${SERIF}; }
.rm__pin small { display: block; margin-top: 10px; font-size: 12px; color: #7a7488; }
@keyframes rm-pin { from { transform: translateY(-10px) rotate(-8deg); } }
.rm__today h3 { margin: 0 0 10px; font: italic 400 18px/1 ${SERIF}; color: var(--ink2); }
.rm__today ul { margin: 0; padding: 0; list-style: none; display: grid; gap: 8px; }
.rm__today li { display: flex; align-items: baseline; gap: 10px; font-size: 14px; color: var(--ink2); }
.rm__today li b { font: 400 30px/1 ${SERIF}; color: var(--ink); min-width: 26px; text-align: right; font-variant-numeric: lining-nums; }

/* What she is doing now: a speech bubble. It sits at a fixed spot in the upper part of the stage. */
.rm__say { position: absolute; box-sizing: border-box; /* Never past this frame's own right edge (the frame is narrower than the window: it clips what leaves it). */ left: max(16px, min(56%, ${SAY_RIGHT})); top: 14%; width: 260px; max-width: 30%; padding: 16px 20px 15px; border-radius: 22px 22px 22px 6px; background: var(--paper); color: var(--paper-ink); box-shadow: 0 16px 40px -14px rgba(0,0,0,.55); transition: left .4s ease, top .4s ease; }
.rm__say::after { content: ""; position: absolute; left: -2px; bottom: -14px; width: 30px; height: 24px; background: var(--paper); clip-path: polygon(0 0, 100% 0, 0 100%); transform: rotate(8deg); }
.rm__say small { display: flex; align-items: center; gap: 6px; font-size: 12px; color: #6f6a80; }
.rm__say small i { width: 6px; height: 6px; border-radius: 50%; background: var(--moss); }
.rm__say p { margin: 4px 0 0; font: 400 21px/1.2 ${SERIF}; }
.rm__say em { display: block; font-size: 13.5px; font-style: normal; color: #6f6a80; margin-top: 4px; overflow: hidden; text-overflow: clip; animation: cl-fade-end linear both; animation-timeline: scroll(self inline); white-space: nowrap; }
.rm__say[data-attention] { box-shadow: 0 0 0 3px var(--gold), 0 16px 40px -14px rgba(0,0,0,.55); }

.rm:not([data-size="wide"]) :is(.rm__left, .rm__chips, .rm__say, .rm__credit) { display: none; }
/* The mid room's one line: her name and how she is, in the top band beside her sidebar toggle (her controls' own frame: --rm-title-left is where the
   toggle ends, from the same window state), level with it, above the pane. */
.rm:not([data-size="wide"]) .rm__title { top: 24px; left: var(--rm-title-left, 68px); display: flex; align-items: baseline; gap: 12px; }
.rm:not([data-size="wide"]) .rm__name { font-size: 30px; }
.rm:not([data-size="wide"]) .rm__status { margin-top: 0; font-size: 13px; }
/* A narrow tab (800 px or less): the figure is a band across the top, the pane under it takes the width; her title and stats stay out. */
.rm[data-size="narrow"] .rm__title { display: none; }
@media (prefers-reduced-motion: reduce) {
  .rm *, .rm *::before, .rm *::after { animation: none !important; transition: none !important; }
  .rm .rm__credit { animation: cl-fade-below linear both !important; animation-timeline: scroll(self block) !important; }
  .rm .rm__say em { animation: cl-fade-end linear both !important; animation-timeline: scroll(self inline) !important; }
}
`;

const MOON = <MossIcon name="moon" size={14} />;
const SUN = <MossIcon name="sun" size={14} />;
const HEART = <MossIcon name="heart" size={14} />;

/** How often her room checks the window's width when no `resize` said it changed. */
const WIDTH_LOOK_MS = 2000;
/** The window's width, not this frame's: her room's frame is narrower than the window while the pane sits beside it, and `outerWidth` is the window's own in every frame. */
function useWindowWidth(): number {
  const read = () => (typeof window === "undefined" ? 1600 : window.outerWidth || window.innerWidth || 1600);
  const [w, setW] = useState(read);
  useEffect(() => {
    const settle = () => setW(read());
    let again: ReturnType<typeof setTimeout>[] = [];
    // Her frame lives in a process of its own: it can hear `resize` before the window's new width has reached it, and
    // then it would keep the old one (a wide window drawn as a narrow room). So it reads again a moment
    // after each resize, and looks once in a while (an unchanged width draws nothing).
    const on = () => {
      settle();
      for (const t of again) clearTimeout(t);
      again = [150, 700].map((ms) => setTimeout(settle, ms));
    };
    window.addEventListener("resize", on);
    document.addEventListener("visibilitychange", on);
    const look = setInterval(settle, WIDTH_LOOK_MS);
    on();
    return () => {
      window.removeEventListener("resize", on);
      document.removeEventListener("visibilitychange", on);
      clearInterval(look);
      for (const t of again) clearTimeout(t);
    };
  }, []);
  return w;
}
const WORDS: Record<string, string> = { get idle() { return roomText("alpha.room.idle"); }, get thinking() { return roomText("alpha.room.thinking"); }, get asleep() { return roomText("alpha.room.asleep"); }, get paused() { return roomText("alpha.room.paused"); } };
const clock = (at: number): string => new Date(at).toLocaleTimeString(windowLanguage(), { hour: "numeric", minute: "2-digit" });

export function AlphaRoom({ props }: { props: { bot: BotRef } }) {
  const api = usePluginApi();
  const shell = api.shell;
  const bot = useBot(props.bot);
  const seen = useSeen(bot?.mainSession);
  const stage = useStageState();
  const [win, setWin] = useState<ShellState | undefined>();
  const styled = useRef(false);
  const dark = useDark();
  useEffect(() => {
    if (styled.current) return;
    styled.current = true;
    const el = document.createElement("style");
    el.textContent = CSS;
    document.head.append(el);
  }, []);
  // The window's state: the sidebar beside her tab (its measured width sizes her room) and how far the window's own buttons reach.
  useEffect(() => shell?.watch?.(setWin), [shell]);

  const tool = seen.tool;
  const running = bot?.state === "thinking" || tool?.status === "running";
  const lang = windowLanguage();
  const now = useMemo(() => {
    if (seen.waiting) return { title: roomText("alpha.room.waiting"), sub: roomText("alpha.room.need") };
    const act = stage.activity;
    if (act?.kind === "celebrate") return { title: roomText("alpha.room.celebrating"), sub: roomText("alpha.room.well") };
    if (tool && running) return { title: tool.title ?? NOW[tool.name] ?? roomText("alpha.room.using", { tool: tool.name.replace(/_+/g, " ") }), sub: tool.detail || "" };
    if (act?.kind === "thinking") return { title: roomText("alpha.room.thinking"), sub: "" };
    if (act?.kind === "tool") return { title: roomText("alpha.room.working"), sub: act.label };
    if (tool?.status === "failed") return { title: roomText("alpha.room.failed"), sub: tool.detail };
    if (tool) return { title: roomText("alpha.room.done"), sub: roomText("alpha.room.last", { tool: (NOW[tool.name] ?? tool.name).toLowerCase(), detail: tool.detail ?? "" }).trim() };
    return { title: roomText("alpha.room.ready"), sub: roomText("alpha.room.ask") };
  }, [seen, tool, running, stage.activity, lang]);

  const state = bot?.state ?? "idle";
  const width = useWindowWidth();
  const size = roomSize(tabWidth(width, win));
  // "So far today": what her conversation shows for today (by each event's own time) and, where it counted today, the stage's own tally (a turn's end and a tool's end it saw);
  // the larger of the two, so a day's older tally never shows and a hook that was refused in a burst never undercounts.
  const kept = stage.tally?.day === localDay() ? stage.tally : undefined;
  const counts = { replies: Math.max(seen.today.replies, kept?.turns ?? 0), tools: Math.max(seen.today.tools, kept?.tools ?? 0), files: seen.today.files };
  const night = DARK_SCENES.has(stage.scene) || dark;
  const pin = stage.pinned[stage.pinned.length - 1];
  const tally = (n: number, one: string, many: string) => (
    <li><b>{n}</b><span>{n === 1 ? one : many}</span></li>
  );
  return (
    <div className="rm" data-size={size} data-state={state} data-dark={night || undefined} style={{ "--rm-title-left": `${controlsInset(win) + TOGGLE_PX + TOGGLE_GAP_PX}px` } as CSSProperties} aria-label={roomText("alpha.room.title")}>
      <div className="rm__fore" data-slot="foreground" aria-hidden="true"><Grass scene={stage.scene} dark={night} className="rm__grass" /></div>
      <header className="rm__title">
        <h1 className="rm__name">{props.bot.name}</h1>
        <div className="rm__status" title={bot?.model ? roomText("alpha.room.model", { name: bot.model }) : undefined}><i className="rm__dot" />{WORDS[state] ?? state}</div>
        {bot?.credit ? <div className="rm__credit" dir="auto" title={bot.credit}>{bot.credit}</div> : null}
        <div className="rm__chips">
          <span className="rm__chip">{night ? MOON : SUN}{stage.scene === "meadow" ? (night ? roomText("alpha.room.night") : roomText("alpha.room.day")) : (SCENE_NAMES[stage.scene] ?? stage.scene)}</span>
          <span className="rm__chip">{HEART}{roomText("alpha.room.mood")} <b>{MOOD_NAMES[stage.mood] ?? stage.mood}</b></span>
        </div>
      </header>
      <div className="rm__left">
        {pin ? <div className="rm__pin"><p>{pin.text}</p><small>{pin.at === undefined ? roomText("alpha.room.pinned") : roomText("alpha.room.pinnedAt", { time: clock(pin.at) })}</small></div> : null}
        <section className="rm__today" aria-label={roomText("alpha.room.today")}>
          <h3>{roomText("alpha.room.today")}</h3>
          <ul>{tally(counts.replies, roomText("alpha.room.reply"), roomText("alpha.room.replies"))}{tally(counts.tools, roomText("alpha.room.tool"), roomText("alpha.room.tools"))}{tally(counts.files, roomText("alpha.room.file"), roomText("alpha.room.files"))}</ul>
        </section>
      </div>
      <aside className="rm__say" data-attention={seen.waiting || undefined} aria-label={roomText("alpha.room.now")}>
        <small>{running || seen.waiting ? <i /> : null}{roomText("alpha.room.now")}</small>
        <p>{now.title}</p>
        {now.sub ? <em dir="auto" title={now.sub}>{now.sub}</em> : null}
      </aside>
    </div>
  );
}
