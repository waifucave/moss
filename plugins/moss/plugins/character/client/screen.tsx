// The figure on the person's screen: a see-through window of its own (`app.surface` "on-screen") that holds the figure and nothing else.
//
// * The window is the core's (`window.moves`): it goes where the person drags it, keeps its place and size for each display, never
//   takes the keyboard, and shows only while MOSS or MOSS Code runs. This part says how large it is, what shape takes clicks, and
//   whether it is wanted.
// * Whose figure: a bot the person gave a character (the bot's own settings, on its look page in MOSS: `botFigure`, and `botOnScreen`).
//   One at a time: of several, the bot that was last at work or in talk, or the one that always stays (`botStays`). With none, the
//   person's figure of the plugin's Settings, when that is on (`onScreen`).
// * It stands on the screen's lower edge and slides along it; one whose drawing is whole (its pack says `stands: "anywhere"`) goes anywhere.
// * It does what its bot does, by the activity feed, which the bot's face in MOSS is drawn from too.
// * The window is there only while the person's figure or a bot's is switched on here (`when.anySetting`), whichever part of MOSS woke first.
import { useMenu, usePluginApi, useSurface, useSurfaceEnvironment, type MenuItem } from "@waifucave/moss-plugin-sdk/ui";
import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent, type PointerEvent } from "react";
import { useSetting } from "./choice";
import { Figure, useActivity, type OnScreen } from "./figure";
import { shapeOfBox, type FigureBox } from "./figure-cues";
import { followed, type ActivityView } from "./mood";
import { S } from "./strings";
import { given } from "../shared/none";

/** The window before the figure's own proportions are known, in CSS pixels; then as high as this, and at most this wide. */
export const SCREEN_SIZE = { width: 260, height: 340 } as const;
export const SCREEN_WIDEST = 560;
/** The window's sizes, as factors of the one above. */
export const SIZES = [["small", 0.65], ["medium", 1], ["large", 1.5], ["largest", 2.2]] as const;
const sizeWord = { small: () => S.sizeSmall, medium: () => S.sizeMedium, large: () => S.sizeLarge, largest: () => S.sizeLargest };
const NOWHERE = { columns: 1, rows: 1, cells: "0" } as const;

/** The window's size for a figure that stands so in it: its own proportions, so no more of the screen is held than it needs. */
export function windowSize(box: FigureBox | undefined): { width: number; height: number } {
  const f = box?.figure;
  if (f === undefined || box?.estimated === true || f.width < 8 || f.height < 8) return { ...SCREEN_SIZE };
  // A little air over and beside it, for what moves.
  const shape = Math.min(3, Math.max(0.3, (f.width * 1.06) / (f.height * 1.08)));
  const width = SCREEN_SIZE.height * shape;
  return width <= SCREEN_WIDEST ? { width: Math.round(width), height: SCREEN_SIZE.height } : { width: SCREEN_WIDEST, height: Math.round(SCREEN_WIDEST / shape) };
}

export interface ScreenBot { id: string; figure: string; stays: boolean }

/** The bots the person gave a character that may stand on the screen. */
function useScreenBots(activity: readonly ActivityView[]): ScreenBot[] | undefined {
  const api = usePluginApi();
  const ids = useMemo(() => [...new Set(activity.filter((a) => a.subject.kind === "bots").map((a) => a.subject.id))].sort().join("\n"), [activity]);
  const [bots, setBots] = useState<ScreenBot[] | undefined>(undefined);
  useEffect(() => {
    let live = true;
    let turn = 0;
    const of = <T,>(key: string, bot: string) => api.settings.get<T>(key, { bot }).catch(() => undefined);
    const read = async () => {
      const mine = ++turn;
      const rows = await Promise.all((ids === "" ? [] : ids.split("\n")).map(async (id) => ({ id, figure: given(await of<string>("botFigure", id)), on: (await of<boolean>("botOnScreen", id)) === true, stays: (await of<boolean>("botStays", id)) === true })));
      if (live && mine === turn) setBots((was) => { const now = rows.filter((r) => r.on && r.figure !== "").map(({ id, figure, stays }) => ({ id, figure, stays })); return JSON.stringify(was) === JSON.stringify(now) ? was : now; });
    };
    const stop = api.settings.watch(null, (key) => { if (key.startsWith("bot")) void read(); });
    void read();
    return () => { live = false; stop(); };
  }, [api, ids]);
  return bots;
}

/** The bot whose character stands on the screen: among those that always stay, else among all, the one last at work or in talk. One that
 *  only fell asleep or came to rest takes nobody's place: `was` stays then. */
export function whoStands(bots: readonly ScreenBot[], activity: readonly ActivityView[], was: string | undefined): ScreenBot | undefined {
  const stay = bots.filter((b) => b.stays);
  const from = stay.length > 0 ? stay : bots;
  const seen = activity.filter((a) => a.subject.kind === "bots" && from.some((b) => b.id === a.subject.id));
  const last = followed(seen.filter((a) => a.state !== "idle" && a.state !== "asleep"), undefined)?.subject.id ?? (from.some((b) => b.id === was) ? was : followed(seen, undefined)?.subject.id);
  return from.find((b) => b.id === last) ?? from[0];
}

/** Each figure's parts as the person left them (the setting `parts`, a JSON map by figure). */
export function partsOf(raw: unknown, figure: string | undefined): Record<string, boolean> {
  if (typeof raw !== "string" || raw === "" || figure === undefined) return {};
  try {
    const own = (JSON.parse(raw) as Record<string, unknown> | null)?.[figure];
    return own !== null && typeof own === "object" ? Object.fromEntries(Object.entries(own as Record<string, unknown>).filter((e): e is [string, boolean] => typeof e[1] === "boolean").slice(0, 200)) : {};
  } catch {
    return {};
  }
}

export function FigureOnScreen() {
  const api = usePluginApi();
  const surface = useSurface();
  const menu = useMenu();
  const zoom = useSurfaceEnvironment()?.zoom ?? 1;
  const general = useSetting<boolean>("onScreen");
  const activity = useActivity(true);
  const bots = useScreenBots(activity);
  const overFullScreen = useSetting<boolean>("overFullScreen") === true;
  const inPictures = useSetting<boolean>("inPictures") === true;
  const parts = useSetting<string>("parts");
  const [now, setNow] = useState<Parameters<OnScreen["heard"]>[0] | undefined>(undefined);
  const known = general !== undefined && bots !== undefined;
  const stood = useRef<string | undefined>(undefined);
  const own = useMemo(() => whoStands(bots ?? [], activity, stood.current), [bots, activity]);
  stood.current = own?.id;
  const on = own !== undefined || general === true;

  useEffect(() => { surface({ overFullScreen, inPictures }); }, [surface, overFullScreen, inPictures]);
  // Shown once its shape is known: until then it would take clicks where nothing stands.
  const size = windowSize(now?.box);
  const whole = now?.whole === true;
  // One that can't be drawn isn't shown at all (its bot's look page says why), nor is a window with no figure to draw.
  const failed = now?.failed !== undefined || now?.nothing === true;
  useEffect(() => {
    if (!known) return;
    surface({ visible: on && !failed, stands: !whole, ...size });
  }, [surface, known, on, failed, whole, size.width, size.height]);
  const mask = now?.shape ?? (now?.box === undefined ? undefined : shapeOfBox(now.box));
  useEffect(() => { surface({ mask: mask ?? NOWHERE }); }, [surface, mask]);
  // Turned on again while it was put away: that is the person calling it back.
  const wanted = (general === true ? 1 : 0) + (bots?.length ?? 0);
  const before = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (!known) return;
    if (before.current !== undefined && wanted > before.current) surface({ away: false });
    before.current = wanted;
  }, [surface, known, wanted]);
  // Its parts as they were left, once its model is there.
  const names = now?.names;
  const left = partsOf(parts, now?.id);
  useEffect(() => {
    if (names === undefined || now === undefined) return;
    for (const o of names.outfits) if (left[o.name] !== undefined && left[o.name] !== o.on) now.play({ type: "outfit", part: o.name, on: left[o.name]! });
  }, [JSON.stringify(left), names === undefined]);

  const heard = useCallback<OnScreen["heard"]>((v) => setNow(v), []);
  const screen = useMemo<OnScreen>(() => ({ ...(own !== undefined ? { bot: own.id, figure: own.figure } : {}), heard }), [own?.id, own?.figure, heard]);
  // Whose chat the menu opens: the bot's whose figure it is, else the bot it follows now.
  const last = own === undefined ? followed(activity, undefined) : undefined;
  const chat = own?.id ?? (last?.subject.kind === "bots" ? last.subject.id : undefined);
  const chatName = activity.find((a) => a.subject.kind === "bots" && a.subject.id === chat)?.name ?? chat;

  const press = (e: PointerEvent) => { if (e.button === 0 && e.isPrimary) surface({ move: true }); };
  const open = async (e: MouseEvent) => {
    e.preventDefault();
    const items: MenuItem[] = [
      ...(chat !== undefined ? [{ id: "chat", label: S.menuChat(chatName ?? chat), opens: { kind: "bot" as const, bot: chat } }] : []),
      { label: S.menuSize, submenu: SIZES.map(([k, z]) => ({ id: `size:${z}`, label: sizeWord[k](), type: "checkbox" as const, checked: Math.abs(zoom - z) < 0.01 })) },
      ...(names !== undefined && names.outfits.length > 0 ? [{ label: S.menuParts, submenu: names.outfits.slice(0, 60).map((o) => ({ id: `part:${o.name}`, label: o.name, type: "checkbox" as const, checked: o.on })) }] : []),
      { type: "separator" },
      { id: "hide", label: S.menuHide },
      { id: "off", label: S.menuOff },
      { type: "separator" },
      { id: "where", label: S.menuWhere, enabled: false },
    ];
    const picked = await menu(items, { x: e.clientX, y: e.clientY }).catch(() => null);
    if (picked === null) return;
    if (picked === "hide") surface({ away: true });
    else if (picked === "off") void (own !== undefined ? api.settings.set("botOnScreen", false, { bot: own.id }) : api.settings.set("onScreen", false)).catch(() => undefined);
    else if (picked.startsWith("size:")) surface({ zoom: Number(picked.slice(5)) });
    else if (picked.startsWith("part:") && now?.id !== undefined) {
      const part = picked.slice(5), was = names?.outfits.find((o) => o.name === part);
      if (was === undefined) return;
      now.play({ type: "outfit", part, on: !was.on });
      let all: Record<string, unknown> = {};
      try { all = (JSON.parse(parts ?? "{}") as Record<string, unknown> | null) ?? {}; } catch { /* a new map */ }
      void api.settings.set("parts", JSON.stringify({ ...all, [now.id]: { ...left, [part]: !was.on } })).catch(() => undefined);
    }
  };
  if (!on) return null;
  return (
    <div className="cl-figure-screen">
      <Figure key={own?.id ?? ""} place="screen" screen={screen} />
      <div className="cl-figure-screen__hold" role="img" aria-label={S.onScreenLabel(now?.name ?? "")} onPointerDown={press} onContextMenu={(e) => void open(e)} />
    </div>
  );
}
