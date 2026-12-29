// A coding session at a computer, for the base theme's gallery: the card at the end of its conversation in every state a person sees, and the page a press opens.
import { setWindowStrings } from "@waifucave/moss-plugin-sdk/ui";
import { TestLayer, runtimeWith } from "@waifucave/moss-plugin-sdk/ui/testing";
import { ConversationView } from "../../conversation/client/ConversationView";
import talk from "../../conversation/client/styles.css" with { type: "text" };
import css from "../client/styles.css" with { type: "text" };
import type { ScreenSources } from "../client/ScreenView";
import type { SessionHooks, SessionView } from "../client/session";
import { SessionAtComputer } from "../client/work/ComputerInUse";
import type { Work, WorkPort } from "../client/work/work";
import ja from "../locales/ja.json" with { type: "json" };
import talkJa from "../../conversation/locales/ja.json" with { type: "json" };
import { at, bot, BOT, DEVICE, FORMAT, NOW, user } from "../../conversation/gallery/fixtures";
import type { ScreenStory } from "./stories";

const DISPLAY = { id: 1, x: 0, y: 0, width: 1440, height: 900, pixelWidth: 1440, pixelHeight: 900, scale: 1, main: true };
/** A desktop with an editor and a page in it, of an invented world. */
function desk(c: CanvasRenderingContext2D): void {
  for (const [colour, x, y, w, h] of [["#b9cfc4", 0, 0, 1440, 900], ["#20262b", 90, 80, 760, 620], ["#2c343a", 90, 80, 760, 34], ["#f6f3ec", 620, 190, 700, 560], ["#e4dfd3", 620, 190, 700, 34], ["#8fa79b", 420, 820, 600, 60]] as const) { c.fillStyle = colour; c.fillRect(x, y, w, h); }
  c.fillStyle = "#c98f4e"; c.fillRect(660, 260, 300, 26);
  c.fillStyle = "#6d6a63"; for (let i = 0; i < 9; i++) c.fillRect(660, 320 + i * 40, [560, 610, 480, 590, 520, 600, 380, 570, 450][i]!, 14);
  for (let i = 0; i < 13; i++) { c.fillStyle = ["#7fb0a0", "#d9a86c", "#9aa7b0"][i % 3]!; c.fillRect(120 + (i % 4) * 26, 140 + i * 38, 180 + ((i * 97) % 240), 12); }
}
function still(): string { const c = document.createElement("canvas"); c.width = DISPLAY.width; c.height = DISPLAY.height; desk(c.getContext("2d")!); return c.toDataURL("image/jpeg", 0.85); }
const NOTES: Work = { session: "s_1", computer: "Studio", on: "app", app: "Preview", doing: "Checking the tide table's page", picture: 1 };
const frame = () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));

const ITEMS = [
  user(at(0, 16, 1), "The tide table's page breaks on the small window. Can you look at it?"),
  bot(at(0, 16, 1), "I'll open the page on Studio and see where it breaks."),
];

function story(id: string, title: string, work: Partial<Work>, o: { theme: string; width?: number; open?: boolean; held?: boolean; japanese?: boolean; large?: boolean }): ScreenStory {
  let hooks: SessionHooks | undefined;
  const viewer = { state: { phase: "live", relayed: false, stills: false }, setSound() {}, hide() {}, show() {}, releaseAll() {}, releaseButtons() {} } as unknown as SessionView["viewer"];
  const sources: ScreenSources = { computers: async () => [], start: async (_c, _d, h) => { hooks = h; return { ok: true, display: DISPLAY, view: { viewer, session: "sr_1", stream: "sc_1", close: async () => {} } }; } };
  const now: Work = { ...NOTES, ...work };
  if (work.picture === undefined && "picture" in work) delete now.picture;
  const port: WorkPort = { works: async () => [now], picture: async () => ({ number: 1, width: DISPLAY.width, height: DISPLAY.height, url: still() }), changed: () => () => {}, take: async () => true, giveBack: async () => true };
  const width = o.width ?? 760;
  return {
    id: `screen-view/${id}`, title, width, height: o.open ? 700 : 620, theme: o.theme,
    render: () => {
      if (o.japanese) setWindowStrings({ lang: "ja", strings: { ...talkJa.strings, ...ja.strings } });
      return (
        <div style={{ display: "flex", flexDirection: "column", width: "100%", height: "100%", ...(o.large ? { zoom: 1.6 } : {}) }}>
          <style>{talk}</style><style>{css}</style>
          <TestLayer runtime={runtimeWith({})}>
            <ConversationView bot={BOT} session="s_1" now={NOW} device={DEVICE} format={FORMAT} items={ITEMS} turn={{ running: true, phase: "working", startedAt: NOW - 42_000 }} end={<SessionAtComputer port={port} sources={sources} session="s_1" name="MOSS Code" />} />
          </TestLayer>
        </div>
      );
    },
    ready: async () => {
      const need = async (selector: string): Promise<HTMLElement> => { for (let i = 0; i < 60; i++) { const e = document.querySelector<HTMLElement>(selector); if (e !== null) return e; await frame(); } throw new Error(`${selector} isn't drawn`); };
      const card = await need("[data-computer-card]");
      if (now.picture !== undefined) { const img = await need(".cl-use-card__view img") as HTMLImageElement; await img.decode(); }
      const end = card.getBoundingClientRect(), line = document.querySelector(".cl-conv-working")?.getBoundingClientRect();
      if (line === undefined || end.top < line.bottom) throw new Error("the card isn't under the working line");
      if (!o.open) return;
      card.click();
      await need("[data-computer-page]");
      if (o.held) {
        (await need("[data-take]")).click();
        const canvas = await need(".cl-screen__canvas") as HTMLCanvasElement;
        await need("[data-give-back]");
        hooks!.onState!({ phase: "live", relayed: false, stills: false } as never);
        canvas.width = DISPLAY.width; canvas.height = DISPLAY.height; desk(canvas.getContext("2d")!);
      }
      (document.activeElement as HTMLElement | null)?.blur();
      await frame();
    },
  };
}

const LOOKS = ["light", "dark"] as const;
export const WORK_STORIES: ScreenStory[] = [
  ...LOOKS.flatMap((look): ScreenStory[] => {
    const theme = `base-${look}`;
    return [
      story(`work-looked-${look}`, "A session at a computer: the card at the end of the chat, with the newest picture", {}, { theme }),
      story(`work-waiting-${look}`, "It hasn't looked yet: the bar alone", { picture: undefined } as Partial<Work>, { theme }),
      story(`work-here-${look}`, "On the computer the window is on", { here: true }, { theme }),
      story(`work-browser-${look}`, "In a browser of its own", { on: "browser" }, { theme }),
      story(`work-held-${look}`, "The person has it, from here", { taken: { mine: true, by: "Mac" } }, { theme }),
      story(`work-other-${look}`, "Another of their devices has it", { taken: { by: "iPad" } }, { theme }),
      story(`work-page-${look}`, "A press: its screen over the window, with a cross and Take over", {}, { theme, open: true, width: 1000 }),
      story(`work-page-held-${look}`, "Taken over: the screen itself, and Give back", {}, { theme, open: true, held: true, width: 1000 }),
      story(`work-page-here-${look}`, "On the computer the window is on there is no button", { here: true }, { theme, open: true, width: 1000 }),
    ];
  }),
  story("work-narrow", "In a narrow window", {}, { theme: "base-dark", width: 360 }),
  story("work-large", "With the largest text, in a narrow window", { taken: { by: "iPad" } }, { theme: "base-light", width: 420, large: true }),
  story("work-japanese", "In a Japanese window", {}, { theme: "base-light", japanese: true }),
  story("work-page-japanese", "Its page in a Japanese window", {}, { theme: "base-dark", japanese: true, open: true, width: 1000 }),
];
