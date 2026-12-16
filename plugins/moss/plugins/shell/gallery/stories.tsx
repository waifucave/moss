// The shell's own parts in the gallery: the panel's tabs, the options page and the bar. (The whole-window screens are screens.tsx.)
// Each story draws the real parts (PanelTabRow, PanelHost, PanelOptions, PanelToggles) and names its subject, which the picture-taker
// looks for: a story that does not draw it fails the run.
import { runtimeWith, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { useState, type ReactNode } from "react";
import { BrowserPanel } from "../../browser-view/client/BrowserPanel";
import { fakeBrowser } from "../../browser-view/gallery/fake-api";
import { TAB_VIEWS } from "../../browser-view/gallery/fixtures";
import { IconDiff, IconFolder, IconGlobe, IconPlus, IconTerminal } from "../client/icons";
import { PanelHost } from "../client/PanelHost";
import { PanelOptions } from "../client/PanelOptions";
import { PanelTabRow } from "../client/PanelTabRow";
import { PanelToggles, VIEW_ICONS } from "../client/PanelToggles";
import * as T from "../client/panel-tabs";
import { usePageHost } from "../client/page-host";
import type { PanelView, PanelViewId, SessionKind } from "../client/panel-types";
import type { Story } from "./story";

const noop = () => undefined;

function Toggles({ kind, shown }: { kind: SessionKind; shown: boolean }) {
  return <PanelToggles kind={kind} shortcuts={["terminal", "diff", "files", "browser"]} shown={shown} onShortcut={noop} onPanel={noop} column={{ open: false, onToggle: noop }} />;
}

function Placeholder({ label }: { label: string }) {
  return <div className="story-panel-placeholder">{label}</div>;
}

const TITLES: Record<string, string> = { terminal: "Terminal", diff: "Changes", files: "Files", browser: "Browser" };
const ICONS: Record<string, () => ReactNode> = { terminal: IconTerminal, diff: IconDiff, files: IconFolder, browser: IconGlobe };
const SHORTCUTS = ["terminal", "diff", "files", "browser"].map((id) => ({ id, label: TITLES[id]!, pressed: false }));
const OPTIONS = ["terminal", "diff", "files", "browser"].map((id) => { const Icon = ICONS[id]!; return { id, title: TITLES[id]!, icon: <Icon /> }; });

/** One panel over a model that answers the person's presses, as the shell does. `real` puts the real browser panel over a stand-in browser in the browser tabs. */
function Tabs({ initial, real = false }: { initial: T.PanelTabs; real?: boolean }) {
  const [model, setModel] = useState(initial);
  const change = (f: (m: T.PanelTabs) => T.PanelTabs) => setModel(f);
  const pages = usePageHost({ model, setModel: change });
  const [runtime] = useState(() => {
    const browser = fakeBrowser(TAB_VIEWS, { shows: false });
    return runtimeWith({ api: () => ({ browser }) });
  });
  const press = (id: string) => change((m) => T.openTab(m, id));
  const front = T.frontTab(model);
  const views: PanelView[] = [...new Set(model.tabs.map((t) => (T.isMulti(t.kind) ? t.kind : t.id)))].map((id) => {
    if (id === "browser") {
      return {
        id,
        title: "Browser",
        onlyFront: true,
        covers: model.tabs.filter((t) => t.kind === "browser").map((t) => t.id),
        content: real
          ? () => <div className="story-browser"><TestLayer runtime={runtime}><BrowserPanel props={{ app: "browser", bot: "alpha", pages: pages.hostFor(true) }} /></TestLayer></div>
          : <Placeholder label="A page (the browser's live view)" />,
      };
    }
    const kindOf = model.tabs.find((t) => t.id === id)?.kind ?? id;
    return { id, title: TITLES[kindOf] ?? kindOf, content: <Placeholder label={`The ${(TITLES[kindOf] ?? kindOf).toLowerCase()} panel`} /> };
  });
  const look = (t: T.PanelTab) => {
    const Icon = ICONS[t.kind] ?? IconPlus;
    const info = t.page !== undefined ? pages.info[t.page] : undefined;
    const same = model.tabs.filter((x) => x.kind === t.kind);
    const base = TITLES[t.kind] ?? t.kind;
    return { title: info?.title ?? (same.length > 1 && t.kind !== "browser" ? `${base} ${same.findIndex((x) => x.id === t.id) + 1}` : base), icon: <Icon /> };
  };
  const row = (
    <PanelTabRow
      model={model}
      look={look}
      shortcuts={SHORTCUTS.map((c) => { const I = VIEW_ICONS[c.id as PanelViewId]; return { ...c, pressed: front?.kind === c.id, icon: <I /> }; })}
      onShortcut={press}
      onFront={(id) => change((m) => T.front(m, id))}
      onClose={(id) => change((m) => T.closeTab(m, id))}
      onNew={() => change(T.showOptions)}
      onReorder={(id, to) => change((m) => T.reorder(m, id, to))}
    />
  );
  return <PanelHost kind="coding" views={views} front={model.front} row={row} options={<PanelOptions options={OPTIONS} onOpen={(id) => change((m) => T.openTab(m, id, { fresh: true }))} column={{ open: false, onToggle: noop }} />} />;
}

/** Three tabs, and eight (three terminals, the changes, the files, three browser pages): the row at its fullest. */
const three = (): T.PanelTabs => ["diff", "terminal", "files"].reduce((m, k) => T.openTab(m, k), T.EMPTY_TABS);
const eight = (): T.PanelTabs => {
  let m = ["terminal", "diff", "files"].reduce((acc, k) => T.openTab(acc, k), T.EMPTY_TABS);
  for (let i = 0; i < 2; i++) m = T.openTab(m, "terminal", { fresh: true });
  for (const p of ["p1", "p2", "p3"]) m = T.openTab(m, "browser", { page: p });
  return m;
};
const mixed = (): T.PanelTabs => ["diff", "terminal", "files", "browser"].reduce((m, k) => T.openTab(m, k), T.EMPTY_TABS);
const SUBJECT_TABS = ".cl-panel-tabs [role=tab]";

const sizes = [
  { tag: "1024", width: 1024 },
  { tag: "1440", width: 1440 },
] as const;

export const shellStories: Story[] = [
  {
    id: "shell/toggles",
    title: "The bar with the panel closed",
    notes: "The four shortcuts in full (Terminal, Changes, Files, Browser) and the one panel button. With the panel open the shortcuts move into its row.",
    width: 320,
    subject: ".cl-panel-toggles [data-shortcut]",
    render: () => <Toggles kind="coding" shown={false} />,
  },
  {
    id: "shell/toggles-bot",
    title: "The bar in a bot's tab",
    notes: "The browser shortcut only (the terminal, changes and files belong to coding sessions), and the panel button.",
    width: 320,
    subject: ".cl-panel-toggles [data-panel-button]",
    render: () => <Toggles kind="bot" shown />,
  },
  {
    id: "shell/empty",
    title: "A panel no plugin fills yet",
    notes: "The host's own placeholder: the browser panel's plugin isn't in this build.",
    width: 640,
    height: 360,
    subject: ".cl-panel__empty",
    render: () => <PanelHost kind="coding" views={[{ id: "browser", title: "Browser" }]} front="browser" row={null} options={null} onFindPlugin={noop} />,
  },
  ...sizes.flatMap(({ tag, width }) => [
    { id: `shell/tabs-mixed-${tag}`, title: `One panel, four mixed tabs (${width})`, notes: "Changes, Terminal, Files and a browser page as tabs of one panel, the browser in front; the shortcuts sit in the row.", width, height: 420, subject: SUBJECT_TABS, render: () => <Tabs initial={mixed()} /> },
    { id: `shell/tabs-three-${tag}`, title: `One panel, three tabs (${width})`, notes: "Changes, Terminal and Files; the shortcuts sit in the row beside the tabs.", width, height: 420, subject: SUBJECT_TABS, render: () => <Tabs initial={three()} /> },
    { id: `shell/tabs-eight-${tag}`, title: `One panel, eight tabs (${width})`, notes: "Three terminals, the changes, the files and three browser pages: at 1024 the tabs keep six letters of their names or fold to their icons, and the shortcuts fold into the + menu first.", width, height: 420, subject: SUBJECT_TABS, render: () => <Tabs initial={eight()} /> },
    { id: `shell/tabs-options-${tag}`, title: `The options page (${width})`, notes: "No tab in front: the panel lists every panel it can open; one press opens it as a tab.", width, height: 420, subject: "[data-panel-options] [data-panel-option]", render: () => <Tabs initial={{ ...mixed(), front: null }} /> },
    { id: `shell/tabs-browser-${tag}`, title: `A browser page in front (${width})`, notes: "The real browser panel over a stand-in browser: each of its pages is a tab, and the panel draws the one page with its address line and controls, no strip of its own.", width, height: 480, subject: ".cl-browser-panel .cl-browser__frame", render: () => <Tabs real initial={T.openTab(T.EMPTY_TABS, "browser", { page: TAB_VIEWS[0]!.id })} /> },
    { id: `shell/tabs-closing-${tag}`, title: `Closing the last tab shows the options page (${width})`, notes: "One tab left, closed with its mark: the panel stays open on the options page.", width, height: 420, subject: "[data-panel-options] [data-panel-option]", render: () => <Tabs initial={T.closeTab(T.openTab(T.EMPTY_TABS, "files"), "files")} /> },
  ] satisfies Story[]),
];
