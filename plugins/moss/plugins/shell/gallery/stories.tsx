// The shell's own parts in the gallery: the panel's tabs, the options page and the bar. (The whole-window screens are screens.tsx.)
// Each story draws the real parts (PanelTabRow, PanelHost, PanelOptions, PanelToggles) and names its subject, which the picture-taker
// looks for: a story that does not draw it fails the run.
import { runtimeWith, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import "../../../../../packages/plugin-sdk/src/ui/daybreak/daybreak.css";
import { useState, type ReactNode } from "react";
import { BrowserPanel } from "../../browser-view/client/BrowserPanel";
import { fakeBrowser } from "../../browser-view/gallery/fake-api";
import { TAB_VIEWS } from "../../browser-view/gallery/fixtures";
import { IconDiff, IconFolder, IconGlobe, IconPlus, IconTerminal } from "../client/icons";
import { PanelHost } from "../client/PanelHost";
import { PanelOptions } from "../client/PanelOptions";
import { PanelTabRow } from "../client/PanelTabRow";
import { PanelToggles } from "../client/PanelToggles";
import * as T from "../client/panel-tabs";
import { usePageHost } from "../client/page-host";
import { KeptOffer } from "../../../../office/client/kept-offer";
import { EMPTY_STRINGS, setWindowStrings } from "../../../../../packages/plugin-sdk/src/ui/strings";
import type { PanelView, SessionKind } from "../client/panel-types";
import { guideStories } from "./daybreak";
import { iconSheets } from "./icon-sheet";
import { materialStories } from "./materials";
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
const OPTIONS = ["terminal", "diff", "files", "browser"].map((id) => { const Icon = ICONS[id]!; return { id, title: TITLES[id]!, icon: <Icon /> }; });

/** An editor's panel whose file has a copy of unsaved work, in one language: the document's words are set for this drawing alone. */
function Offer({ lang }: { lang: string }) {
  const [offer] = useState(() => ({ name: "Report.docx", changed: true as const, at: new Date(Date.now()).setHours(14, 32, 0, 0) }));
  setWindowStrings({ lang, strings: {} });
  try {
    const asked = KeptOffer({ offer, onKeep: noop, onDiscard: noop });
    return <div style={{ position: "relative", height: "100%", background: "var(--moss-color-canvas)" }}><Placeholder label="Report.docx" />{asked}</div>;
  } finally {
    setWindowStrings(EMPTY_STRINGS);
  }
}

/** One panel over a model that answers the person's presses, as the shell does. `real` puts the real browser panel over a stand-in browser in the browser tabs. */
function Tabs({ initial, real = false, titles }: { initial: T.PanelTabs; real?: boolean; titles?: Record<string, string> }) {
  const [model, setModel] = useState(initial);
  const change = (f: (m: T.PanelTabs) => T.PanelTabs) => setModel(f);
  const pages = usePageHost({ model, setModel: change });
  const [runtime] = useState(() => {
    const browser = fakeBrowser(TAB_VIEWS, { shows: false });
    return runtimeWith({ api: () => ({ browser }) });
  });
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
    return { title: titles?.[t.id] ?? info?.title ?? (same.length > 1 && t.kind !== "browser" ? `${base} ${same.findIndex((x) => x.id === t.id) + 1}` : base), icon: <Icon /> };
  };
  const row = (
    <PanelTabRow
      model={model}
      look={look}
      types={OPTIONS}
      onPick={(id) => change((m) => T.openTab(m, id, { fresh: true }))}
      onClosePicker={() => change(T.closeOptions)}
      onFront={(id) => change((m) => T.front(m, id))}
      onClose={(id) => change((m) => T.closeTab(m, id))}
      onNew={() => change(T.showOptions)}
      onReorder={(id, to) => change((m) => T.reorder(m, id, to))}
    />
  );
  // Inside the window's own frame (as in the app): its constants (the fade, a hovered tab's most) and the layer a hovered tab's copy and the + menu are drawn into.
  return (
    <div className="cl-window" style={{ display: "block", height: "100%" }}>
      <PanelHost kind="coding" views={views} front={model.front} row={row} options={<PanelOptions options={OPTIONS} onOpen={(id) => change((m) => T.openTab(m, id, { fresh: true }))} column={{ open: false, onToggle: noop }} />} />
    </div>
  );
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
/** What the picture-taker does before the shot (shoot.mjs reads `data-act`, as on the whole-window screens). */
const Act = ({ act, children }: { act: { kind: "hover" | "focus" | "drag"; target: string; y?: number }; children: ReactNode }) => <div style={{ display: "contents" }} data-act={JSON.stringify(act)}>{children}</div>;
/** Tabs named like pages: a long title, and ones that share their start (the part that tells them apart stays in view). */
const named = (): { model: T.PanelTabs; titles: Record<string, string> } => {
  let m = T.openTab(T.EMPTY_TABS, "files");
  for (const p of ["p1", "p2", "p3"]) m = T.openTab(m, "browser", { page: p });
  const [files, a, b, c] = m.tabs.map((t) => t.id);
  return { model: m, titles: { [files!]: "Files", [a!]: "github.com/waifucave/moss/pull/812", [b!]: "github.com/waifucave/moss/pull/815", [c!]: "A page whose title is far too long to fit in any tab" } };
};

const sizes = [
  { tag: "1024", width: 1024 },
  { tag: "1440", width: 1440 },
] as const;

export const shellStories: Story[] = [
  ...iconSheets,
  ...guideStories,
  ...materialStories,
  {
    id: "shell/toggles",
    title: "The bar with the panel closed",
    notes: "The four shortcuts in full (Terminal, Changes, Files, Browser) and the one panel button. With the panel open none of them is drawn here: the panel button stands at the end of the panel's own row.",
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
    render: () => <Toggles kind="bot" shown={false} />,
  },
  ...[["", "en"], ["-ja", "ja"]].map(([tag, lang]) => ({
    id: `shell/kept-offer${tag}`,
    title: `Changes that weren't saved are offered (${lang === "ja" ? "Japanese" : "English"})`,
    notes: "A document opened again after its page, the app or the computer stopped: Keep has the changes back, Discard leaves the file as it is.",
    width: 640,
    height: 360,
    subject: "[data-kept-offer]",
    render: () => <Offer lang={lang!} />,
  })),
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
    { id: `shell/tabs-mixed-${tag}`, title: `One panel, four mixed tabs (${width})`, notes: "Changes, Terminal, Files and a browser page as tabs of one panel, the browser in front; no shortcuts in the row.", width, height: 420, subject: SUBJECT_TABS, render: () => <Tabs initial={mixed()} /> },
    { id: `shell/tabs-three-${tag}`, title: `One panel, three tabs (${width})`, notes: "Changes, Terminal and Files, and + for a new tab.", width, height: 420, subject: SUBJECT_TABS, render: () => <Tabs initial={three()} /> },
    { id: `shell/tabs-eight-${tag}`, title: `One panel, eight tabs (${width})`, notes: "Three terminals, the changes, the files and three browser pages: at 1024 the tabs keep six letters of their names or fold to their icons; the three terminals keep their numbers in view.", width, height: 420, subject: SUBJECT_TABS, render: () => { const m = eight(); const pages = m.tabs.filter((t) => t.kind === "browser"); return <Tabs initial={m} titles={Object.fromEntries(pages.map((t, i) => [t.id, ["Pull request 812", "Pull request 815", "Panels docs"][i]!]))} />; } },
    { id: `shell/tabs-names-${tag}`, title: `Names that share a start, and one too long (${width})`, notes: "Two pages of one site: their shared start fades, the part that tells them apart stays. The long title fades at its end; no ellipsis anywhere.", width, height: 420, subject: SUBJECT_TABS, render: () => { const n = named(); return <Tabs initial={n.model} titles={n.titles} />; } },
    { id: `shell/tabs-hover-${tag}`, title: `A panel tab hovered with a long name (${width})`, notes: "The hovered pill shows its whole name over its neighbours, up to 320 px; the row does not move.", width, height: 420, subject: SUBJECT_TABS, render: () => { const n = named(); return <Act act={{ kind: "hover", target: "[data-panel-tab]:nth-of-type(4) .cl-tab__main", y: 0.5 }}><Tabs initial={n.model} titles={n.titles} /></Act>; } },
    { id: `shell/tabs-plus-menu-${tag}`, title: `+ hovered: the menu of tab types (${width})`, notes: "Resting on + opens the menu of tab types; a press on + opens the picker as a tab.", width, height: 420, subject: SUBJECT_TABS, render: () => <Act act={{ kind: "hover", target: ".cl-panel-tabs__new", y: 0.5 }}><Tabs initial={three()} /></Act> },
    { id: `shell/address-${tag}`, title: `The address line (${width})`, notes: "The browser's address in a thin box on the panel's ground, its words at the left.", width, height: 480, subject: ".cl-browser__address", render: () => <Tabs real initial={T.openTab(T.EMPTY_TABS, "browser", { page: TAB_VIEWS[0]!.id })} /> },
    { id: `shell/address-focused-${tag}`, title: `The address line, focused (${width})`, notes: "With the focus the box's line is the person's colour; no second ring around it.", width, height: 480, subject: ".cl-browser__address", render: () => <Act act={{ kind: "focus", target: ".cl-browser__address" }}><Tabs real initial={T.openTab(T.EMPTY_TABS, "browser", { page: TAB_VIEWS[0]!.id })} /></Act> },
    { id: `shell/tabs-key-focus-${tag}`, title: `A panel tab reached by the keyboard (${width})`, notes: "A tab, a button or a row reached with the keyboard shows a thin ring in a soft grey, inside its corner (focus.ring.*); a mouse press shows none.", width, height: 420, subject: SUBJECT_TABS, render: () => <Act act={{ kind: "focus", target: ".cl-panel-tabs [role=tab]" }}><Tabs initial={three()} /></Act> },
    { id: `shell/tabs-options-${tag}`, title: `The type picker, a tab of its own (${width})`, notes: "+ pressed: a New tab in front whose page lists every panel the session can open; one press puts that panel in its place.", width, height: 420, subject: "[data-panel-options] [data-panel-option]", render: () => <Tabs initial={{ ...mixed(), front: null }} /> },
    { id: `shell/tabs-browser-${tag}`, title: `A browser page in front (${width})`, notes: "The real browser panel over a stand-in browser: each of its pages is a tab, and the panel draws the one page with its address line and controls, no strip of its own.", width, height: 480, subject: ".cl-browser-panel .cl-browser__frame", render: () => <Tabs real initial={T.openTab(T.EMPTY_TABS, "browser", { page: TAB_VIEWS[0]!.id })} /> },
    { id: `shell/tabs-closing-${tag}`, title: `Closing the last tab shows the options page (${width})`, notes: "One tab left, closed with its mark: the panel stays open on the options page.", width, height: 420, subject: "[data-panel-options] [data-panel-option]", render: () => <Tabs initial={T.closeTab(T.openTab(T.EMPTY_TABS, "files"), "files")} /> },
  ] satisfies Story[]),
];
