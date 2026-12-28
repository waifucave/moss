// The lane F gallery: every part in every state, in one page. `?story=<id>` shows one story;
// `?theme=dark` starts dark. CI renders each story's frame to PNG in both themes (shoot.mjs).
//
// The whole-window screens run the default shell on the stand-in runtime over a pretend world (world.tsx), whose
// fixtures sit on November 5, 2026: the page pins the clock there, so every render reads the same, and it says it
// is ready only once the worlds' calls have all come back.
import "./pinned-clock";
import "../../conversation/client/styles.css";
import "../../conversation/client/code-look.css";
import "../../conversation/gallery/mock-runtime.css";
import "../../conversation/gallery/stories.css";
import "../../composer/client/styles.css";
import "../../composer/gallery/stories.css";
import "../../panel/client/styles.css";
import "../../panel/gallery/stories.css";
import "../../panel-terminal/client/styles.css";
import "../../panel-terminal/gallery/stories.css";
import "../../panel-diff/client/styles.css";
import "../../panel-diff/gallery/stories.css";
import "../../panel-files/client/styles.css";
import "../../settings/client/styles.css";
import "../../voice/client/styles.css";
import "../../character/client/styles.css";
import "../../plugin-index/client/styles.css";
import "../../archive/client/styles.css";
import "../../archive/gallery/stories.css";
import "../../sidebar/client/styles.css";
import "../../sidebar/gallery/stories.css";
import "../../browser-view/client/styles.css";
import "../../../../../packages/plugin-sdk/src/ui/part-lines.css";
import "../../../../../packages/plugin-sdk/src/ui/ultra-thin-material.css";
import "../../../../../packages/plugin-sdk/src/ui/choice-menu/choice-menu.css";
import "../../../../../packages/plugin-sdk/src/ui/page/page.css";
import "../../../../../packages/plugin-sdk/src/ui/window-over/window-over.css";
import "../../../../../packages/plugin-sdk/src/ui/tool-groups/tool-groups.css";
import "../../../../../packages/plugin-sdk/src/ui/over-waits.css";
import "../../../../../packages/plugin-sdk/src/ui/answers/answers.css";
import "../../../../../packages/plugin-sdk/src/ui/move/move.css";
import "../client/styles.css";
import "../client/close-guard.css";
import "../client/panel-tabs.css";
import "../client/waiting.css";
import "../client/search.css";
import "../client/beside.css";
import "./stories.css";
import "./theme.css";
import "./page.css";
import { Component, useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { markThinBars } from "@waifucave/moss-plugin-sdk/scroll-bars";
import { DEFAULT_SHARD, shardMotion } from "@waifucave/moss-plugin-sdk/ui";
import { personColour } from "../client/person-colour";
import { stories as composerStories } from "../../composer/gallery/stories";
import { stories as conversationStories } from "../../conversation/gallery/stories";
import { diffStories } from "../../panel-diff/gallery/stories";
import { filesStories } from "../../panel-files/gallery/stories";
import { terminalStories } from "../../panel-terminal/gallery/stories";
import { panelStories } from "../../panel/gallery/stories";
import { settingsStories } from "../../settings/gallery/stories";
import { settingsPages } from "./settings-pages";
import { pluginIndexStories } from "../../plugin-index/gallery/stories";
import { archiveStories } from "../../archive/gallery/stories";
import { stories as sidebarStories } from "../../sidebar/gallery/stories";
import { installOwnIcons } from "./own-icons";
import { installPluginAssetRewrite } from "./plugin-assets";
import { readmeStory, siteStory, screenStories, startStories } from "./screens";
import { shellStories } from "./stories";
import type { Story } from "./story";
import { voiceStories } from "./voice-stories";
import { ownsPosition, parseShard } from "./shard.mjs";
import { whenIdle } from "./world";

// Still frames for the 280-story gallery page (shoot.mjs captures with animations disabled anyway); avoids injecting
// `<style>` keyframes on every story scroll.
shardMotion.calm = true;

// A plugin's own picture (the speak button's) is served from the built page's own files: see plugin-assets.ts.
installPluginAssetRewrite();
// The bar draws a plugin's panel icon from the data build.ts wrote beside the page: see own-icons.ts.
installOwnIcons();

export const GROUPS: { title: string; stories: Story[] }[] = [
  { title: "Whole window", stories: screenStories },
  { title: "Conversation", stories: conversationStories },
  { title: "Composer", stories: composerStories },
  { title: "Sidebar", stories: sidebarStories },
  { title: "Panel", stories: panelStories },
  { title: "Terminal", stories: terminalStories },
  { title: "Changes", stories: diffStories },
  { title: "Files", stories: filesStories },
  { title: "Settings", stories: [...settingsStories, ...settingsPages, ...voiceStories].map(inWindow) },
  { title: "Plugin index", stories: pluginIndexStories },
  { title: "Archive", stories: archiveStories },
  { title: "The shell's own parts", stories: [...shellStories, ...startStories] },
];

/** What MOSS Code's window gives Settings: the person's colour and its corners. */
function inWindow<S extends { render: () => ReactNode }>(story: S): S {
  const window = { ...personColour(DEFAULT_SHARD), "--cl-over-radius": "calc(var(--moss-radius-large) + 4px)", "--cl-button-radius": "calc(var(--moss-radius-medium) - 1px)", "--cl-menu-radius": "calc(var(--moss-radius-large) + 2px)" };
  return { ...story, render: () => <div style={{ display: "contents", ...window } as CSSProperties}>{story.render()}</div> };
}

/** Keeps one broken story from taking the page down, and marks it for the screenshot run. */
class Boundary extends Component<{ id: string; children: ReactNode }, { error: Error | null }> {
  override state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  override render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="g-error" data-story-error={this.props.id}>
        {String(error.stack ?? error)}
      </div>
    );
  }
}

function StoryView({ story }: { story: Story }) {
  return (
    <section className="g-story" id={story.id} data-story={story.id} data-subject={story.subject === undefined ? undefined : JSON.stringify(story.subject)}>
      <h3 className="g-story__title">
        {story.title}
        <span className="g-story__id">{story.id}</span>
      </h3>
      {story.notes && <p className="g-story__notes">{story.notes}</p>}
      <div className="g-frame" data-desktop={story.desktop || undefined} style={{ width: story.width ?? 880, height: story.height }}>
        <Boundary id={story.id}>{story.render()}</Boundary>
        {story.desktop && (
          <span className="g-frame__controls" aria-hidden="true">
            <span />
            <span />
            <span />
          </span>
        )}
      </div>
    </section>
  );
}

function Gallery() {
  const params = new URLSearchParams(globalThis.location?.search ?? "");
  const only = params.get("story");
  const [theme, setTheme] = useState(() => {
    const initial = params.get("theme") === "dark" ? "dark" : "light";
    document.documentElement.dataset.theme = initial;
    return initial;
  });
  const [ready, setReady] = useState(false);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);
  useEffect(() => {
    let live = true;
    void whenIdle().then(() => live && setReady(true));
    return () => {
      live = false;
    };
  }, []);
  // Keep the full order for ownership, but do not mount hundreds of live windows
  // (and their backdrop layers) in legs that will never photograph them.
  const share = parseShard(params.get("share") ?? undefined);
  const ids = GROUPS.flatMap(g => g.stories.map(s => s.id));
  const owned = new Set(ids.filter((id, i) => ownsPosition(share, i) || ownsPosition(share, ids.length + i) ||
    id === "materials/idle" || id === "screen/choice-refused-1440"));
  // The test (gallery.test.ts) draws the stories in parts, by name.
  const part = (globalThis as { __galleryPart?: ReadonlySet<string> }).__galleryPart;
  // During capture the size sheets have their own page. The thousands of tiny paths should not be
  // laid out again as the full windows scroll. The gallery a person opens still shows everything.
  const capture = params.get("capture");
  const alone = [readmeStory, siteStory].find(s => s.id === only);
  const groups = alone !== undefined ? [{ title: "A picture of its own", stories: [alone] }] : GROUPS.map(g => ({ ...g, stories: g.stories.filter(s => {
    if (only) return s.id === only;
    if (part !== undefined) return part.has(s.id);
    if (capture && s.id.startsWith("icons/") !== (capture === "icons")) return false;
    return owned.has(s.id);
  }) })).filter(g => g.stories.length > 0);
  return (
    <main className="g-page" data-gallery-order={JSON.stringify(ids)} data-gallery-ready={ready ? "" : undefined}>
      <header className="g-header">
        <h1>MOSS: the window and its parts</h1>
        <p>Lane F, M2. The default shell on the runtime, every spot filled by the parts' own entries over a pretend core; each part alone against mocked props. Lane G's base theme, lane B's token names.</p>
        <span className="g-theme" role="group" aria-label="Theme">
          {(["light", "dark"] as const).map((t) => (
            <button key={t} type="button" aria-pressed={theme === t} onClick={() => setTheme(t)}>
              {t}
            </button>
          ))}
        </span>
      </header>
      {!only && (
        <ul className="g-toc">
          {GROUPS.flatMap((g) => g.stories).map((s) => (
            <li key={s.id}>
              <a href={`#${s.id}`}>{s.id}</a>
            </li>
          ))}
        </ul>
      )}
      {groups.map((group) => (
        <div key={group.title}>
          <h2 className="g-group">{group.title}</h2>
          {group.stories.map((story) => (
            <StoryView key={story.id} story={story} />
          ))}
        </div>
      ))}
    </main>
  );
}

// The app's thin scroll bars where the OS draws classic ones (theme.css holds the rule, as the app's layer documents do).
markThinBars(document.documentElement, navigator.platform);

const root = document.getElementById("root");
if (root) {
  const mounted = createRoot(root);
  mounted.render(<Gallery />);
  // The test (gallery.test.ts) shares its document with the other test files: it unmounts the gallery when it is done, so the document-level
  // listeners the gallery's dialogs hold (Escape) go with it. Taking the node out of the document leaves them behind.
  (globalThis as { __galleryUnmount?: () => void }).__galleryUnmount = () => mounted.unmount();
}
