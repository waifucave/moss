// MOCK, gallery only (nothing under ../client imports this file): the owner's single side panel (G5's plan). The title bar keeps ONE side-panel
// button; the panel has a tab strip where every open panel is a tab (a browser page among them); the first open and the + tab show an options page
// that lists every panel kind with its own icon. Drawn with plain markup and the shell's tokens, so the pictures show the look, not the final code.
import { AppWindow, ChevronDown, FileDiff, FileText, Folder, Globe, PanelRight, PenTool, Plus, Presentation, Sheet, SquareTerminal, X } from "lucide-react";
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

const TABS = [
  { id: "t1", kind: "browser", title: "Release notes - Docs" },
  { id: "t2", kind: "terminal", title: "Terminal" },
  { id: "t3", kind: "documents", title: "Plan.md" },
  { id: "t4", kind: "diff", title: "Changes" },
];

function Strip({ active, options }: { active: string; options?: boolean }) {
  return (
    <div className="spm-strip" role="tablist" aria-label="Side panel">
      {TABS.map((t) => (
        <div key={t.id} className="spm-tab" role="tab" aria-selected={!options && t.id === active} data-active={(!options && t.id === active) || undefined}>
          <span className="spm-tab__icon">{kind(t.kind).icon}</span>
          <span className="spm-tab__title">{t.title}</span>
          <span className="spm-tab__close" aria-hidden="true"><X size={13} strokeWidth={2} /></span>
        </div>
      ))}
      <button type="button" className="spm-new" aria-label="New tab" aria-pressed={options || undefined}><Plus size={16} strokeWidth={1.75} aria-hidden="true" /></button>
    </div>
  );
}

function PageBody({ active }: { active: string }) {
  if (active === "t1") {
    return (
      <>
        <div className="spm-address"><Globe size={14} strokeWidth={1.75} aria-hidden="true" /><span>docs.example.com/moss/release-notes</span></div>
        <div className="spm-page"><h3>Release notes</h3><p className="spm-line spm-w90" /><p className="spm-line spm-w75" /><p className="spm-line spm-w85" /><h3>Fixes</h3><p className="spm-line spm-w80" /><p className="spm-line spm-w60" /></div>
      </>
    );
  }
  if (active === "t2") {
    return <pre className="spm-term">{"~/moss $ git status --short\n M plugins/moss/shell/client/Shell.tsx\n M plugins/moss/shell/client/PanelHost.tsx\n~/moss $ bun test plugins/moss/shell\n 42 pass\n 0 fail\n~/moss $ "}</pre>;
  }
  if (active === "t3") {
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

function Mock({ width, height, options, active = "t1", handle }: { width: number; height: number; options?: boolean; active?: string; handle?: "hover" | "focus" }) {
  const panelW = width >= 1300 ? 560 : 420;
  return (
    <div className="spm" style={{ width, height }}>
      <div className="spm-sidebar"><div className="spm-sidebar__brand">MOSS Code</div>{["Side panel plan", "Fix the files filter", "Canvas start page"].map((s, i) => <div key={s} className="spm-sidebar__row" data-current={i === 0 || undefined}>{s}</div>)}</div>
      <div className="spm-main">
        <div className="spm-bar">
          <span className="spm-bar__title">Side panel plan</span>
          <span className="spm-bar__state">Waiting for you</span>
          <button type="button" className="spm-bar__btn" aria-pressed="true" aria-label="Side panel" title="Hide the side panel"><PanelRight size={18} strokeWidth={1.75} aria-hidden="true" /></button>
          <button type="button" className="spm-bar__btn" aria-label="More"><ChevronDown size={14} strokeWidth={2} aria-hidden="true" /></button>
        </div>
        <div className="spm-body">
          <div className="spm-conv">
            <div className="spm-msg spm-msg--user">Open the release notes and the plan next to each other.</div>
            <p className="spm-line spm-w90" /><p className="spm-line spm-w80" /><p className="spm-line spm-w60" />
            <div className="spm-composer">Message MOSS</div>
          </div>
          <aside className="spm-panel" style={{ width: panelW }} aria-label="Side panel">
            {handle !== undefined && <div className="spm-handle" role="separator" aria-orientation="vertical" aria-label="Resize the side panel" aria-valuenow={panelW} aria-valuemin={320} aria-valuemax={Math.round(width * 0.6)} tabIndex={0} data-state={handle}><span className="spm-handle__grip" /></div>}
            <Strip active={active} options={options} />
            {options ? <Options /> : <PageBody active={active} />}
          </aside>
        </div>
      </div>
    </div>
  );
}

const SIZES = [{ w: 1024, h: 700 }, { w: 1440, h: 900 }] as const;
export const sidePanelMockStories: Story[] = [
  ...SIZES.map(({ w, h }) => ({
    id: `shell/side-panel-tabs-${w}`,
    title: `Side panel mock: four mixed tabs (${w} × ${h})`,
    notes: "MOCK for the plan, not shipped code. The panel's inner edge is the resize handle (1024: hovered, 1440: keyboard-focused). One side-panel button in the bar. The strip holds a browser page, Terminal, a document and Changes as tabs of the same strip; the browser page is in front.",
    width: w,
    height: h,
    render: () => <Mock width={w} height={h} handle={w === 1440 ? "focus" : "hover"} />,
  })),
  ...SIZES.map(({ w, h }) => ({
    id: `shell/side-panel-options-${w}`,
    title: `Side panel mock: the options page (${w} × ${h})`,
    notes: "MOCK for the plan. The first open of the panel, and the + tab, show every panel kind with its own icon and name. Screen, 3D and Avatar draw ink placeholders.",
    width: w,
    height: h,
    render: () => <Mock width={w} height={h} options />,
  })),
  {
    id: "shell/side-panel-tabs-changes-1440",
    title: "Side panel mock: Changes in front (1440 × 900)",
    notes: "MOCK for the plan. The same four tabs with Changes in front.",
    width: 1440,
    height: 900,
    render: () => <Mock width={1440} height={900} active="t4" />,
  },
];
