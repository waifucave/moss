// MOCK, gallery only (nothing under ../client imports this file): the owner's single side panel (G5's plan). The title bar keeps ONE side-panel
// button; the panel has a tab strip where every open panel is a tab (a browser page among them); the first open and the + tab show an options page
// that lists every panel kind with its own icon. Drawn with plain markup and the shell's tokens, so the pictures show the look, not the final code.
import { AppWindow, ChevronDown, Columns2, FileDiff, FileText, Folder, Globe, Maximize2, Minimize2, PanelRight, PenTool, Plus, Presentation, Sheet, SquareTerminal, X } from "lucide-react";
import type { ReactNode } from "react";
import "./side-panel-mock.css";
import type { Story } from "./story";

const ic = { size: 16, strokeWidth: 1.75, "aria-hidden": true, focusable: "false" } as const;
// Ink placeholders for the three kinds that have no icon of their own yet: Screen, 3D and Avatar.
const Screen = () => <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="12" rx="2" /><path d="M8 20h8M12 16v4" /></svg>;
const Cube = () => <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 3 20 7.5v9L12 21l-8-4.5v-9z" /><path d="M4 7.5 12 12l8-4.5M12 12v9" /></svg>;
const Avatar = () => <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="4" /><path d="M5 20c0-3.9 3.1-6 7-6s7 2.1 7 6" /></svg>;

interface Kind { id: string; name: string; hint: string; icon: ReactNode }
const KINDS: Kind[] = [
  { id: "browser", name: "Browser", hint: "A web page", icon: <Globe {...ic} /> },
  { id: "terminal", name: "Terminal", hint: "A shell in the session's folder", icon: <SquareTerminal {...ic} /> },
  { id: "diff", name: "Changes", hint: "What the session changed", icon: <FileDiff {...ic} /> },
  { id: "files", name: "Files", hint: "The session's folder", icon: <Folder {...ic} /> },
  { id: "documents", name: "Documents", hint: "Write and edit a document", icon: <FileText {...ic} /> },
  { id: "sheets", name: "Sheets", hint: "A spreadsheet", icon: <Sheet {...ic} /> },
  { id: "slides", name: "Slides", hint: "A slide deck", icon: <Presentation {...ic} /> },
  { id: "vector", name: "Vector", hint: "Draw and edit a vector picture", icon: <PenTool {...ic} /> },
  { id: "editor", name: "MOSS Editor", hint: "Edit code files", icon: <AppWindow {...ic} /> },
  { id: "screen", name: "Screen", hint: "Watch the agent's screen", icon: <Screen /> },
  { id: "scene", name: "3D", hint: "A 3D scene", icon: <Cube /> },
  { id: "avatar", name: "Avatar", hint: "The character", icon: <Avatar /> },
];
const kind = (id: string) => KINDS.find((k) => k.id === id)!;

interface Tab { id: string; kind: string; title: string }
const T: Record<string, Tab> = {
  t1: { id: "t1", kind: "browser", title: "Release notes - Docs" },
  t2: { id: "t2", kind: "terminal", title: "Terminal" },
  t3: { id: "t3", kind: "documents", title: "Plan.md" },
  t4: { id: "t4", kind: "diff", title: "Changes" },
};
const ALL = [T.t1!, T.t2!, T.t3!, T.t4!];

/** The bar's four shortcuts: they only open or bring forward a tab in the panel; pressed = the tab in front is of that kind. */
const SHORTCUTS = [["terminal", "Terminal"], ["diff", "Changes"], ["files", "Files"], ["browser", "Browser"]] as const;
function Bar({ front, panelOpen = true }: { front?: string; panelOpen?: boolean }) {
  return (
    <div className="spm-bar">
      <div className="spm-bar__sessions">
        <span className="spm-stab" data-current="">Side panel plan</span>
        <span className="spm-stab">Fix the files filter</span>
      </div>
      <span className="spm-bar__state">Waiting for you</span>
      {SHORTCUTS.map(([id, name]) => (
        <button key={id} type="button" className="spm-bar__btn" aria-pressed={front === id || undefined} aria-label={name} title={name}>{kind(id).icon}</button>
      ))}
      <span className="spm-bar__sep" aria-hidden="true" />
      <button type="button" className="spm-bar__btn" aria-pressed={panelOpen || undefined} aria-label="Side panel" title="Hide the side panel"><PanelRight size={18} strokeWidth={1.75} aria-hidden="true" /></button>
      <button type="button" className="spm-bar__btn" aria-label="More"><ChevronDown size={14} strokeWidth={2} aria-hidden="true" /></button>
    </div>
  );
}

function Strip({ tabs, active, options, full, narrow, dragging }: { tabs: Tab[]; active?: string; options?: boolean; full?: boolean; narrow?: boolean; dragging?: string }) {
  return (
    <div className="spm-strip" role="tablist" aria-label="Side panel" data-narrow={narrow || undefined}>
      {tabs.map((t) => (
        <div key={t.id} className="spm-tab" role="tab" aria-selected={!options && t.id === active} data-active={(!options && t.id === active) || undefined} data-dragging={t.id === dragging || undefined}>
          <span className="spm-tab__icon">{kind(t.kind).icon}</span>
          <span className="spm-tab__title">{t.title}</span>
          <span className="spm-tab__close" aria-hidden="true"><X size={13} strokeWidth={2} /></span>
        </div>
      ))}
      <button type="button" className="spm-new" aria-label="New tab" aria-pressed={options || undefined}><Plus size={16} strokeWidth={1.75} aria-hidden="true" /></button>
      <span className="spm-strip__fill" />
      <button type="button" className="spm-new" aria-label={full ? "Exit full screen (Esc)" : "Full screen"} title={full ? "Exit full screen (Esc)" : "Full screen"}>
        {full ? <Minimize2 size={15} strokeWidth={1.75} aria-hidden="true" /> : <Maximize2 size={15} strokeWidth={1.75} aria-hidden="true" />}
      </button>
    </div>
  );
}

function PageBody({ active }: { active: string }) {
  return <div className="spm-content">{pageOf(active)}</div>;
}
function pageOf(active: string) {
  if (active === "browser") {
    return (
      <>
        <div className="spm-address"><Globe size={14} strokeWidth={1.75} aria-hidden="true" /><span>docs.example.com/moss/release-notes</span></div>
        <div className="spm-page"><h3>Release notes</h3><p className="spm-line spm-w90" /><p className="spm-line spm-w75" /><p className="spm-line spm-w85" /><h3>Fixes</h3><p className="spm-line spm-w80" /><p className="spm-line spm-w60" /></div>
      </>
    );
  }
  if (active === "terminal") {
    return <pre className="spm-term">{"~/moss $ git status --short\n M plugins/moss/shell/client/Shell.tsx\n M plugins/moss/shell/client/PanelHost.tsx\n~/moss $ bun test plugins/moss/shell\n 42 pass\n 0 fail\n~/moss $ "}</pre>;
  }
  if (active === "documents") {
    return <div className="spm-page spm-doc"><h3>Side panel plan</h3><p className="spm-line spm-w90" /><p className="spm-line spm-w85" /><p className="spm-line spm-w70" /><h4>Steps</h4><p className="spm-line spm-w80" /><p className="spm-line spm-w65" /></div>;
  }
  return (
    <div className="spm-diff">
      <div className="spm-diff__file">plugins/moss/shell/client/Shell.tsx <span className="spm-add">+41</span> <span className="spm-del">-12</span></div>
      <div className="spm-diff__row spm-diff__row--del">- const open = panels[key] ?? [];</div>
      <div className="spm-diff__row spm-diff__row--add">+ const tabs = panelTabs[key] ?? [];</div>
      <div className="spm-diff__row spm-diff__row--add">+ const active = activeTab[key];</div>
      <div className="spm-diff__row">  const agent = agents[key];</div>
    </div>
  );
}

function Options() {
  return (
    <div className="spm-options" data-spm-options="">
      <h2 className="spm-options__title">Open in the side panel</h2>
      <p className="spm-options__hint">Pick what to open. It becomes a tab.</p>
      <ul className="spm-options__grid">
        {KINDS.map((k) => (
          <li key={k.id}>
            <button type="button" className="spm-option">
              <span className="spm-option__icon">{k.icon}</span>
              <span className="spm-option__text"><span className="spm-option__name">{k.name}</span><span className="spm-option__hint">{k.hint}</span></span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}


function Group({ tabs, active, options, full, narrow, dragging }: { tabs: Tab[]; active?: string; options?: boolean; full?: boolean; narrow?: boolean; dragging?: string }) {
  return (
    <section className="spm-group" aria-label="Panel group" data-narrow={narrow || undefined}>
      <Strip tabs={tabs} {...(active !== undefined ? { active } : {})} {...(options ? { options } : {})} {...(full ? { full } : {})} {...(narrow ? { narrow } : {})} {...(dragging !== undefined ? { dragging } : {})} />
      {options ? <Options /> : <PageBody active={tabs.find((t) => t.id === active)!.kind} />}
    </section>
  );
}

function Handle({ state, areaW, width }: { state: "hover" | "focus"; areaW: number; width: number }) {
  return <div className="spm-handle" role="separator" aria-orientation="vertical" aria-label="Resize the side panel" aria-valuenow={areaW} aria-valuemin={320} aria-valuemax={Math.round(width * 0.6)} tabIndex={0} data-state={state}><span className="spm-handle__grip" /></div>;
}

function Frame({ width, height, front, area, areaW, full, panelOpen }: { width: number; height: number; front?: string; area: ReactNode; areaW: number; full?: boolean; panelOpen?: boolean }) {
  return (
    <div className="spm" style={{ width, height }}>
      <div className="spm-sidebar"><div className="spm-sidebar__brand">MOSS Code</div>{["Side panel plan", "Fix the files filter", "Canvas start page"].map((x, i) => <div key={x} className="spm-sidebar__row" data-current={i === 0 || undefined}>{x}</div>)}</div>
      <div className="spm-main">
        <Bar {...(front !== undefined ? { front } : {})} {...(panelOpen === false ? { panelOpen } : {})} />
        <div className="spm-body">
          <div className="spm-conv">
            <div className="spm-msg spm-msg--user">Open the release notes and the plan next to each other.</div>
            <p className="spm-line spm-w90" /><p className="spm-line spm-w80" /><p className="spm-line spm-w60" />
            <div className="spm-composer">Message MOSS</div>
          </div>
          {!full && <aside className="spm-area" style={{ width: areaW }} aria-label="Side panel">{area}</aside>}
        </div>
      </div>
      {full && <aside className="spm-area spm-area--full" aria-label="Side panel, full screen">{area}</aside>}
    </div>
  );
}

function Mock({ width, height, options, active = "t1", handle }: { width: number; height: number; options?: boolean; active?: string; handle?: "hover" | "focus" }) {
  const areaW = width >= 1300 ? 560 : 420;
  const front = options ? undefined : T[active]!.kind;
  return <Frame width={width} height={height} {...(front !== undefined ? { front } : {})} areaW={areaW} area={<>{handle !== undefined && <Handle state={handle} areaW={areaW} width={width} />}<Group tabs={ALL} active={active} {...(options ? { options } : {})} /></>} />;
}

function Split({ width, height }: { width: number; height: number }) {
  const areaW = width >= 1300 ? 840 : 444;
  const narrow = width < 1300;
  return (
    <Frame width={width} height={height} front="browser" areaW={areaW} area={
      <>
        <Handle state="hover" areaW={areaW} width={width} />
        <Group tabs={[T.t2!, T.t4!]} active="t2" {...(narrow ? { narrow } : {})} />
        <div className="spm-divider" role="separator" aria-orientation="vertical" aria-label="Resize the two panels" />
        <Group tabs={[T.t1!, T.t3!]} active="t1" {...(narrow ? { narrow } : {})} />
      </>
    } />
  );
}

function Drop({ width, height }: { width: number; height: number }) {
  const areaW = 560;
  return (
    <Frame width={width} height={height} front="terminal" areaW={areaW} area={
      <>
        <Group tabs={[T.t2!, T.t4!, T.t1!]} active="t2" dragging="t1" />
        <div className="spm-drop" aria-hidden="true">
          <Columns2 size={22} strokeWidth={1.75} />
          <span className="spm-drop__text">Drop to open beside</span>
          <span className="spm-drop__hint">A second panel opens on this side</span>
        </div>
        <div className="spm-ghost" aria-hidden="true"><span className="spm-tab__icon"><Globe size={16} strokeWidth={1.75} /></span><span className="spm-tab__title">Release notes - Docs</span></div>
      </>
    } />
  );
}

function Full({ width, height }: { width: number; height: number }) {
  return <Frame width={width} height={height} front="browser" areaW={0} full area={<Group tabs={[T.t1!, T.t2!, T.t4!]} active="t1" full />} />;
}

const SIZES = [{ w: 1024, h: 700 }, { w: 1440, h: 900 }] as const;
export const sidePanelMockStories: Story[] = [
  ...SIZES.map(({ w, h }) => ({
    id: `shell/side-panel-tabs-${w}`,
    title: `Side panel mock: four mixed tabs (${w} × ${h})`,
    notes: "MOCK for the plan, not shipped code. The bar has four shortcuts (Terminal, Changes, Files, Browser) and ONE panel button; the shortcut of the tab in front is pressed. The panel's inner edge is the resize handle (1024: hovered, 1440: keyboard-focused). The strip holds a browser page, Terminal, a document and Changes; the browser page is in front.",
    width: w,
    height: h,
    render: () => <Mock width={w} height={h} handle={w === 1440 ? "focus" : "hover"} />,
  })),
  ...SIZES.map(({ w, h }) => ({
    id: `shell/side-panel-options-${w}`,
    title: `Side panel mock: the options page (${w} × ${h})`,
    notes: "MOCK for the plan. The first open of the panel, and the + tab, show every panel kind with its own icon and name. Screen, 3D and Avatar draw ink placeholders. No shortcut is pressed: no tab is in front.",
    width: w,
    height: h,
    render: () => <Mock width={w} height={h} options />,
  })),
  {
    id: "shell/side-panel-tabs-changes-1440",
    title: "Side panel mock: Changes in front (1440 × 900)",
    notes: "MOCK for the plan. The same four tabs with Changes in front; the Changes shortcut is pressed.",
    width: 1440,
    height: 900,
    render: () => <Mock width={1440} height={900} active="t4" />,
  },
  ...SIZES.map(({ w, h }) => ({
    id: `shell/side-panel-split-${w}`,
    title: `Side panel mock: two tabbed panels side by side (${w} × ${h})`,
    notes: `MOCK for the plan. Two panel groups, each with its own tab strip, + and full-screen button: Terminal (in front) and Changes on the left, a browser page (in front, the group last used, so Browser is pressed in the bar) and a document on the right. A thin divider sits between them, drawn as the resize handle at rest; the outer handle is hovered. The conversation keeps at least 360 px.${w < 1300 ? " At 1024 each group is about 220 px: tabs shrink to an icon and a cut title, and inactive tabs lose their close button." : ""}`,
    width: w,
    height: h,
    render: () => <Split width={w} height={h} />,
  })),
  {
    id: "shell/side-panel-split-drop-1440",
    title: "Side panel mock: a tab dragged out, drop hint (1440 × 900)",
    notes: "MOCK for the plan. One tab (the browser page) is being dragged out of the only group. A soft overlay over the right half of the panel area says where the second group would land.",
    width: 1440,
    height: 900,
    render: () => <Drop width={1440} height={900} />,
  },
  ...SIZES.map(({ w, h }) => ({
    id: `shell/side-panel-full-${w}`,
    title: `Side panel mock: the panel in full screen (${w} × ${h})`,
    notes: "MOCK for the plan. The panel covers the sidebar and the conversation under the window's own bar; the session tabs and the bar stay. The panel's full-screen button shows its exit state (two inward arrows); Esc exits. A browser page is in front with Terminal and Changes beside it.",
    width: w,
    height: h,
    render: () => <Full width={w} height={h} />,
  })),
];
