// The bots' living faces, for any plugin and for MOSS's own window (spec revision 20, §9.5 "Bots and the other program").
// The kit (`living-bots`, moved here from `apps/moss/src/window/faces`) draws one bot per name; `FaceCanvas` is the canvas
// MOSS's lists, conversation and settings draw, and `BotFace` (in `../marks`) is the same canvas over `bot.records`' pins.
// This entry is its own export (`@waifucave/moss-plugin-sdk/ui/faces`) so a window that draws only faces (MOSS's) takes
// the kit and this component, not the plugin runtime.
import { useEffect, useLayoutEffect, useRef } from "react";
import { contrastRatio } from "../../catalogs/tokens";
import type { BotFace as FacePins } from "@waifucave/moss-protocol";
import { FRAME, NEUTRAL, makeBot, type Bot, type BotOptions, type Handle, type Mood } from "./living-bots";
import { faceMotion, mount } from "./ticker";

export { MATERIALS } from "./materials";
export {
  COLORS,
  EYES,
  FRAME,
  MOODS,
  NEUTRAL,
  PALETTE,
  SHAPES,
  TEMPERS,
  botSVG,
  eyeOf,
  lookAt,
  makeBot,
  poke,
  poseOf,
  render,
  setMood,
  step,
  toneOf,
  wake,
  type Bot,
  type BotOptions,
  type ColorName,
  type EyePlace,
  type Eyes,
  type Handle,
  type Life,
  type Mood,
  type MountOptions,
  type Pose,
  type Shape,
  type StillOptions,
  type Temper,
  type View,
} from "./living-bots";
export {
  ASLEEP_INTERVAL_MS,
  BLINK_HOLD_MS,
  IDLE_INTERVAL_MS,
  POKE_ACTIVE_MS,
  TRANSITION_MS,
  createFaceTicker,
  mount,
  type FaceTicker,
  type TickerClock,
} from "./ticker";

export { faceMotion };

/** A bot's colour for a stylesheet. The neutral bot's follows the element's own light or dark. */
export function faceCss(bot: Pick<Bot, "color" | "colorName">): string {
  return bot.colorName === NEUTRAL[0] ? `light-dark(${NEUTRAL[1].color}, ${NEUTRAL[2].color})` : bot.color;
}

function dark(): boolean {
  return typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches;
}

/** The colour the face stands on (a sleeping bot fades toward it): the list's grey in the list, the page's own white or
 *  black elsewhere, read from the theme's tokens so the two never drift apart. */
function surfaceColor(where: "list" | "page" | "header" | undefined): string {
  const fallback = dark() ? "#1A1A1A" : "#F7F7F7";
  if (typeof getComputedStyle !== "function" || typeof document === "undefined") return fallback;
  const v = getComputedStyle(document.documentElement).getPropertyValue(where === "list" || where === undefined ? "--list-bg" : "--bg").trim();
  return v === "" ? fallback : v;
}

/** How a canvas `size` wide draws this bot `body` long at its longest: the kit draws a body at `FRAME` of its square. */
export function fitBody(name: string, traits: BotOptions, size: number, body: number): { scale: number; eyesAt: number } {
  const bot = makeBot(name, traits);
  return { scale: (body * 1000) / (size * FRAME * 2 * Math.max(bot.ax, bot.ay)), eyesAt: body };
}

export interface FaceCanvasProps {
  name: string;
  face?: FacePins | undefined;
  mood: Mood;
  size: number;
  surface?: "list" | "page" | "header";
  /** Draw the bot this long at its longest side, whatever its shape, in the canvas's middle: for bots standing in one column, as
   *  the iPhone's side panel has them. The rest of the canvas is room to move. Without it a bot fills its share of the canvas. */
  body?: number;
  /** Override theme darkness (for always-dark surfaces such as the island and the Dispatch pill). */
  dark?: boolean;
}

/** A bot's living face (spec §6.9): the kit's bot for its name, or for the traits the person pinned in its record, in the
 *  mood the activity feed says. The kit runs every face on the page from one loop, rests a face while it is off screen,
 *  and leaves out jumps and turns for people who ask their system for less motion. A mood is shown by motion alone, so every
 *  place that shows a face also says the mood in words. */
export function FaceCanvas(props: FaceCanvasProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const handle = useRef<Handle | null>(null);
  const f = props.face;
  const traits = {
    ...(f?.material !== undefined ? { material: f.material } : {}),
    ...(f?.shape !== undefined ? { shape: f.shape as never } : {}), ...(f?.color !== undefined ? { color: f.color } : {}),
    ...(f?.eyes !== undefined ? { eyes: f.eyes as never } : {}), ...(f?.temper !== undefined ? { temper: f.temper as never } : {}),
    // The seed the bot's look was made from (kept in its record), so a renamed bot is drawn as it was; none: its name's.
    ...(f?.seed !== undefined ? { seed: f.seed } : {}),
  };
  const key = `${props.name}|${f?.shape ?? ""}|${f?.color ?? ""}|${f?.eyes ?? ""}|${f?.temper ?? ""}|${f?.seed ?? ""}|${f?.material ?? "flat"}`;
  // Before the page is painted, so the face is in the same frame as what stands beside it.
  useLayoutEffect(() => {
    const c = canvas.current;
    if (c === null) return;
    const d = props.dark ?? dark();
    // The surface behind the face, so a sleeping bot fades toward it.
    const surface = props.dark === true ? "#000000" : surfaceColor(props.surface);
    const h = mount(c, props.name, { ...traits, mood: props.mood, ...(props.body !== undefined ? fitBody(props.name, traits, props.size, props.body) : { scale: 1.2 }), dark: d, surface, ...(faceMotion.calm !== undefined ? { calm: faceMotion.calm } : {}) });
    handle.current = h;
    const scheme = props.dark === undefined && typeof matchMedia === "function" ? matchMedia("(prefers-color-scheme: dark)") : null;
    const onScheme = () => h.set({ dark: dark(), surface: surfaceColor(props.surface) });
    scheme?.addEventListener("change", onScheme);
    return () => {
      scheme?.removeEventListener("change", onScheme);
      h.destroy();
      handle.current = null;
    };
    // The kit's bot is made once per name and pinned traits; the mood changes below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, props.dark, props.size, props.body]);
  useEffect(() => {
    handle.current?.setMood(props.mood);
  }, [props.mood]);
  useEffect(() => {
    if (faceMotion.calm !== undefined) handle.current?.set({ calm: faceMotion.calm });
  });
  // The name is said beside the face, so the canvas is decoration for a screen reader.
  return <canvas ref={canvas} data-face={props.name} data-material-fill={f?.material ?? "flat"} {...(f?.shape !== undefined ? { "data-pin-shape": f.shape } : {})} {...(f?.color !== undefined ? { "data-pin-color": f.color } : {})} {...(f?.eyes !== undefined ? { "data-pin-eyes": f.eyes } : {})} {...(f?.seed !== undefined ? { "data-face-seed": String(f.seed) } : {})} data-mood={props.mood} aria-hidden="true" className={`face face--${props.surface ?? "list"}`} style={{ width: props.size, height: props.size }} />;
}

/** A custom face fill stays exactly as pinned. Choose the higher-contrast ink,
 * and move only standalone text towards the readable end of each theme. */
export function faceAccentPaint(fill: string) {
  if (!/^#[a-f0-9]{6}$/i.test(fill)) return undefined;
  const dark = "#000000", light = "#FFFFFF";
  const ink = contrastRatio(fill, dark)! > contrastRatio(fill, light)! ? dark : light;
  const readable = (paper: string, end: number, least = 4.5) => {
    const channels = [1, 3, 5].map(i => parseInt(fill.slice(i, i + 2), 16));
    for (let i = 0; i <= 20; i++) {
      const colour = "#" + channels.map(c => Math.round(c + (end - c) * i / 20).toString(16).padStart(2, "0")).join("");
      if (contrastRatio(colour, paper)! >= least) return colour;
    }
    return end ? light : dark;
  };
  return { fill, ink, light: readable("#E3E3E3", 0), dark: readable("#373737", 255),
    /** A thin line in the colour (a choice's rim): 3 to 1 is enough for it. */
    rimLight: readable("#E3E3E3", 0, 3), rimDark: readable("#373737", 255, 3) };
}
