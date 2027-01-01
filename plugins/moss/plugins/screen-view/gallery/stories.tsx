// The screen view while a screen is watched, for the base theme's gallery (rendered in CI). Each story also presses: what runs under the picture says new
// numbers each second, and with them a line that comes and goes. The buttons must not move for it: a press is a down and an up, and one that falls across
// such a move presses nothing.
import type { SoundChoice, ViewerNumbers } from "@waifucave/moss-plugin-sdk/screen-viewer";
import { setWindowStrings } from "@waifucave/moss-plugin-sdk/ui";
import type { ReactNode } from "react";
import { ScreenView, type ScreenSources } from "../client/ScreenView";
import type { SessionHooks, SessionView } from "../client/session";
import menuCss from "../../../../../packages/plugin-sdk/src/ui/choice-menu/choice-menu.css" with { type: "text" };
import css from "../client/styles.css" with { type: "text" };
import ja from "../locales/ja.json" with { type: "json" };

export interface ScreenStory {
  id: string;
  title: string;
  width: number;
  height: number;
  theme?: string;
  render: () => ReactNode;
  ready?: () => Promise<void>;
}

const DISPLAY = { id: 1, x: 0, y: 0, width: 1024, height: 768, pixelWidth: 1024, pixelHeight: 768, scale: 1, main: true };
const NUMBERS: ViewerNumbers = { fps: 19, kbps: 900, width: 1024, height: 768, delayMs: 45, path: "lan" };
/** What a second may bring: nothing to add, each of the lines, a screen that stands still. */
const SECONDS: ViewerNumbers[] = [NUMBERS, { ...NUMBERS, limit: "quiet" }, { ...NUMBERS, fps: 8.5 }, { ...NUMBERS, fps: 0, limit: "quiet" }, { ...NUMBERS, fps: 144, delayMs: 1_250, path: "direct", limit: "shared" }];

const frame = () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
const element = (selector: string): HTMLElement => {
  const e = document.querySelector<HTMLElement>(selector);
  if (e === null) throw new Error(`${selector} isn't drawn`);
  return e;
};

/** Another environment's desktop, as far as a notice over it needs one: a bright ground, dark windows, a bar at its foot. */
function desktop(): void {
  const canvas = element(".cl-screen__canvas") as HTMLCanvasElement, c = canvas.getContext("2d")!;
  canvas.width = DISPLAY.width; canvas.height = DISPLAY.height;
  for (const [colour, x, y, w, h] of [["#c9d6cf", 0, 0, 1024, 768], ["#20262b", 90, 80, 560, 400], ["#f4f1ea", 480, 230, 440, 380], ["#8d9a93", 250, 690, 524, 62]] as const) { c.fillStyle = colour; c.fillRect(x, y, w, h); }
}

/** What the computer says while it is watched: a line that lasts, or one for a moment. */
interface Said { notice?: string; lasting?: string }
const LOCKED: Said = { lasting: "this environment is locked or showing a Windows security prompt; the view comes back when it closes" };
const BACK: Said = { notice: "the view is back" };
const REFUSED: Said = { ...LOCKED, notice: "that window runs as an administrator, or it is a Windows security screen, so it can't be controlled from here" };
const NO_ENCODER: Said = { lasting: "this Windows has no H.264 video encoder (an N edition without the Media Feature Pack); install the Media Feature Pack for smooth video" };

/** `said`: what is said while it is watched, the last of it in the picture; the watched picture and the buttons stay where they are, and what lasts covers
 *  none of the picture. `relayed`: with the relay's line too. `japanese`: in a Japanese window. */
function story(id: string, title: string, width: number, theme: string, said?: Said, relayed = false, japanese = false, soundFrom?: SoundChoice): ScreenStory {
  let hooks: SessionHooks | undefined;
  const viewer = { state: { phase: "live", relayed, stills: false, sound: "on", ...(soundFrom !== undefined ? { soundFrom } : {}) }, setSound() {}, hide() {}, show() {}, releaseAll() {}, releaseButtons() {} } as unknown as SessionView["viewer"];
  const sources: ScreenSources = {
    computers: async () => [{ name: "Studio", state: "online", hasDisplay: true }],
    start: async (_computer, _display, h) => { hooks = h; return { ok: true, display: DISPLAY, view: { viewer, session: "sr_1", close: async () => {} } }; },
  };
  return {
    id, title, width, height: 520, theme,
    render: () => {
      if (japanese) setWindowStrings({ lang: "ja", strings: ja.strings });
      return <div style={{ display: "flex", flexDirection: "column", width: "100%", height: "100%" }}><style>{menuCss}</style><style>{css}</style><ScreenView sources={sources} /></div>;
    },
    ready: async () => {
      await frame();
      element("[data-computer=Studio]").click();
      await frame();
      desktop();
      if (said !== undefined) {
        const live = { phase: "live", relayed, stills: false, sound: "on" } as const;
        hooks!.onNumbers!(NUMBERS);
        const at: string[] = [];
        for (const line of [{}, { session: "locked" }, LOCKED, REFUSED, BACK, NO_ENCODER, {}, said] as const) {
          hooks!.onState!({ ...live, ...line });
          await frame();
          at.push([".cl-screen__view", "[data-screen-stop]"].map((e) => { const r = element(e).getBoundingClientRect(); return `${r.left},${r.top},${r.width},${r.height}`; }).join(" "));
          const over = document.querySelector(".cl-screen__view [data-screen-notice]") !== null;
          if (over !== ("notice" in line)) throw new Error(`${JSON.stringify(line)} ${over ? "covers" : "doesn't stand over"} the picture`);
        }
        const foot = element("[data-screen-bar]").getBoundingClientRect().bottom, end = element("[data-screen-panel]").getBoundingClientRect().bottom;
        if (foot > end) throw new Error(`What stands under the picture ends at ${foot}, the panel at ${end}`);
        if (new Set(at).size !== 1) throw new Error(`A notice moves the picture or the buttons: ${at.join(" | ")}`);
        return;
      }
      element("[data-screen-take]").click();
      const at: string[] = [];
      for (const n of SECONDS) {
        hooks!.onNumbers!(n);
        await frame();
        const r = element("[data-screen-stop]").getBoundingClientRect();
        at.push(`${Math.round(r.left)},${Math.round(r.top)}`);
      }
      if (new Set(at).size !== 1) throw new Error(`Stop watching moves with the numbers beside it: ${at.join(" ")}`);
      hooks!.onNumbers!(SECONDS[1]!);
      await frame();
    },
  };
}

const MUSIC = { app: "com.example.music", name: "Music" };
const PLAYING = [{ app: "com.example.browser", name: "Browser" }, MUSIC, { app: "com.example.calls", name: "Video calls with a long name" }];

/** Whose sound is heard, the screen driven. `open`: with the menu, whose every row stands whole in the panel. */
function sound(id: string, title: string, width: number, theme: string, choice: SoundChoice, open: boolean, japanese = false): ScreenStory {
  const s = story(id, title, width, theme, undefined, false, japanese, choice);
  return {
    ...s,
    ready: async () => {
      await s.ready!();
      if (!open) return;
      element("[data-screen-sound]").click();
      await frame();
      const panel = element("[data-screen-panel]").getBoundingClientRect();
      for (const row of document.querySelectorAll("[data-menu-item]")) {
        const r = row.getBoundingClientRect();
        if (r.left < panel.left || r.right > panel.right || r.top < panel.top || r.height < 20) throw new Error(`${row.textContent} stands at ${r.left},${r.top} to ${r.right},${r.bottom}, the panel at ${panel.left},${panel.top} to ${panel.right},${panel.bottom}`);
      }
    },
  };
}

export const SCREEN_STORIES: ScreenStory[] = [
  story("screen-view/watching-narrow", "Another environment's screen, driven, in a narrow panel: the buttons first, what runs under them", 420, "base-light"),
  story("screen-view/watching-wide", "The same in a wide panel: what runs beside the buttons", 860, "base-dark"),
  story("screen-view/notices-narrow", "A brief line over the picture's lower edge, in a narrow panel; the relay's line above it", 420, "base-light", BACK, true),
  story("screen-view/notices-wide", "The same in a wide panel", 860, "base-dark", BACK, true),
  ...([["locked", "That it is locked, for as long as it is: beside the buttons, nothing over the picture", LOCKED], ["refused", "A key it didn't take, said for a moment while the line that it is locked still stands", REFUSED], ["back", "Once it is no longer: said for a moment, in that line's place", BACK], ["stills", "A computer without a video encoder: its line stays beside the buttons and the taskbar there is free", NO_ENCODER]] as const)
    .flatMap(([id, title, said]) => ([["narrow", 420], ["wide", 860]] as const).flatMap(([size, width]) => (["light", "dark"] as const).map((theme) => story(`screen-view/${id}-${size}-${theme}`, title, width, `base-${theme}`, said)))),
  story("screen-view/refused-narrow-japanese", "Both lines in a Japanese window", 420, "base-light", REFUSED, false, true),
  story("screen-view/stills-wide-japanese", "A computer without a video encoder, in a Japanese window", 860, "base-dark", NO_ENCODER, false, true),
  sound("screen-view/sound-narrow", "Whose sound of it is heard: everything, the app in front, or one of those that play now; in a narrow panel", 420, "base-light", { of: "all", apps: PLAYING }, true),
  sound("screen-view/sound-wide", "The same in a wide panel, with one app chosen", 860, "base-dark", { of: MUSIC, apps: PLAYING }, true),
  sound("screen-view/sound-not-open", "The chosen app isn't open there any more: silent, and the button says so", 420, "base-light", { of: MUSIC, apps: PLAYING.slice(0, 1), gone: true }, false),
  sound("screen-view/sound-not-open-menu", "The same, its menu open", 420, "base-dark", { of: MUSIC, apps: PLAYING.slice(0, 1), gone: true }, true),
  sound("screen-view/sound-japanese", "The menu in a Japanese window", 420, "base-light", { of: "front", apps: PLAYING }, true, true),
];
