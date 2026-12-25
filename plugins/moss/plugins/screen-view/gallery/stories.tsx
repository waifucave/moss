// The screen view while a screen is watched, for the base theme's gallery (rendered in CI). Each story also presses: what runs under the picture says new
// numbers each second, and with them a line that comes and goes. The buttons must not move for it: a press is a down and an up, and one that falls across
// such a move presses nothing.
import type { ViewerNumbers } from "@waifucave/moss-plugin-sdk/screen-viewer";
import type { ReactNode } from "react";
import { ScreenView, type ScreenSources } from "../client/ScreenView";
import type { SessionHooks, SessionView } from "../client/session";
import css from "../client/styles.css" with { type: "text" };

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

function story(id: string, title: string, width: number, theme: string): ScreenStory {
  let hooks: SessionHooks | undefined;
  const viewer = { state: { phase: "live", relayed: false, stills: false, sound: "on" }, setSound() {}, hide() {}, show() {}, releaseAll() {}, releaseButtons() {} } as unknown as SessionView["viewer"];
  const sources: ScreenSources = {
    computers: async () => [{ name: "Studio", state: "online", hasDisplay: true }],
    start: async (_computer, _display, h) => { hooks = h; return { ok: true, display: DISPLAY, view: { viewer, session: "sr_1", close: async () => {} } }; },
  };
  return {
    id, title, width, height: 520, theme,
    render: () => <div style={{ display: "flex", flexDirection: "column", width: "100%", height: "100%" }}><style>{css}</style><ScreenView sources={sources} /></div>,
    ready: async () => {
      await frame();
      element("[data-computer=Studio]").click();
      await frame();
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

export const SCREEN_STORIES: ScreenStory[] = [
  story("screen-view/watching-narrow", "Another environment's screen, driven, in a narrow panel: the buttons first, what runs under them", 420, "base-light"),
  story("screen-view/watching-wide", "The same in a wide panel: what runs beside the buttons", 860, "base-dark"),
];
