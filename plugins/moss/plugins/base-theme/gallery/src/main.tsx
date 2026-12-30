// The lane's gallery page. `?story=<id>` draws one story alone at its frame's size (what CI screenshots,
// one page load per story, so each WebGL avatar gets a context of its own); no query lists them all.

import { useEffect, type CSSProperties, type ReactElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { TestLayer, runtimeWith } from "@waifucave/moss-plugin-sdk/ui/testing";
import { ISLAND_STORIES } from "../../../island/src/gallery";
import { PILL_STORIES } from "../../../pill/src/gallery";
import { VRM_STORIES } from "../../../vrm/src/gallery";
import { USAGE_STORIES } from "../../../usage/src/gallery";
import { DELEGATION_STORIES } from "../../../delegation/src/gallery";
import { NOTIFICATION_STORIES } from "../../../notifications/src/gallery";
import { LIVE2D_STORIES } from "../../../live2d/src/gallery";
import { SCREEN_STORIES } from "../../../screen-view/gallery/stories";
import { workStories, type Chat } from "../../../screen-view/gallery/work";
import { ConversationView } from "../../../conversation/client/ConversationView";
import talkCss from "../../../conversation/client/styles.css" with { type: "text" };
import talkJa from "../../../conversation/locales/ja.json" with { type: "json" };
import { at, bot, BOT, DEVICE, FORMAT, NOW, user } from "../../../conversation/gallery/fixtures";
import { ISLAND_TAB_STORIES } from "./island-tabs";
import { Specimen } from "./specimen";
import { BASE_LAYER, scopedCss, themeStyle, type ThemeLayer } from "./themes";
import type { Appearance } from "../../src/theme";

export interface GalleryStory {
  id: string;
  title: string;
  width: number;
  height: number;
  render: () => ReactNode;
  /** A theme stack drawn on the frame's root. */
  theme?: string;
  /** Resolves once the frame may be captured (a model loaded, a frame drawn). */
  ready?: () => Promise<void>;
  /** The sealed parts it draws, as the gallery's Chromium check counts them: whole and visible at rest, mid-motion
   *  (a filmstrip's frames), or cut at the edge of a list that scrolls. Absent, it draws none. */
  sealed?: { visible?: number; moving?: number; scrolled?: number };
}

const STACKS: Record<string, { layers: readonly ThemeLayer[]; appearance: Appearance }> = {
  "base-light": { layers: [BASE_LAYER], appearance: "light" },
  "base-dark": { layers: [BASE_LAYER], appearance: "dark" },
};

const THEME_STORIES: GalleryStory[] = [
  { id: "theme/base-light", title: "Base theme, light", width: 1000, height: 470, theme: "base-light", render: () => <Specimen title="MOSS, light" /> },
  { id: "theme/base-dark", title: "Base theme, dark", width: 1000, height: 470, theme: "base-dark", render: () => <Specimen title="MOSS, dark" /> },
];

const ASKED = [
  user(at(0, 16, 1), "The tide table's page breaks on the small window. Can you look at it?"),
  bot(at(0, 16, 1), "I'll open the page on Studio and see where it breaks."),
];
/** A coding session's chat while it works, for what stands at its end. */
const SessionChat: Chat = {
  ja: talkJa.strings,
  Part: ({ end }) => (
    <>
      <style>{talkCss}</style>
      <TestLayer runtime={runtimeWith({})}>
        <ConversationView bot={BOT} session="s_1" now={NOW} device={DEVICE} format={FORMAT} items={ASKED} turn={{ running: true, phase: "working", startedAt: NOW - 42_000 }} end={end} />
      </TestLayer>
    </>
  ),
};

export const STORIES: GalleryStory[] = [...THEME_STORIES, ...ISLAND_STORIES, ...ISLAND_TAB_STORIES, ...USAGE_STORIES, ...DELEGATION_STORIES, ...PILL_STORIES, ...NOTIFICATION_STORIES, ...VRM_STORIES, ...LIVE2D_STORIES, ...SCREEN_STORIES, ...workStories(SessionChat)];

declare global {
  interface Window {
    __galleryReady?: boolean;
    __galleryError?: string;
    __galleryStories?: Pick<GalleryStory, "id" | "title" | "width" | "height" | "sealed">[];
  }
}

function Frame({ story, bare }: { story: GalleryStory; bare: boolean }): ReactElement {
  const stack = story.theme ? STACKS[story.theme] : undefined;
  const style: CSSProperties = { width: story.width, height: story.height, ...(stack ? themeStyle(stack.layers, stack.appearance) : {}) };
  const frame = (
    <div className="g-frame" data-frame="" data-theme-root={story.theme} style={style}>
      {story.render()}
    </div>
  );
  if (bare) return frame;
  return (
    <section className="g-story" data-story={story.id}>
      <h2 className="g-title">
        {story.title} <span className="g-id">{story.id}</span>
      </h2>
      {frame}
    </section>
  );
}

function Ready({ story, children }: { story?: GalleryStory; children: ReactNode }): ReactElement {
  useEffect(() => {
    let cancelled = false;
    const settle = () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    (async () => {
      try {
        // The fonts first: a card measures its words, and a late font would change its size after the sample.
        await document.fonts?.ready;
        await settle();
        if (story?.ready) await story.ready();
        await settle();
        if (!cancelled) window.__galleryReady = true;
      } catch (error) {
        window.__galleryError = String(error instanceof Error ? error.stack ?? error.message : error);
        window.__galleryReady = true;
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [story]);
  return <>{children}</>;
}

const params = new URLSearchParams(location.search);
const only = params.get("story");
window.__galleryStories = STORIES.map(({ id, title, width, height, sealed }) => ({ id, title, width, height, sealed }));

const style = document.createElement("style");
style.textContent = scopedCss(
  "data-theme-root",
  Object.fromEntries(Object.entries(STACKS).map(([name, stack]) => [name, stack.layers])),
);
document.head.appendChild(style);

const root = createRoot(document.getElementById("root")!);
if (only) {
  const story = STORIES.find((s) => s.id === only);
  document.body.dataset.bare = "true";
  root.render(story ? <Ready story={story}><Frame story={story} bare /></Ready> : <p>No story {only}</p>);
  if (!story) window.__galleryError = `no story ${only}`;
} else {
  root.render(
    <Ready>
      <h1 className="g-h1">MOSS lane G gallery</h1>
      {STORIES.map((story) => (
        <Frame key={story.id} story={story} bare={false} />
      ))}
    </Ready>,
  );
}
