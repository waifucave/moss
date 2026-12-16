// Whole-window screens, for the owner's approval: the default shell on the runtime (`<Spot name="app.root">`) in a
// pretend world (`world.tsx`), every spot filled by the entry the resolution rules pick, on a desktop wallpaper with the
// macOS window controls drawn in. The M1 screens at 1440 by 900 and 1024 by 700, three at the reference shots' own
// window size (1512 by 950), and the M2 screens (Settings' plugins, the plugin index, the bot editor, the archive, an
// agent's live tab, add-ons) at 1440 by 900. The gallery shoots each in light and dark.
//
// A code session has every panel: its column, the terminal, the changes, the files (its folder) and the browser (lane
// L's, so the host's placeholder for now). A bot's tab has its slim column and the browser; one of its coding agents
// opens in the panel as a live tab of its own (the owner's item 90).
import type { SessionView } from "@waifucave/moss-plugin-sdk";
import { Spot } from "@waifucave/moss-plugin-sdk/ui";
import type { EntryComponent } from "../client/local";
import { useEffect, useRef, useState } from "react";
import type { ConversationItem } from "../../conversation/client/types";
import { APPROVAL_PENDING, APPROVAL_PENDING_CARD, approval, at, bot, openuiBlock, tool, user } from "../../conversation/gallery/fixtures";
import type { ShellStart } from "../client/Shell";
import creativeManifest from "../../../../creative/moss.json";
import mediaManifest from "../../../../media/moss.json";
import mochiManifest from "../../../../mochi-maker/moss.json";
import officeManifest from "../../../../office/moss.json";
import previewManifest from "../../../../preview/moss.json";
import sceneManifest from "../../../../scene/moss.json";
import vscodeManifest from "../../../../vscode/moss.json";
import screenViewManifest from "../../screen-view/moss.json";
import browserManifest from "../../browser-view/moss.json";
import { BrowserPanel } from "../../browser-view/client/BrowserPanel";
import "../../browser-view/client/styles.css";
import type { Story } from "./story";
import { TestLayer, computerView } from "@waifucave/moss-plugin-sdk/ui/testing";
import { NOW, waitingCard, world, type WorldOptions } from "./world";

/** A coding session: the user's ask, one run of work folded into a line, and the answer. */
const CODE_ITEMS: ConversationItem[] = [
  user(at(0, 15, 2), "Split the panel host from the panels, and give each panel its own spot so a plugin can replace it."),
  tool(at(0, 15, 2), { name: "Bash", detail: "git status --short", computer: "Studio", output: " M plugins/moss/panel/client/PanelHost.tsx" }),
  tool(at(0, 15, 3), { name: "Edit", detail: "plugins/moss/panel/client/PanelHost.tsx", computer: "Studio", diff: { path: "plugins/moss/panel/client/PanelHost.tsx", added: 41, removed: 12, diffId: "d1" } }),
  tool(at(0, 15, 3), { name: "Edit", detail: "plugins/moss/panel/client/PanelToggles.tsx", computer: "Studio", diff: { path: "plugins/moss/panel/client/PanelToggles.tsx", added: 6, removed: 2, diffId: "d2" } }),
  tool(at(0, 15, 4), { name: "Read", detail: "plugins/moss/shell/client/Window.tsx", computer: "Studio" }),
  tool(at(0, 15, 4), { name: "Grep", detail: "spot: \"panel\"", computer: "Studio" }),
  tool(at(0, 15, 5), { name: "Bash", detail: "bun test plugins/moss/panel", computer: "Studio", output: "16 pass\n0 fail" }),
  bot(
    at(0, 15, 6),
    "Done. The host now holds at most two views, one above the other, and each panel is a plugin of its own:\n\n- **Terminal**, **Changes** and **Files** each fill the `panel` spot, keyed by their name.\n- The session column stays beside the conversation, apart from the two.\n\nThe panel's tests pass. Want me to open a pull request?",
  ),
];

/** A coding session whose last reply carries a choice in OpenUI (two buttons): a press sends the button's words. */
const CHOICE_ITEMS: ConversationItem[] = [
  ...CODE_ITEMS.slice(0, -1),
  bot(at(0, 15, 6), `Done: the host and the panels are split. Which should I do next?\n\n${openuiBlock(`root = Card([Buttons([Button("Open the pull request"), Button("Add the panel tests")])])`)}`),
];

/** A longer session, laid out like the reference shots: enough to scroll under the title bar. */
const LONG_ITEMS: ConversationItem[] = [
  user(at(0, 13, 40), "Before the panels: the gallery job went red on Windows last night. Can you see why?"),
  tool(at(0, 13, 40), { name: "Bash", detail: "gh run view --log-failed", computer: "Studio", output: "test · windows-2025  panel-files › filter › a name under a subfolder\nexpected 1 match, got 0" }),
  tool(at(0, 13, 41), { name: "Read", detail: "plugins/moss/panel-files/client/filter.ts", computer: "Studio" }),
  bot(
    at(0, 13, 42),
    "It's the files filter. It splits paths on `/` only, so on Windows a name inside a subfolder never matched:\n\n- `visiblePaths` now splits on either separator\n- a new test covers a Windows path\n- no other part splits paths itself\n\nThe rest of the run was green. I'll push the fix with the panels, since they share the branch.",
  ),
  user(at(0, 13, 44), "Good. Then start on the panels."),
  tool(at(0, 13, 44), { name: "Edit", detail: "plugins/moss/panel-files/client/filter.ts", computer: "Studio", diff: { path: "plugins/moss/panel-files/client/filter.ts", added: 3, removed: 1, diffId: "d0" } }),
  tool(at(0, 13, 45), { name: "Bash", detail: "bun test plugins/moss/panel-files", computer: "Studio", output: "21 pass\n0 fail" }),
  bot(at(0, 13, 45), "Fixed, and the files tests pass. The panels next: I'll keep each one a plugin of its own, so the browser can arrive later from [its own plugin](https://github.com/waifucave/moss/pulls) without the host changing."),
  ...CODE_ITEMS,
];

/** The coding agent's own transcript: Alpha's ask, its run, its answer. */
const AGENT_ITEMS: ConversationItem[] = [
  user(at(0, 10, 1), "Dates in the CSV export come out a day early for anyone east of UTC. Find out why and fix it in ~/projects/garden-planner."),
  tool(at(0, 10, 2), { name: "Grep", detail: "toISOString src/export", computer: "Studio", output: "src/export/csv.ts:41:  row.date.toISOString().slice(0, 10)," }),
  tool(at(0, 10, 2), { name: "Read", detail: "src/export/csv.ts", computer: "Studio" }),
  tool(at(0, 10, 3), { name: "Edit", detail: "src/export/csv.ts", computer: "Studio", diff: { path: "src/export/csv.ts", added: 4, removed: 2, diffId: "a1" } }),
  tool(at(0, 10, 4), { name: "Bash", detail: "bun test src/export", computer: "Studio", output: "9 pass\n0 fail" }),
  bot(
    at(0, 10, 5),
    "Found it. The export wrote each date with `toISOString()`, which turns local midnight into the day before for anyone east of UTC. It now writes the date as it was entered:\n\n- `src/export/csv.ts` formats dates in the planner's own time zone\n- a new test covers a date entered in Tokyo\n\nThe export's tests pass. I'm checking the import side for the same mistake next.",
  ),
];

/** The approval story after the answer: the same ask, the card answered (Allow), the command run, and the agent's reply. */
const APPROVAL_ANSWERED: ConversationItem[] = [
  ...APPROVAL_PENDING.slice(0, 3),
  tool(at(0, 16, 2), { name: "Bash", detail: "git push origin main --force-with-lease", computer: "Studio", output: "To origin main\n + c2002b2...c2002b2 main -> main (forced update)" }),
  approval(at(0, 16, 3), { cardId: "card-push-answered", state: "approved", answeredOn: "Studio" }),
  bot(at(0, 16, 4), "Pushed. main now points at c2002b2, and the remote branch was only moved forward from what I had fetched."),
];

/** A long session with a card waiting in it and more after it, so the transcript scrolls past the card. */
const CARD_UNDER_BAR_ITEMS: ConversationItem[] = [
  ...LONG_ITEMS,
  ...APPROVAL_PENDING,
  user(at(0, 16, 3), "While that waits: did the docs build pass?"),
  tool(at(0, 16, 3), { name: "Bash", detail: "bun run docs:build", computer: "Studio", output: "built 42 pages in 6.1 s\nno broken links" }),
  tool(at(0, 16, 4), { name: "Bash", detail: "bun run docs:check-links --external", computer: "Studio", output: "checked 318 links\n2 redirects" }),
  bot(
    at(0, 16, 4),
    "Yes. The docs build is green:\n\n- 42 pages, built in about six seconds\n- no broken links inside the docs\n- two outside links redirect, both to the same pages under a new address\n- the plugin pages list all nine parts\n- the screenshots in the gallery guide are from this week\n\nI'll update the two redirected links after the push, so the build doesn't have to follow them.",
  ),
  user(at(0, 16, 5), "Fine. And the release notes?"),
  bot(at(0, 16, 6), "Drafted, not published. They cover the panels as plugins, the sidebar plugin, the Files panel for code sessions, and the hidden-character marks in the changes and files views. I'll put them up once the push is through and CI is green on all three systems."),
  user(at(0, 16, 7), "Add a line about the terminal's paste, too."),
  bot(
    at(0, 16, 7),
    "Added under the terminal:\n\n> A paste never goes in as keystrokes. It arrives whole, and MOSS asks before a paste of several lines runs. On Windows and Linux, Ctrl+V and Ctrl+Shift+V paste; on macOS, ⌘V.\n\nThat's the last of the notes. Everything else waits on your answer to the push.",
  ),
];

// -------------------------------------------------------------------------------------------------
// An add-on plugin, for the add-ons screen: it adds to the parts without replacing them (spec §5.5)
// -------------------------------------------------------------------------------------------------

const TarotButton: EntryComponent = () => (
  <button type="button" className="cl-panel-toggle story-addon-button" aria-label="Draw a card" title="Draw a card">
    ✦
  </button>
);
const UsageStatus: EntryComponent = () => <span className="story-addon-status">Usage today: 42% of your budget · resets at midnight</span>;
const Reactions: EntryComponent = ({ props }) =>
  (props.item as { kind?: string } | undefined)?.kind === "bot" ? (
    <div className="story-addon-reactions" aria-label="Reactions">
      <span>👍 2</span>
      <span>✨ 1</span>
    </div>
  ) : null;
const Badge: EntryComponent = () => null;

// The real Browser panel (browser-view) over a stand-in browser that holds one empty tab: the screen shows what a person sees with the plugin on.
const BROWSER_PLUGIN: NonNullable<WorldOptions["extra"]>[number] = {
  pluginId: "browser-view",
  capabilities: ["browser"],
  components: { BrowserPanel: BrowserPanel as EntryComponent },
  entries: [{ id: "panel-browser", key: "browser", spot: "panel", component: "BrowserPanel", pluginName: browserManifest.name, order: 100, fields: { title: "Browser" } }],
};

const TAROT: NonNullable<WorldOptions["extra"]>[number] = {
  pluginId: "tarot-panel",
  capabilities: ["conversation.read"],
  components: { TarotButton, UsageStatus, Reactions, Badge },
  entries: [
    { id: "usage", spot: "status", component: "UsageStatus" },
    { id: "reactions", spot: "conversation.message.extra", component: "Reactions" },
    { id: "app", spot: "sidebar.app", component: "Badge", fields: { title: "Tarot", opens: "tarot" } },
  ],
};

// -------------------------------------------------------------------------------------------------
// The screens
// -------------------------------------------------------------------------------------------------

interface ScreenConfig {
  start: ShellStart;
  world?: WorldOptions;
  /** Words typed into the composer and sent with its Send button once the screen has drawn: the screen then shows what the real
   *  composer does with the refusal the world gives (the page that takes the pictures can't press anything itself). */
  pressSend?: string;
  /** The label of a button in a reply's interface that the picture-taker presses with a real click before the shot (shoot.mjs; a reply's
   *  button acts only on the person's own input, which the page itself can't make): the screen then shows what the real conversation
   *  does with the refusal the world gives. Named on the screen's holder as `data-press-choice`. */
  pressChoice?: string;
  /** The name of a bar button that opens a menu (a plugin's, or Other panels): the picture-taker presses it with a real click before the shots, so the
   *  screen shows the menu open (a menu is the person's to open; the page can't press anything itself). Named on the holder as `data-press-open`. */
  pressOpen?: string;
  /** After the screen has drawn, the tab strip is scrolled to its middle (the picture-taker can't scroll it itself). */
  scrollTabs?: "middle";
  /** The panel's edge (its drag handle) has the keyboard focus when the picture is taken (shoot.mjs focuses it just before the shot; one focus at a
   *  time on a page). Named on the holder as `data-focus-edge`. */
  focusEdge?: boolean;
}

const CODE_TAB = { route: "agent", params: { session: "session-panels" } };
const code = (panels: string[], items: readonly ConversationItem[] = CODE_ITEMS): ScreenConfig => ({ start: { route: CODE_TAB, panels }, world: { transcripts: { "session-panels": { items } } } });
function Screen({ config }: { config: ScreenConfig }) {
  // One world per screen for its life: a new one each render would start every part's loads again.
  const [runtime] = useState(() => world(config.world));
  const holder = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (config.scrollTabs === undefined) return;
    // Once the strip has its width (and again a little later, after the bar settles): to the middle of what it holds.
    const timers = [500, 1500].map((ms) => setTimeout(() => {
      const box = holder.current?.querySelector<HTMLElement>(".cl-tabs__scroll");
      if (box) box.scrollLeft = (box.scrollWidth - box.clientWidth) / 2;
    }, ms));
    return () => timers.forEach(clearTimeout);
  }, [config.scrollTabs]);
  useEffect(() => {
    const words = config.pressSend;
    if (words === undefined) return;
    let press: ReturnType<typeof setTimeout> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // The composer comes when its plugin has drawn: looked for every 200 ms (for up to 10 s), then typed into and sent once.
    const attempt = (left: number): void => {
      timer = setTimeout(() => {
        const box = holder.current?.querySelector<HTMLTextAreaElement>(".cl-composer textarea");
        if (!box) { if (left > 0) attempt(left - 1); return; }
        // The same typing and the same click a person makes: React hears the input event, and Send is the composer's own button.
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(box, words);
        box.dispatchEvent(new Event("input", { bubbles: true }));
        press = setTimeout(() => holder.current?.querySelector<HTMLButtonElement>('.cl-composer button[aria-label="Send"]')?.click(), 50);
      }, 200);
    };
    attempt(50);
    return () => { if (timer !== undefined) clearTimeout(timer); if (press !== undefined) clearTimeout(press); };
  }, [config.pressSend]);
  return (
    <div ref={holder} style={{ display: "contents" }} {...(config.pressChoice !== undefined ? { "data-press-choice": config.pressChoice } : {})} {...(config.pressOpen !== undefined ? { "data-press-open": config.pressOpen } : {})} {...(config.focusEdge ? { "data-focus-edge": "" } : {})}>
      <TestLayer runtime={runtime}>
        <Spot name="app.root" props={{ translucent: true, start: config.start }} />
      </TestLayer>
    </div>
  );
}

/** What each screen is about: the selector(s) of its subject inside the story. shoot.mjs fails a screen whose subject element is missing, has no size or draws
 *  nothing; a screen listed nowhere here fails the gallery's build, so every screen names one. */
const SUBJECTS: Record<string, string | readonly string[]> = {
  code: ".cl-session", "agent-ends": ".cl-session", terminal: ".cl-term", diff: ".cl-diff", browser: ".cl-browser-panel", files: ".cl-files", "two-panels": [".cl-diff", ".cl-term"],
  settings: ".cl-settings", "settings-pending-card": ".cl-conv__unit[data-pending]", languages: ".cl-languages",
  "approval-answered": ".cl-conv__viewport", approval: ".cl-conv__unit[data-pending]",
  "owner-session": ".cl-session", "owner-files": ".cl-files", "card-under-bar": ".cl-conv__unit[data-pending]",
  "settings-plugins": ".cl-settings", "settings-levels": ".cl-settings", "settings-devices": ".cl-settings", "settings-screen": ".cl-settings", "settings-device-item": ".cl-settings",
  "plugins-installed": ".cl-plugin-index", "plugins-detail": ".cl-plugin-index", "plugin-index": ".cl-plugin-index", "plugin-index-for-panel": ".cl-plugin-index",
  archive: ".cl-archive", "archive-session": ".cl-conv__viewport", "agent-tab": ".cl-conv__viewport",
  "main-unreachable": ".cl-sidebar", "send-refused": ".cl-composer", "choice-refused": ".cl-conv__viewport", addons: ".story-addon-status",
  "own-panels-900": ".cl-panel-toggles--own", "own-panels-1024": ".cl-panel-toggles--own", "own-panels-1440": ".cl-panel-toggles--own", "own-panels-other-900": ".cl-panel-toggles--own",
  "own-panels-menu-1440": ".cl-panel-toggles--own", "own-panels-corner-office-1024": ".cl-panel-toggles--own", "own-panels-corner-creative-1024": ".cl-panel-toggles--own",
  "tabs-one": ".cl-tabs__scroll", "tabs-five": ".cl-tabs__scroll", "tabs-many": ".cl-tabs__scroll", "tabs-many-rest": ".cl-tabs__scroll", "tabs-many-middle": ".cl-tabs__scroll", "tabs-many-end": ".cl-tabs__scroll",
  "tabs-status": ".cl-agent-tab__status", "tabs-canvas": ".cl-new-session",
  "panel-edge-rest": ".cl-files", "panel-edge-focused": ".cl-files", "panel-edge-kept": ".cl-files", "panel-edge-narrow-680": ".cl-files",
};
const subjectOf = (id: string): string | readonly string[] => {
  const s = SUBJECTS[id];
  if (s === undefined) throw new Error(`screen ${id} names no subject (add it to SUBJECTS in screens.tsx)`);
  return s;
};

const SIZES = [
  { tag: "1440", width: 1440, height: 900 },
  { tag: "1024", width: 1024, height: 700 },
] as const;

/** The M1 screens, now through the runtime. */
const SCREENS: { id: string; title: string; notes: string; config: ScreenConfig }[] = [
  { id: "code", title: "The code side, a run folded into one line", notes: "A coding session with the session column open: where it runs (the computer and its level), context, connectors, outputs, changes.", config: code(["session"]) },
  {
    id: "agent-ends",
    title: "The session column's agents, each way an agent can end",
    notes: "The coding session with its column open: the Agents list holds eight child agents, in order Running, Needs you, Finished, Stopped, Stalled, Failed, Crashed, Needs sign-in, each in the words every other part uses (session-words).",
    config: {
      start: { route: CODE_TAB, panels: ["session"] },
      world: {
        transcripts: { "session-panels": { items: CODE_ITEMS } },
        extraSessions: ([
          { status: "prompting" }, // Running
          { status: "prompting", needsYou: { cards: 1, questions: 0 } }, // Needs you
          { status: "idle" }, // Finished
          { status: "stopped" }, // Stopped
          { status: "idle", failure: "stalled" }, // Stalled
          { status: "failed" }, // Failed
          { status: "idle", failure: "crashed" }, // Crashed
          { status: "idle", failure: "sign-in" }, // Needs sign-in
        ] as Partial<SessionView>[]).map((extra, i) => ({ id: `end-${i}`, kind: "agent" as const, parent: "session-panels", computer: "Studio", backend: "Codex", title: `Agent ${i + 1}`, startedAt: NOW - 3_600_000, updatedAt: NOW - 600_000, status: "idle" as const, ...extra })),
      },
    },
  },
  { id: "terminal", title: "The terminal panel open", notes: "panel-terminal fills the panel spot keyed terminal; its tabs sit in the panel's header.", config: code(["terminal"]) },
  { id: "diff", title: "The changes panel open", notes: "panel-diff: main → working tree, the first file open, unified.", config: code(["diff"]) },
  { id: "browser", title: "The browser panel", notes: "The Browser plugin's panel open beside the conversation: its tab row, address line and the frame the live view fills (a placeholder here: no browser runs in the gallery).", config: { ...code(["browser"]), world: { ...code(["browser"]).world, extra: [BROWSER_PLUGIN] } } },
  { id: "files", title: "The files panel open", notes: "panel-files: the session's folder, read from the computer that holds it.", config: code(["files"]) },
  { id: "two-panels", title: "Two panels at once", notes: "The changes over the terminal, each with its own header.", config: code(["diff", "terminal"]) },
  { id: "settings", title: "Settings", notes: "The settings window over the app: MOSS's own sections on the left, Appearance on the right.", config: { start: { route: { route: "settings", params: {} }, under: CODE_TAB, panels: ["session"] }, world: { transcripts: { "session-panels": { items: CODE_ITEMS } } } } },
  {
    id: "settings-pending-card",
    title: "Settings asked for while a card waits",
    notes: "No dialog opens over a waiting card (spec §5.5): settings stays shut, the title bar says why, and the card stays clickable.",
    config: { start: { route: { route: "settings", params: {} }, under: CODE_TAB }, world: { transcripts: { "session-panels": { items: APPROVAL_PENDING, running: true } }, cards: [waitingCard(APPROVAL_PENDING_CARD, "session-panels")] } },
  },
  { id: "languages", title: "The language chooser", notes: "Each language in itself and in English; the current one checked.", config: { start: { route: { route: "settings", params: { section: "languages" } }, under: CODE_TAB }, world: { transcripts: { "session-panels": { items: CODE_ITEMS } } } } },
  { id: "approval-answered", title: "The approval answered", notes: "The same conversation after the answer: the card reads as answered, and the status line is back over the composer (it is not drawn while a card waits).", config: { start: { route: CODE_TAB }, world: { transcripts: { "session-panels": { items: APPROVAL_ANSWERED } } } } },
  {
    id: "approval",
    title: "A pending approval",
    notes: "The sealed card in the conversation, one sealed button per option; the composer's pills wait while it's pending.",
    config: { start: { route: CODE_TAB }, world: { transcripts: { "session-panels": { items: APPROVAL_PENDING, running: true } }, cards: [waitingCard(APPROVAL_PENDING_CARD, "session-panels")] } },
  },
];

/** At the reference shots' window size: two laid out like them, and the card under the bar. */
const OWNER: { id: string; title: string; notes: string; config: ScreenConfig }[] = [
  { id: "owner-session", title: "Like the first reference shot: a session with its column", notes: "1512 × 950, the reference shots' window. The code side, a long session scrolled to its end under the title bar, and the session column.", config: code(["session"], LONG_ITEMS) },
  { id: "owner-files", title: "Like the annotated shot: the files panel open", notes: "1512 × 950. The conversation beside the files panel, no file open; the sidebar's material and the title bar's blur are what the annotations point at.", config: code(["files"], LONG_ITEMS) },
  {
    id: "card-under-bar",
    title: "A waiting card, the transcript scrolled past it",
    notes: "1512 × 950. The card pins just below the translucent title bar instead of scrolling under it. The gallery job scrolls this transcript and checks that the card's top stays at or below the bar and that every sealed button is what a click at its centre reaches.",
    config: { start: { route: CODE_TAB, panels: ["session"] }, world: { transcripts: { "session-panels": { items: CARD_UNDER_BAR_ITEMS, running: true } }, cards: [waitingCard(APPROVAL_PENDING_CARD, "session-panels")] } },
  },
];

/** F-M2's new screens: the pages the runtime adds, and what add-ons look like. */
const M2: { id: string; title: string; notes: string; config: ScreenConfig }[] = [
  { id: "settings-plugins", title: "Settings: the plugins and their states", notes: "Each plugin with its state (B's eight), why it is in it, the OKs it runs with in plain words, its logs and its switch.", config: { start: { route: { route: "settings", params: { section: "plugins" } }, under: CODE_TAB }, world: { transcripts: { "session-panels": { items: CODE_ITEMS } } } } },
  { id: "settings-levels", title: "Settings: each computer's level", notes: "From the computers the core knows; a pick raises a sealed card, and Settings closes for it.", config: { start: { route: { route: "settings", params: { section: "levels" } }, under: CODE_TAB }, world: { transcripts: { "session-panels": { items: CODE_ITEMS } } } } },
  { id: "settings-devices", title: "Settings: devices", notes: "The devices page manages them (R3): pair one by a code, remove one, choose the main computer; each change asks on a card.", config: { start: { route: { route: "settings", params: { section: "devices" } }, under: CODE_TAB }, world: { transcripts: { "session-panels": { items: CODE_ITEMS } } } } },
  { id: "settings-screen", title: "Settings: the screen row", notes: "The row for MOSS Screen's two macOS permissions in the Devices page, opened at it: Screen Recording is off, with Allow….", config: { start: { route: { route: "settings", params: { section: "devices", item: "screen" } }, under: CODE_TAB }, world: { transcripts: { "session-panels": { items: CODE_ITEMS } } } } },
  { id: "settings-device-item", title: "Settings opened at a device", notes: "How the island's Devices tab opens it (lane E's useOpen, a section and an item): the Laptop's row is brought into view and marked until you move on.", config: { start: { route: { route: "settings", params: { section: "devices", item: "dev_laptop" } }, under: CODE_TAB }, world: { transcripts: { "session-panels": { items: CODE_ITEMS } } } } },
  { id: "plugins-installed", title: "The Plugins page: what is installed", notes: "Grouped by what needs you, what is on and what is off, searchable; one plugin.list, no call per plugin.", config: { start: { route: { route: "plugins", params: {} } } } },
  { id: "plugins-detail", title: "The Plugins page: one plugin opened", notes: "Its source, what its OK lets it do, its tools, settings, sign-ins and log; Remove asks on a sealed card.", config: { start: { route: { route: "plugins", params: { id: "alpha" } } } } },
  { id: "plugin-index", title: "The plugin index", notes: "Search the indexes you added: what's installed, what has a newer version, what isn't reviewed. Install asks for the plugin's OK on a sealed card.", config: { start: { route: { route: "plugins", params: { tab: "find" } } } } },
  { id: "plugin-index-for-panel", title: "The plugin index, from a panel no plugin fills", notes: "Find a plugin, from the terminal panel's placeholder: the page says what it's looking for and searches for it.", config: { start: { route: { route: "plugins", params: { spot: "panel", key: "terminal" } } } } },
  { id: "archive", title: "The archive of old sessions", notes: "Readable, never a bot's history; it has its own button in the sidebar.", config: { start: { route: { route: "archive", params: {} } } } },
  { id: "archive-session", title: "An old session, read", notes: "The conversation part draws it, read only. Its approvals read as notes, since no sealed card exists for them.", config: { start: { route: { route: "archive", params: { session: "w-1" } } } } },
  { id: "agent-tab", title: "An agent's live tab", notes: "Opened from the sidebar: watch it, type to it, interrupt it, stop it. Its column and the browser are its panels.", config: { start: { route: { route: "agent", params: { session: "agent-export" } }, panels: ["session"] }, world: { transcripts: { "agent-export": { items: AGENT_ITEMS, running: true } } } } },
  {
    id: "main-unreachable",
    title: "The main computer can't be reached",
    notes: "The sidebar's banner names the main computer when its computers list shows it offline: \"Can't reach your main computer, Studio. Your bots wait for it.\" The real sidebar plugin draws it from the computers the core lists.",
    config: {
      start: { route: CODE_TAB, panels: ["session"] },
      world: {
        transcripts: { "session-panels": { items: CODE_ITEMS } },
        computers: [
          computerView("Studio", { device: "dev_studio", level: "ask-risky", link: "lan", state: "offline", isMain: true, agents: ["codex"] }),
          computerView("Laptop", { device: "dev_laptop", level: "ask", link: "self", agents: ["opencode"] }),
        ],
      },
    },
  },
  {
    id: "send-refused",
    title: "A send the engine refused, with its reason",
    notes: "Under the message, the engine's own sentence for why it wasn't sent (here: the computer the agent runs on is off), and the words stay in the box. The gallery's world refuses the send as the app hands a refusal to the composer; the composer is the real one.",
    config: {
      start: { route: CODE_TAB, panels: ["session"] },
      world: { transcripts: { "session-panels": { items: CODE_ITEMS } }, sendRefusedBecause: "Not delivered: Laptop is off" },
      pressSend: "Run the tests again on the new branch",
    },
  },
  {
    id: "choice-refused",
    title: "A choice the engine refused, with its reason",
    notes: "Under the conversation, the engine's own sentence for why the choice wasn't sent (here: the computer the agent runs on is off), and the choice can be pressed again. The gallery's world refuses the send as the app hands a refusal to the conversation; the conversation is the real one.",
    config: {
      start: { route: CODE_TAB, panels: ["session"] },
      world: { transcripts: { "session-panels": { items: CHOICE_ITEMS } }, sendRefusedBecause: "Not delivered: Laptop is off" },
      pressChoice: "Open the pull request",
    },
  },
  {
    id: "addons",
    title: "Add-ons from another plugin",
    notes: "A plugin adds without replacing: reactions under each answer (conversation.message.extra), a status bar line (status) and an app button (sidebar.app).",
    config: { start: { route: CODE_TAB }, world: { transcripts: { "session-panels": { items: CODE_ITEMS } }, extra: [TAROT] } },
  },
];

// The panels plugins add (the single-panel plugins first, then Creative, then Office, so in a narrow bar the several-panel ones are the ones in Other panels), as the real plugins list them on a coding tab: nine panels from six plugins (Office 3, Creative 2, four with one), beside the Avatar the world already has.
const PanelStub: EntryComponent = () => <div style={{ padding: 16 }}>A plugin's panel</div>;
// The plugins' panels are read from their real manifests (id, name, each panel's key, title and icon), so the bar here draws what the app does.
type PanelManifest = { id?: string; name: string; contributes: { ui: { spot: string; key?: string; title?: string; icon?: string }[] } };
const addedPanels = (pluginId: string, manifest: PanelManifest, order: number): NonNullable<WorldOptions["extra"]>[number] => ({
  pluginId,
  components: { PanelStub },
  entries: manifest.contributes.ui.filter((e) => e.spot === "panel" && e.key !== undefined && e.title !== undefined).map((e) => ({ id: `panel-${e.key}`, key: e.key!, spot: "panel", component: "PanelStub", pluginName: manifest.name, order, fields: { title: e.title!, ...(e.icon !== undefined ? { icon: e.icon } : {}) }, when: { session: ["coding"] } })),
});
const OWN_PANEL_PLUGINS = [
  addedPanels("office", officeManifest, 300),
  addedPanels("creative", creativeManifest, 200),
  addedPanels("media", mediaManifest, 150),
  addedPanels("mochi-maker", mochiManifest, 100),
  addedPanels("preview", previewManifest, 100),
  addedPanels("moss/screen-view", screenViewManifest, 100),
  addedPanels("scene", sceneManifest, 100),
  addedPanels("vscode", vscodeManifest, 100),
];
const ownPanels = (pressOpen?: string): ScreenConfig => ({ start: { route: CODE_TAB, panels: [] }, world: { transcripts: { "session-panels": { items: CODE_ITEMS } }, extra: OWN_PANEL_PLUGINS }, ...(pressOpen !== undefined ? { pressOpen } : {}) });
/** The title bar's buttons for added panels: narrow (some plugins in Other panels), wide (all fit), and the Office menu open. */
const PANEL_BAR: { id: string; title: string; notes: string; width: number; height: number; config: ScreenConfig }[] = [
  { id: "own-panels-900", title: "Plugins' panel buttons, a narrow window", notes: "A coding tab with the added panels of eight plugins (Office 3, Creative 4, Media 2, four with one): one button per plugin; those that don't fit the bar go into the Other panels button.", width: 900, height: 700, config: ownPanels() },
  { id: "own-panels-1024", title: "Plugins' panel buttons, a 1024 window", notes: "The same panels in a 1024 window: the bar's room decides how many plugins have a button, the rest are in Other panels; every button draws its plugin's own picture in the bar's ink.", width: 1024, height: 700, config: ownPanels() },
  { id: "own-panels-1440", title: "Plugins' panel buttons, a wide window", notes: "The same panels in a wide window: every plugin has its button.", width: 1440, height: 900, config: ownPanels() },
  { id: "own-panels-other-900", title: "Plugins' panel buttons, the Other panels menu open", notes: "A narrow window: the plugins past the bar's room are in Other panels, a plugin with several panels grouped under its name.", width: 900, height: 700, config: ownPanels("Other panels") },
  { id: "own-panels-menu-1440", title: "Plugins' panel buttons, the Office menu open", notes: "A plugin with several panels opens a menu of them from its one button.", width: 1440, height: 900, config: ownPanels("Office") },
];

// The stacking of the bar's menus over the session tab's corner (the canvas plugin's "Show on the canvas" button), at 1024 wide with a side panel open: the
// column ends where the first item of a left-placed menu opens, so the corner must not paint over it. The picture-taker checks that a point at the first item's centre hits that item.
const CornerStub: EntryComponent = () => <button type="button" style={{ padding: "4px 10px" }}>Show on the canvas</button>;
const cornerPlugin: NonNullable<WorldOptions["extra"]>[number] = { pluginId: "canvas", components: { CornerStub }, entries: [{ id: "corner", spot: "session.corner", component: "CornerStub", order: 100 }] };
const stackingStory = (id: string, title: string, menu: string, panels: string[], open: string, plugins: NonNullable<WorldOptions["extra"]>): { id: string; title: string; notes: string; width: number; height: number; config: ScreenConfig } => ({
  id,
  title,
  notes: `1024 wide, ${open} open as the side panel, the ${menu} menu open: its first item is pressable, and the session tab's corner doesn't paint over it.`,
  width: 1024,
  height: 720,
  config: { start: { route: CODE_TAB, panels }, world: { transcripts: { "session-panels": { items: CODE_ITEMS } }, extra: [cornerPlugin, ...plugins] }, pressOpen: menu },
});
PANEL_BAR.push(
  stackingStory("own-panels-corner-office-1024", "Office menu over the session corner, Sheets open", "Office", ["office#sheets"], "Sheets", OWN_PANEL_PLUGINS.slice(0, 2)),
  // Creative's panels at 1024 with only Files open (the creative acceptance's Design row closes its other panels first): no panel of
  // Creative's is open, so the bar has room for no plugin button and Creative's panels are in Other panels, whose menu opens over the corner.
  stackingStory("own-panels-corner-creative-1024", "Other panels menu (Creative's panels) over the session corner, Files open", "Other panels", ["files"], "Files", OWN_PANEL_PLUGINS.slice(1, 2)),
);

// The strip of open sessions in the top bar (SessionTabs): one tab, five, so many that they narrow and scroll, the status line at the
// bottom of the transcript, and the start page's fixed tab selected. Each in two window sizes. The sessions are the world's own; the
// many are a screen's own (`extraSessions`), their titles of every length.
const FIVE = ["session-panels", "session-hub", "session-docs", "session-spread", "session-icons"];
const MANY_TITLES = [
  "Hub migrations", "Plugin index README", "Three-card spread", "Card icon sizes", "Lint warnings",
  "CSV export dates", "Weekly digest", "Windows gallery failure", "Panel host split", "Files filter paths",
  "Panels release notes", "Docs build", "Terminal paste", "Sheets panel", "Untitled",
];
const MANY: SessionView[] = MANY_TITLES.map((title, i): SessionView => ({
  id: `many-${i}`, kind: "coding", computer: "Studio", backend: "Codex", root: "home/Studio/projects/moss", title: title === "Untitled" ? "" : title,
  model: "openai/gpt-6", effort: "high", status: i % 5 === 2 ? "prompting" : "idle", startedAt: NOW - (i + 2) * 3_600_000, updatedAt: NOW - (i + 1) * 600_000,
  ...(i === 4 ? { needsYou: { cards: 1, questions: 0 } } : {}),
}));
const tabbed = (tabs: string[], session: string | undefined, transcripts: Record<string, { items: readonly ConversationItem[]; running?: boolean }>, extraSessions?: SessionView[], scrollTabs?: "middle"): ScreenConfig => ({
  ...(scrollTabs !== undefined ? { scrollTabs } : {}),
  start: { route: session !== undefined ? { route: "agent", params: { session } } : { route: "start", params: {} }, tabs },
  world: { transcripts, ...(extraSessions !== undefined ? { extraSessions } : {}) },
});
const TAB_SCREENS: { id: string; title: string; notes: string; config: ScreenConfig }[] = [
  { id: "tabs-one", title: "One session tab", notes: "The start page's fixed tab (the canvas mark, no title), then the one open session's tab, selected, with its close mark. The panel toggles at the right are as they were.", config: tabbed(["session-panels"], "session-panels", { "session-panels": { items: CODE_ITEMS } }) },
  { id: "tabs-five", title: "Five session tabs", notes: "The second one selected; its neighbours show their title and the sidebar's status mark (needs you, working, failed).", config: tabbed(FIVE, "session-hub", { "session-hub": { items: CODE_ITEMS }, "session-docs": { items: CODE_ITEMS, running: true } }) },
  { id: "tabs-many", title: "Many session tabs, narrowed and scrolled", notes: "Fifteen tabs: each narrowed to its floor, the strip scrolled sideways so that the selected tab (the twelfth) is in view.", config: tabbed(MANY.map((m) => m.id), "many-11", { "many-11": { items: CODE_ITEMS } }, MANY) },
  { id: "tabs-many-rest", title: "Many session tabs, at rest", notes: "Fifteen tabs, the first selected, the strip not scrolled: the tabs fade into the bar before the panel icons, and not after the start tab.", config: tabbed(MANY.map((m) => m.id), "many-0", { "many-0": { items: CODE_ITEMS } }, MANY) },
  { id: "tabs-many-middle", title: "Many session tabs, scrolled to the middle", notes: "The strip scrolled to its middle: the tabs fade into the bar on both sides, after the start tab and before the panel icons.", config: tabbed(MANY.map((m) => m.id), "many-0", { "many-0": { items: CODE_ITEMS } }, MANY, "middle") },
  { id: "tabs-many-end", title: "Many session tabs, scrolled to the end", notes: "The last tab selected, so the strip is scrolled to its end: the tabs fade into the bar after the start tab only.", config: tabbed(MANY.map((m) => m.id), "many-14", { "many-14": { items: CODE_ITEMS } }, MANY) },
  { id: "tabs-status", title: "The status line at the bottom of the transcript", notes: "Waiting for you is no longer in the bar: a dot, the state word and the agent's name sit as one quiet line just above the composer.", config: tabbed(FIVE, "session-docs", { "session-docs": { items: CODE_ITEMS, running: true } }) },
  { id: "tabs-canvas", title: "The start page's tab selected", notes: "The fixed first tab (the canvas mark) is the selected one; no session tab is. (The gallery's world has no canvas plugin, so the page itself is the shell's own new-session page.)", config: tabbed(FIVE, undefined, {}) },
];
const TAB_SIZES = [
  { tag: "1440", width: 1440, height: 900 },
  { tag: "900", width: 900, height: 700 },
] as const;
// The side panel's edge (its drag handle): at rest (no line), with the keyboard focus (a 2 px line), and with a width the person kept (here 560 px;
// the default is the 3/5 column). The files panel is open beside a coding session.
const panelEdge = (focusEdge: boolean, kept?: number): ScreenConfig => ({ ...code(["files"]), ...(kept !== undefined ? { world: { ...code(["files"]).world, settings: { panelWidth: kept } } } : {}), ...(focusEdge ? { focusEdge } : {}) });
const PANEL_EDGE: { id: string; title: string; notes: string; config: ScreenConfig }[] = [
  { id: "panel-edge-rest", title: "The panel's edge at rest", notes: "The files panel beside the conversation: the 3/5 column as it always was, and nothing drawn on the edge (the handle is a 6 px area inside the panel's left edge).", config: panelEdge(false) },
  { id: "panel-edge-focused", title: "The panel's edge with the keyboard focus", notes: "The same window with the edge focused (Tab, or an arrow key): a 2 px line in the focus colour along the panel's edge.", config: panelEdge(true) },
  { id: "panel-edge-kept", title: "The panel at a width the person kept", notes: "The panel at the 560 px kept in the shell's panelWidth setting, the conversation taking the rest (never under 360 px). At 1024 wide the room allows 417 px, so the kept 560 is held to it (it returns at 1440).", config: panelEdge(false, 560) },
];

export const screenStories: Story[] = [
  // Under 720 px wide the column is an overlay drawer over the conversation, with the same handle (320 px up to 92% of the window).
  { id: "screen/panel-edge-narrow-680", title: "The panel in a narrow window, an overlay drawer (680 × 700)", notes: "Under 720 px wide the panel covers the conversation's right side as a drawer; its edge still resizes it, 320 px up to 92% of the window.", width: 680, height: 700, desktop: true, subject: subjectOf("panel-edge-narrow-680"), render: () => <Screen config={panelEdge(true)} /> },
  ...PANEL_EDGE.flatMap((s) =>
    SIZES.map((size) => ({
      id: `screen/${s.id}-${size.tag}`,
      title: `${s.title} (${size.width} × ${size.height})`,
      notes: s.notes,
      width: size.width,
      height: size.height,
      desktop: true,
      subject: subjectOf(s.id), render: () => <Screen config={s.config} />,
    })),
  ),
  ...SCREENS.flatMap((s) =>
    SIZES.map((size) => ({
      id: `screen/${s.id}-${size.tag}`,
      title: `${s.title} (${size.width} × ${size.height})`,
      notes: s.notes,
      width: size.width,
      height: size.height,
      desktop: true,
      subject: subjectOf(s.id), render: () => <Screen config={s.config} />,
    })),
  ),
  ...OWNER.map((s) => ({ id: `screen/${s.id}-1512`, title: `${s.title} (1512 × 950)`, notes: s.notes, width: 1512, height: 950, desktop: true, subject: subjectOf(s.id), render: () => <Screen config={s.config} /> })),
  ...PANEL_BAR.map((s) => ({ id: `screen/${s.id}`, title: `${s.title} (${s.width} × ${s.height})`, notes: s.notes, width: s.width, height: s.height, desktop: true, subject: subjectOf(s.id), render: () => <Screen config={s.config} /> })),
  ...TAB_SCREENS.flatMap((s) => TAB_SIZES.map((size) => ({ id: `screen/${s.id}-${size.tag}`, title: `${s.title} (${size.width} × ${size.height})`, notes: s.notes, width: size.width, height: size.height, desktop: true, subject: subjectOf(s.id), render: () => <Screen config={s.config} /> }))),
  ...M2.map((s) => ({ id: `screen/${s.id}-1440`, title: `${s.title} (1440 × 900)`, notes: s.notes, width: 1440, height: 900, desktop: true, subject: subjectOf(s.id), render: () => <Screen config={s.config} /> })),
];

/** The M2 screens' ids, for the gallery test. */
export const M2_SCREENS = M2.map((s) => `screen/${s.id}-1440`);
