// The figure, wherever this plugin shows it (a panel beside a session, a window on the screen): one figure at a time,
// drawn by the renderer of its format through this plugin's own UI spot `moss.character.renderer`, keyed by format.
//
// * The renderer is sent `{ mount, cue }` and sends back `{ mount, names?, box? }` (point messages on that spot); each
//   drawing has its own `mount`, so two places showing the figure never take each other's words.
// * A controller (a plugin with an entry in `moss.character.figure`) sends cues; each is judged here against what the
//   renderer declared (`moss.character.formats`) and the names its model has, answered `{ result }`, and played when it
//   can be. What the model has and where the figure stands go to the controllers as they change (`{ catalogue, box }`).
// * On the screen the renderer is asked for the figure's shape too (`shape` among its props), and answers `{ mount, shape }`: the window
//   lets clicks through wherever nothing is drawn (`screen.tsx`).
// * The activity feed moves it (`mood.ts`): the session it is shown beside, or on the screen the most recent change
//   among sessions (and bots, when the person lets it follow them).
// * In a test or acceptance build its root carries which figure it shows (`data-figure`), what it follows (`data-activity`) and the last cue it sent.
import type { HostMessageCall, PointMessage } from "@waifucave/moss-plugin-sdk";
import { Spot, usePluginApi } from "@waifucave/moss-plugin-sdk/ui";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { FIGURE_POINT, RENDERER_SPOT, useFigure, useSetting, type FigureChoice, type FormatDecl } from "./choice";
import { boxOrDefault, catalogueOf, cleanFigureBox, cleanFigureCue, cleanFigureNames, cleanFigureShape, judgeCue, type FigureBox, type FigureCue, type FigureCueResult, type FigureNames, type FigureReport, type FigureShape } from "./figure-cues";
import { cuesFor, followed, merge, type ActivityView, expressionOf, HOLD_MS, RESTING_MORE_MS, RESTING_MS, restingMotion } from "./mood";
import { abilities, failureOf } from "../shared/none";
import { BotPortrait } from "./portrait";
import { S } from "./strings";

declare const __MOSS_TEST_BUILD__: string | false | undefined;
declare const __MOSS_ACCEPTANCE_BUILD__: string | false | undefined;
const marked = (): boolean => (typeof __MOSS_TEST_BUILD__ === "string" && __MOSS_TEST_BUILD__ !== "") || (typeof __MOSS_ACCEPTANCE_BUILD__ === "string" && __MOSS_ACCEPTANCE_BUILD__ !== "");

/** How the figure is framed, as the renderer's `framing` prop: the theme's `--moss-avatar-framing` (`full`, `bust`,
 *  `waist`, or `face`: the face and a little more, down to about the collar, for a circle), `--moss-avatar-crop` (0.2 to 1) and `--moss-avatar-headroom` (0 to 0.6; 0.03 when it says none), each only
 *  when valid. CSS variables do not cross into a renderer's own frame, so they are read here and handed over as data. */
export interface FigureFraming { mode?: "full" | "bust" | "face" | "waist"; crop?: number; headroom?: number }

export function readFraming(style: { getPropertyValue(name: string): string }): FigureFraming | undefined {
  const mode = style.getPropertyValue("--moss-avatar-framing").trim();
  const num = (n: string): number => Number.parseFloat(style.getPropertyValue(n));
  const show = num("--moss-avatar-crop");
  const headroom = num("--moss-avatar-headroom");
  const out: FigureFraming = {
    ...(mode === "full" || mode === "bust" || mode === "face" || mode === "waist" ? { mode } : {}),
    ...(Number.isFinite(show) && show >= 0.2 && show <= 1 ? { crop: show, headroom: Number.isFinite(headroom) && headroom >= 0 && headroom <= 0.6 ? headroom : 0.03 } : {}),
  };
  return Object.keys(out).length > 0 ? out : undefined;
}

function useFraming(el: HTMLElement | null): FigureFraming | undefined {
  const [framing, setFraming] = useState<FigureFraming | undefined>(undefined);
  useEffect(() => {
    if (!el || typeof getComputedStyle !== "function") return;
    const read = () => setFraming((was) => {
      const now = readFraming(getComputedStyle(el));
      return JSON.stringify(was) === JSON.stringify(now) ? was : now;
    });
    read();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, [el]);
  return framing;
}

const lessMotion = (): MediaQueryList | undefined => (typeof matchMedia === "function" ? matchMedia("(prefers-reduced-motion: reduce)") : undefined);
const followLess = (heard: () => void): (() => void) => {
  const m = lessMotion();
  m?.addEventListener?.("change", heard);
  return () => m?.removeEventListener?.("change", heard);
};
/** The person asked their computer for less motion; a change of it counts at once. The figure stands still then: its expression and a blink stay. */
export const useLessMotion = (): boolean => useSyncExternalStore(followLess, () => lessMotion()?.matches === true, () => false);

/** The activity feed this figure follows: the kinds it reads, kept current. (A bot's own figure reads the bots' alone: every kind is two of the calls a second
 *  all of this plugin's pages share.) */
export function useActivity(bots: boolean, sessions = true): ActivityView[] {
  const api = usePluginApi();
  const [all, setAll] = useState<ActivityView[]>([]);
  useEffect(() => {
    let live = true;
    const kinds = [...(sessions ? ["sessions" as const] : []), ...(bots ? ["bots" as const] : [])];
    const stops: (() => void)[] = [];
    for (const kind of kinds) {
      // Subscribe first, then list: a change between the list's answer and the subscription taking effect would be lost.
      const stop = api.activity?.watch(kind, (a) => live && setAll((was) => merge(was, a as unknown as ActivityView)));
      if (stop !== undefined) stops.push(stop);
      void api.activity?.list(kind).then((list) => live && setAll((was) => (list as unknown as ActivityView[]).reduce(merge, was)), () => undefined);
    }
    return () => { live = false; for (const s of stops) s(); };
  }, [api, bots, sessions]);
  return all;
}

/** The event this plugin's host half sends its figures for its tools (`server/index.ts`). */
export const TOOL_EVENT = "figure-tool";

/** Whether a figure shown at `place` (beside `session`, for a panel) takes a tool call made by `call`'s session. */
export function figureTakesCall(at: { place: "panel" | "screen" | "head"; session?: string; followBotsSetting: boolean; bot?: string }, call: HostMessageCall | undefined): boolean {
  if (call === undefined) return false;
  // A bot's own figure is that bot's to move.
  if (at.bot !== undefined) return (call.kind === "bot" || call.kind === "side-thread") && call.bot === at.bot;
  // A bot's call (MOSS's conversations) moves the figure in MOSS Code only while the person lets it follow bots.
  if (call.kind === "bot" || call.kind === "side-thread") return at.followBotsSetting;
  // A coding session's: the panel beside that session, and the figure on the screen.
  return at.place === "screen" || (at.session !== undefined && call.session === at.session);
}

/** (A credit its licence asks for has no room there: the character's own licence stands beside its name where it is picked.)
 *  The pictures a second of a small figure beside a conversation: enough for its size, and never under 10 while it moves. */
const HEAD_FPS = { quiet: 30, typing: 20, calm: 15, speaking: 30 };
/** And of one in the sidebar, a face among others. */
const SMALL_FPS = { quiet: 12, typing: 12, calm: 12, speaking: 15 };

/** What a small figure's textures may take of the graphics memory, in MiB. */
export const SMALL_TEXTURES = 96;

/** How often, and how many times, the figure asks its renderer to say its names again before they arrive. */
const ASK_EVERY_MS = 1_000;
const ASK_TIMES = 15;
/** How long what the controllers are told waits for more of it. */
const TELL_MS = 300;
/** The longest a model may take to load. */
export const LOAD_MS = 60_000;

/** The renderer drawing this mount: what it reported (its names and box), and how to send it a cue. */
function useRendererLink(mount: string, format: FormatDecl | undefined): { report: FigureReport | undefined; shape: FigureShape | undefined; failed: string | undefined; cue(c: FigureCue): void } {
  const api = usePluginApi();
  const [names, setNames] = useState<FigureNames | undefined>(undefined);
  const [box, setBox] = useState<FigureBox | undefined>(undefined);
  const [shape, setShape] = useState<FigureShape | undefined>(undefined);
  const [failed, setFailed] = useState<string | undefined>(undefined);
  const renderer = format?.renderer;
  useEffect(() => {
    setFailed(undefined);
    setNames(undefined);
    setBox(undefined);
    setShape(undefined);
    if (renderer === undefined) return;
    return api.points.onMessage(RENDERER_SPOT, (m: PointMessage) => {
      const v = m.value as { mount?: unknown; names?: unknown; box?: unknown; shape?: unknown; failed?: unknown } | null;
      if (m.from !== renderer || v === null || typeof v !== "object" || v.mount !== mount) return;
      if (typeof v.failed === "string") setFailed(v.failed.slice(0, 300));
      // (Another model is on its way: what was drawn of the last one says nothing of it.)
      if (v.names === null) { setNames(undefined); setShape(undefined); }
      else if (v.names !== undefined) { const n = cleanFigureNames(v.names); if (n !== undefined) setFailed(undefined); if (n !== undefined) setNames((was) => (JSON.stringify(was) === JSON.stringify(n) ? was : n)); }
      if (v.shape !== undefined) { const s = cleanFigureShape(v.shape); if (s !== undefined) setShape((was) => (was?.cells === s.cells && was.columns === s.columns ? was : s)); }
      if (v.box === null) setBox(undefined);
      else if (v.box !== undefined) { const b = cleanFigureBox(v.box); if (b !== undefined) setBox((was) => (JSON.stringify(was) === JSON.stringify(b) ? was : b)); }
    });
  }, [api, mount, renderer]);
  // This plugin may start listening after its renderer first spoke (a frame of its own loads apart, an inline one mounts
  // first): until the model's names arrive it asks the renderer to say them again, once a second for a while.
  useEffect(() => {
    if (renderer === undefined || names !== undefined || failed !== undefined) return;
    let asked = 0;
    const timer = setInterval(() => {
      if (++asked > ASK_TIMES) return clearInterval(timer);
      void api.points.send(RENDERER_SPOT, { mount, ask: "report" }, { to: renderer }).catch(() => undefined);
    }, ASK_EVERY_MS);
    return () => clearInterval(timer);
  }, [api, mount, renderer, names, failed]);
  const report = useMemo<FigureReport | undefined>(() => (format === undefined ? undefined : { format: format.format, renderer: format.renderer, capabilities: format.capabilities, ...(names !== undefined ? { names } : {}), ...(box !== undefined ? { box } : {}) }), [format, names, box]);
  return {
    report,
    shape,
    failed,
    cue: (c) => {
      if (renderer !== undefined) void api.points.send(RENDERER_SPOT, { mount, cue: c }, { to: renderer }).catch(() => undefined);
    },
  };
}

/** What its window on the screen (or the top of its bot's chat) hears of the figure, and does to it. */
export interface OnScreen {
  /** The bot whose figure it is (its own pick of figure, its own activity); none: the person's figure, which follows what `followBots` says. */
  bot?: string;
  figure?: string;
  /** One of several in the sidebar: few pictures a second. */
  small?: boolean;
  /** Its renderer is asked which cells it draws in, as on the screen: what it says is heard as `shape`. */
  shape?: boolean;
  heard(now: { id: string | undefined; name: string | undefined; /** Its drawing is whole: it may stand anywhere on the screen. */ whole: boolean; box: FigureBox | undefined; shape: FigureShape | undefined; names: FigureNames | undefined; /** Its model can't be shown, and why: it stands nowhere then. */ failed: string | undefined; /** There is no figure to draw, or nothing that draws it. */ nothing: boolean; play(cue: FigureCue): void }): void;
}

export function Figure({ place, session, screen }: { place: "panel" | "screen" | "head"; session?: string; screen?: OnScreen }) {
  const api = usePluginApi();
  const { shown: found, formats, ready } = useFigure(screen?.figure);
  // A bot whose character is gone (its plugin or its file removed) shows none, never another's, and nothing stays where it stood.
  const shown = screen?.figure !== undefined && screen.figure !== "" && found?.id !== screen.figure ? undefined : found;
  const format = shown === undefined ? undefined : formats.find((f) => f.format === shown.format);
  const mount = useMemo(() => `${place}-${Math.random().toString(36).slice(2, 10)}`, [place]);
  const link = useRendererLink(mount, format);
  // A model that isn't there after LOAD_MS is given up, and its loading with it: its bot's face stands in its place.
  const loading = shown === undefined || format === undefined || link.report?.names !== undefined || link.failed !== undefined ? undefined : `${shown.id} ${shown.version ?? ""}`;
  const [late, setLate] = useState<string | undefined>(undefined);
  useEffect(() => {
    if (loading === undefined) return;
    const t = setTimeout(() => setLate(loading), LOAD_MS);
    return () => clearTimeout(t);
  }, [loading]);
  const failed = link.failed ?? (loading !== undefined && late === loading ? S.tookTooLong : undefined);
  const reportRef = useRef(link.report);
  reportRef.current = link.report;
  const cueRef = useRef(link.cue);
  cueRef.current = link.cue;
  const less = useLessMotion(), lessRef = useRef(less);
  lessRef.current = less;
  const [el, setEl] = useState<HTMLElement | null>(null);
  const framing = useFraming(el);
  const [lastCue, setLastCue] = useState<string | undefined>(undefined);
  const send = (c: FigureCue) => {
    cueRef.current(c);
    if (marked()) setLastCue(JSON.stringify(c));
  };

  /** The wait while an expression that was chosen stands; whether any expression is on; and the state's own put on again. */
  const held = useRef<ReturnType<typeof setTimeout> | undefined>(undefined), worn = useRef(false), wear = useRef<() => void>(() => {});
  useEffect(() => () => clearTimeout(held.current), []);

  /** A cue, judged against the renderer's word and played: the plain answer (a controller's and this plugin's own tools'). */
  const play = (raw: unknown): FigureCueResult => {
    const cue = cleanFigureCue(raw);
    if (cue === undefined) return { ok: false, reason: "invalid", message: "a cue is an expression, a motion, an outfit part with on or off, the pace, or a point to look at" };
    const no = judgeCue(reportRef.current, cue);
    if (no !== undefined) return no;
    if (lessRef.current && (cue.type === "motion" || (cue.type === "lookAt" && cue.point !== null))) return { ok: false, reason: "unsupported", message: "the person asked this computer for less motion, so the figure stands still; its expressions still show" };
    send(cue);
    // One that was chosen stands for a while, whatever the state does meanwhile (or until the next); then the state's own is back.
    if (cue.type === "expression") {
      worn.current = true;
      clearTimeout(held.current);
      held.current = setTimeout(() => { held.current = undefined; wear.current(); }, HOLD_MS);
    }
    return { ok: true };
  };
  const playRef = useRef(play);
  playRef.current = play;

  // Controllers: their cues judged and played, each answered; what the figure has goes to them as it changes.
  useEffect(() => api.points.onMessage(FIGURE_POINT, (m: PointMessage) => {
    const raw = m.value as { cue?: unknown; id?: unknown } | null;
    const id = typeof raw?.id === "string" && raw.id.length <= 64 ? raw.id : undefined;
    void api.points.send(FIGURE_POINT, { ...(id !== undefined ? { id } : {}), result: playRef.current(raw?.cue ?? raw) }, { to: m.from }).catch(() => undefined);
  }), [api]);

  // This plugin's own tools (its host half's `figure` server): a coding session's call reaches the panel beside it and
  // the figure on the screen; a bot's, any figure, but only while the person lets it follow bots. The answer goes back to the host half, which tells the caller.
  const followBotsSetting = useSetting<boolean>("followBots") !== false;
  const bot = screen?.bot;
  const toolRef = useRef({ place, session, followBotsSetting, bot });
  toolRef.current = { place, session, followBotsSetting, bot };
  useEffect(() => api.host.on(TOOL_EVENT, (data, call) => {
    const v = data as { id?: unknown; cue?: unknown; status?: unknown } | null;
    if (typeof v?.id !== "string" || !figureTakesCall(toolRef.current, call)) return;
    const result = v.status === true ? { ok: true, catalogue: catalogueOf(reportRef.current) ?? null } : playRef.current(v.cue);
    void api.host.call("answered", { id: v.id, result }).catch(() => undefined);
  }), [api]);
  const catalogue = useMemo(() => JSON.stringify({ catalogue: catalogueOf(link.report) ?? null, box: boxOrDefault(link.report?.box) ?? null }), [link.report]);
  // What the model has is told at once; what changes around it (nothing known yet, where the figure stands) together, in one word.
  const toldNames = useRef<FigureNames | undefined>(undefined), modelNames = link.report?.names;
  useEffect(() => {
    const tell = (): void => void api.points.send(FIGURE_POINT, JSON.parse(catalogue)).catch(() => undefined);
    if (modelNames !== undefined && modelNames !== toldNames.current) { toldNames.current = modelNames; return tell(); }
    toldNames.current = modelNames;
    const t = setTimeout(tell, TELL_MS);
    return () => clearTimeout(t);
  }, [api, catalogue, modelNames]);

  // The activity feed: the session beside it, or on the screen the latest change (bots too, when the person allows).
  const followBots = (followBotsSetting || bot !== undefined) && place !== "panel";
  const activity = useActivity(followBots, bot === undefined);
  const now = bot !== undefined ? activity.find((a) => a.subject.kind === "bots" && a.subject.id === bot) : followed(activity, place === "panel" ? session : undefined);
  const state = now?.state;
  // Another turn's end is played too, though the state drawn before it was an end already.
  const end = state === "done" ? now?.ends : undefined;
  const names = link.report?.names;
  const canPace = format?.capabilities.includes("pace") === true;
  // Keyed by the format's NAME, never the object: `useFigure` makes the format list again at every render, so keyed by the object
  // this ran at every render and sent every cue each time; each cue makes the renderer report (names, box), which renders again,
  // which sent the cues again: a loop that held the plugin at its calls-per-second cap and starved its other reads (the pick
  // changing to another renderer's format never took).
  const formatName = format?.format;
  const hasFormat = format !== undefined;
  const states = shown?.states, packSays = JSON.stringify(states);
  wear.current = () => {
    const own = state === undefined ? undefined : expressionOf(state, names, states);
    if (own !== undefined) send({ type: "expression", name: own });
    else if (worn.current) send({ type: "rest" });
    worn.current = own !== undefined;
  };
  useEffect(() => {
    if (state === undefined || !hasFormat) return;
    for (const c of cuesFor(state, names, canPace, states)) if (c.type !== "expression" && !(c.type === "motion" && lessRef.current)) send(c);
    if (held.current === undefined) wear.current();
    // A new state (or a model that loaded) plays its cues once.
  }, [state, end, names, canPace, formatName, hasFormat, packSays]);
  // At rest it does one of its small movements now and then, where its pack names some for that.
  useEffect(() => {
    if (less || state !== "idle" || restingMotion(names, states) === undefined) return;
    let timer: ReturnType<typeof setTimeout>;
    const next = (): void => { timer = setTimeout(() => { const name = document.hidden ? undefined : restingMotion(names, states); if (name !== undefined) send({ type: "motion", name }); next(); }, RESTING_MS + Math.random() * RESTING_MORE_MS); };
    next();
    return () => clearTimeout(timer);
  }, [less, state, names, packSays]);
  // What a bot's own character can do is kept for the bot, who is told of it (the host half's `body`): said once by each figure, so two environments with
  // another version of a model don't answer each other.
  const saidCan = useRef<string | undefined>(undefined);
  const canDo = names === undefined || shown === undefined ? undefined : abilities(shown.id, names), keptCan = useSetting<string>("botFigureHas", bot);
  useEffect(() => {
    if (bot === undefined || keptCan === undefined || canDo === undefined || canDo === saidCan.current || shown?.id !== screen?.figure) return;
    saidCan.current = canDo;
    if (canDo !== keptCan) void api.settings.set("botFigureHas", canDo, { bot }).catch(() => undefined);
  }, [api, bot, canDo, keptCan, shown?.id, screen?.figure]);

  // Its window on the screen fits itself around it and offers its parts.
  const heard = useRef(screen?.heard);
  heard.current = screen?.heard;
  const { box, names: said } = link.report ?? {};
  useEffect(() => {
    heard.current?.({ id: shown?.id, name: shown?.name, whole: shown?.whole === true, box, shape: link.shape, names: said, failed, nothing: shown === undefined || !hasFormat, play: (c) => { playRef.current(c); } });
  }, [shown?.id, shown?.name, shown?.whole, box, link.shape, said, failed, hasFormat]);

  // Where nothing is drawn, or the face is instead, the log has why.
  const why = failed ?? (ready && shown === undefined ? "there is no figure" : ready && !hasFormat ? `nothing here draws ${shown?.format} figures` : undefined);
  useEffect(() => { if (why !== undefined) console.error(`the figure isn't drawn (${place}): ${why}`); }, [why, place]);

  // Why a bot's own character can't be shown is kept for its look page (the host half says it with the pick), each place its own word: the
  // chat's drawing and the screen's may end differently.
  const word = place === "screen" ? "botScreenFailed" : "botFigureFailed";
  const kept = useSetting<string>(word, bot);
  useEffect(() => {
    if (bot === undefined || kept === undefined || shown === undefined || shown.id !== screen?.figure) return;
    const now = failed ?? (names !== undefined ? "" : undefined);
    if (now !== undefined && failureOf(shown.id, now) !== kept) void api.settings.set(word, failureOf(shown.id, now), { bot }).catch(() => undefined);
  }, [api, bot, word, kept, shown?.id, screen?.figure, failed, names === undefined]);

  if (!ready) return null;
  if (shown === undefined && screen?.figure !== undefined && screen.figure !== "") return null;
  const portrait = shown?.portrait === undefined ? undefined : <img className="cl-figure__portrait" src={shown.portrait} alt="" />;
  return (
    <div ref={setEl} className="cl-figure" data-place={place} data-stands={place === "screen" && shown?.whole !== true ? "" : undefined} data-format={shown?.format} data-figure={marked() ? shown?.id : undefined} data-activity={marked() ? (state ?? "") : undefined} data-figure-cue={marked() ? lastCue : undefined}>
      {/* On the screen only the figure itself stands: never a word that floats there. */}
      {shown === undefined
        ? place === "screen" ? null : <p className="cl-figure__empty" role="status">{S.noFigure}</p>
        : late !== undefined && late === loading ? (place === "panel" ? <p className="cl-figure__empty" role="status">{S.tookTooLong}</p> : null)
        : <Spot name={RENDERER_SPOT} spotKey={shown.format} props={{ ...figureProps(mount, shown, framing), ...(place === "screen" || screen?.shape === true ? { shape: true } : {}), ...(place === "head" ? { maxFps: screen?.small === true ? SMALL_FPS : HEAD_FPS, credit: "never", textureBudget: screen?.small === true ? SMALL_TEXTURES / 2 : SMALL_TEXTURES } : {}), ...(less ? { reducedMotion: true } : {}), ...(bot !== undefined ? { bot } : {}) }} fallback={portrait ?? (place === "screen" ? null : <p className="cl-figure__empty" role="status">{S.noRenderer(shown.format)}</p>)} fill />}
      {bot !== undefined && shown !== undefined && format !== undefined && names !== undefined ? <BotPortrait bot={bot} choice={shown} renderer={format.renderer} /> : null}
    </div>
  );
}

export function figureProps(mount: string, c: FigureChoice, framing: FigureFraming | undefined): Record<string, unknown> {
  return { mount, src: c.src, file: c.src, format: c.format, name: c.name, ...(c.portrait !== undefined ? { portrait: c.portrait } : {}), ...(c.face !== undefined ? { face: c.face } : {}), ...(framing !== undefined ? { framing } : {}) };
}
