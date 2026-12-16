import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { runtimeWith, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import type { ReactElement, ReactNode } from "react";
import { PanelHost } from "../client/PanelHost";
import { PanelOptions } from "../client/PanelOptions";
import { layoutFor, PanelTabRow, TAB_READABLE } from "../client/PanelTabRow";
import { belongsIn, PanelToggles } from "../client/PanelToggles";
import * as T from "../client/panel-tabs";
import type { PanelView } from "../client/panel-types";

afterEach(cleanup);

/** The host reads the core's notices of held frames (the close guard), so it renders in a test layer of its own, not in whatever
 *  layer an earlier test file in the same process left set up. */
const host = (ui: ReactElement) => render(ui, { wrapper: ({ children }: { children?: ReactNode }) => <TestLayer runtime={runtimeWith({})}>{children}</TestLayer> });

const none = () => undefined;
const props = { shown: false, onShortcut: none, onPanel: none };

describe("the bar", () => {
  test("with the panel closed: four shortcuts in full and one panel button; a press reaches the host", () => {
    const onShortcut = mock((_id: string) => undefined);
    const onPanel = mock(() => undefined);
    render(<PanelToggles kind="coding" shortcuts={["terminal", "diff", "files", "browser"]} shown={false} onShortcut={onShortcut} onPanel={onPanel} />);
    expect(screen.getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual(["Terminal", "Changes", "Files", "Browser", "Panel"]);
    fireEvent.click(screen.getByRole("button", { name: "Terminal" }));
    expect(onShortcut).toHaveBeenCalledWith("terminal");
    fireEvent.click(screen.getByRole("button", { name: "Panel" }));
    expect(onPanel).toHaveBeenCalledTimes(1);
  });

  test("the session column has a button of its own, first, pressed while it shows", () => {
    const onToggle = mock(() => undefined);
    render(<PanelToggles kind="coding" shortcuts={["terminal"]} shown={false} onShortcut={none} onPanel={none} column={{ open: true, onToggle }} />);
    expect(screen.getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual(["Session", "Terminal", "Panel"]);
    expect(screen.getByRole("button", { name: "Session" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Session" }));
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  test("a button that arrives late takes the room held for it: every button drawn keeps its place in the row, a slot that ends up empty moves none while the pointer is on the bar, and the panel button never moves", () => {
    const places = () => [...document.querySelectorAll(".cl-panel-toggles > *")].map((e) => e.getAttribute("aria-label") ?? `slot:${e.getAttribute("data-slot")}`);
    const first = render(<PanelToggles kind="coding" shortcuts={[]} shown={false} onShortcut={none} onPanel={none} loading column={{ open: false, onToggle: none }} />);
    expect(places()).toEqual(["Session", "slot:terminal", "slot:diff", "slot:files", "slot:browser", "Panel"]);
    first.unmount();
    // The browser arrives first, then the files, then the terminal and the changes: in any order, each lands where its room was.
    for (const have of [["browser"], ["browser", "files"], ["files", "browser", "terminal"], ["terminal", "diff", "files", "browser"]] as const) {
      const view = render(<PanelToggles kind="coding" shortcuts={have} shown={false} onShortcut={none} onPanel={none} loading column={{ open: false, onToggle: none }} />);
      const now = places();
      expect(now).toHaveLength(6);
      expect(now.at(-1)).toBe("Panel");
      expect(now[0]).toBe("Session");
      for (const [i, name] of ["Terminal", "Changes", "Files", "Browser"].entries()) {
        const id = ["terminal", "diff", "files", "browser"][i]!;
        expect(now[i + 1]).toBe(have.includes(id as never) ? name : `slot:${id}`);
      }
      view.unmount();
    }
    // A slot that ends up empty (nothing fills the files panel) does not move a drawn button when the last answer lands: it is kept until the session changes.
    const tree = (props: { loading: boolean; roomKey: string }) => <PanelToggles kind="coding" shortcuts={["terminal", "diff", "browser"]} shown={false} onShortcut={none} onPanel={none} column={{ open: false, onToggle: none }} {...props} />;
    const view = render(tree({ loading: true, roomKey: "a" }));
    expect(places()).toEqual(["Session", "Terminal", "Changes", "slot:files", "Browser", "Panel"]);
    view.rerender(tree({ loading: false, roomKey: "a" }));
    expect(places()).toEqual(["Session", "Terminal", "Changes", "slot:files", "Browser", "Panel"]);
    // Another session: the room starts over, and with everything answered at once there is no gap.
    view.rerender(tree({ loading: false, roomKey: "b" }));
    expect(places()).toEqual(["Session", "Terminal", "Changes", "Browser", "Panel"]);
  });

  test("with the panel open the shortcuts are the panel row's, and the panel button is pressed", () => {
    render(<PanelToggles kind="coding" shortcuts={["terminal"]} shown onShortcut={none} onPanel={none} />);
    expect(screen.queryByRole("button", { name: "Terminal" })).toBeNull();
    expect(screen.getByRole("button", { name: "Panel" }).getAttribute("aria-pressed")).toBe("true");
  });

  test("a bot's tab never offers the terminal, the changes or the files, even when the host asks", () => {
    render(<PanelToggles kind="bot" shortcuts={["session", "terminal", "diff", "files", "browser"]} {...props} />);
    for (const name of ["Terminal", "Changes", "Files"]) expect(screen.queryByRole("button", { name })).toBeNull();
    expect(screen.getByRole("button", { name: "Browser" })).toBeTruthy();
  });
});

describe("the row, the options page and the host", () => {
  const model = T.openTab(T.openTab(T.EMPTY_TABS, "terminal"), "files");
  const look = (t: T.PanelTab) => ({ title: t.kind === "files" ? "Files" : "Terminal", icon: <i /> });

  test("the row draws a tab for each panel, the front one selected, with a close mark and a + for the options page", () => {
    const onFront = mock((_id: string) => undefined);
    const onClose = mock((_id: string) => undefined);
    const onNew = mock(() => undefined);
    render(<PanelTabRow model={model} look={look} onFront={onFront} onClose={onClose} onNew={onNew} />);
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((t) => t.textContent)).toEqual(["Terminal", "Files"]);
    expect(tabs.map((t) => t.getAttribute("aria-selected"))).toEqual(["false", "true"]);
    fireEvent.click(tabs[0]!);
    expect(onFront).toHaveBeenCalledWith("terminal");
    fireEvent.click(screen.getByRole("button", { name: "Close Files" }));
    expect(onClose).toHaveBeenCalledWith("files");
    fireEvent.click(screen.getByRole("button", { name: "New tab" }));
    expect(onNew).toHaveBeenCalledTimes(1);
  });

  const shortcuts = ["terminal", "diff", "files", "browser"].map((id) => ({ id, label: id === "diff" ? "Changes" : id[0]!.toUpperCase() + id.slice(1), pressed: id === "files", icon: <i /> }));
  /** Gives the row the width a layout would. */
  const widthed = (px: number, ui: ReactElement) => {
    const was = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
    Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => px });
    try { return render(ui); } finally { if (was) Object.defineProperty(HTMLElement.prototype, "clientWidth", was); else delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth; }
  };
  const row = (extra: Partial<Parameters<typeof PanelTabRow>[0]> = {}) => <PanelTabRow model={model} look={look} onFront={none} onClose={none} onNew={none} shortcuts={shortcuts} onShortcut={none} {...extra} />;

  test("the room decides: shortcuts beside readable tabs; then folded into + first; then icon-only tabs; a title is never cut below six letters", () => {
    // Wide: shortcuts inline, full titles.
    expect(layoutFor(900, 2, 4)).toEqual({ inline: true, compact: false });
    // Two tabs need 2 x TAB_READABLE; four shortcuts 128 more; + and padding 52.
    const need = 2 * TAB_READABLE;
    expect(layoutFor(need + 128 + 52, 2, 4)).toEqual({ inline: true, compact: false });
    expect(layoutFor(need + 128 + 51, 2, 4)).toEqual({ inline: false, compact: false });
    expect(layoutFor(need + 52, 2, 4)).toEqual({ inline: false, compact: false });
    expect(layoutFor(need + 51, 2, 4)).toEqual({ inline: false, compact: true });
    expect(layoutFor(undefined, 9, 4)).toEqual({ inline: true, compact: false });
  });

  test("wide: the shortcuts sit in the row, the front tab's pressed, and + opens the options page", () => {
    const onNew = mock(() => undefined);
    widthed(900, row({ onNew }));
    expect(screen.getAllByRole("button", { name: /^(Terminal|Changes|Files|Browser)$/ }).map((b) => b.getAttribute("aria-pressed"))).toEqual(["false", "false", "true", "false"]);
    fireEvent.click(screen.getByRole("button", { name: "New tab" }));
    expect(onNew).toHaveBeenCalledTimes(1);
  });

  test("narrower: the shortcuts fold into the + menu, which marks what is showing; the tabs keep their titles", () => {
    const onShortcut = mock((_id: string) => undefined);
    const onNew = mock(() => undefined);
    widthed(2 * TAB_READABLE + 60, row({ onShortcut, onNew }));
    expect(document.querySelector('.cl-panel-tabs > [data-shortcut]')).toBeNull();
    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual(["Terminal", "Files"]);
    fireEvent.click(screen.getByRole("button", { name: "New tab" }));
    expect(onNew).not.toHaveBeenCalled();
    expect(screen.getAllByRole("menuitemcheckbox").map((i) => `${i.textContent}:${i.getAttribute("aria-checked")}`)).toEqual(["Terminal:false", "Changes:false", "Files:true", "Browser:false"]);
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Browser" }));
    expect(onShortcut).toHaveBeenCalledWith("browser");
    fireEvent.click(screen.getByRole("button", { name: "New tab" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "More panels" }));
    expect(onNew).toHaveBeenCalledTimes(1);
  });

  test("too narrow for readable titles: each tab is its icon alone, named on hover and for a screen reader", () => {
    widthed(100, row());
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((t) => t.textContent)).toEqual(["", ""]);
    expect(tabs.map((t) => t.getAttribute("aria-label"))).toEqual(["Terminal", "Files"]);
    expect(tabs.map((t) => t.getAttribute("title"))).toEqual(["Terminal", "Files"]);
  });

  test("tabs drag to reorder, and the arrow keys move the front", () => {
    const onReorder = mock((_id: string, _to: number) => undefined);
    const onFront = mock((_id: string) => undefined);
    render(<PanelTabRow model={model} look={look} onFront={onFront} onClose={none} onNew={none} onReorder={onReorder} />);
    const [terminal, files] = [...document.querySelectorAll<HTMLElement>("[data-panel-tab]")];
    fireEvent.dragStart(files!);
    fireEvent.drop(terminal!);
    expect(onReorder).toHaveBeenCalledWith("files", 0);
    fireEvent.keyDown(screen.getByRole("tab", { name: "Files" }), { key: "ArrowLeft" });
    expect(onFront).toHaveBeenCalledWith("terminal");
  });

  test("the options page lists what it is given, each a press that opens it, and the session column's toggle", () => {
    const onOpen = mock((_id: string) => undefined);
    const onToggle = mock(() => undefined);
    render(<PanelOptions options={[{ id: "terminal", title: "Terminal", icon: <i /> }, { id: "p#x", title: "Notes", icon: <i /> }]} onOpen={onOpen} column={{ open: false, onToggle }} />);
    fireEvent.click(document.querySelector('[data-panel-option="p#x"]')!);
    expect(onOpen).toHaveBeenCalledWith("p#x");
    fireEvent.click(document.querySelector('[data-panel-option="session"]')!);
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  test("a panel no installed plugin fills shows the host's placeholder, which says so", () => {
    const onFindPlugin = mock((_id: string) => undefined);
    host(<PanelHost kind="coding" views={[{ id: "browser", title: "Browser" }]} front="browser" row={null} options={null} onFindPlugin={onFindPlugin} />);
    expect(screen.getByText("No plugin shows the browser here yet")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Find a plugin" }));
    expect(onFindPlugin).toHaveBeenCalledWith("browser");
  });

  test("the front tab shows, the others stay drawn but hidden; no tab in front shows the options page; a view can bring its own header", () => {
    const views: PanelView[] = [
      { id: "browser", title: "Browser", content: (header) => <p>{header ? "has a header slot" : "page"}</p> },
      { id: "terminal", title: "Terminal", content: <p>shell</p> },
      { id: "files", title: "Files", content: <p>never shown</p> },
    ];
    const hidden = () => [...document.querySelectorAll<HTMLElement>(".cl-panel__view")].map((v) => `${v.getAttribute("data-view")}:${v.hasAttribute("hidden") ? "hidden" : "shown"}`);
    const first = host(<PanelHost kind="coding" views={views} front="terminal" row={<b>row</b>} options={<i data-options />} />);
    expect(hidden()).toEqual(["browser:hidden", "terminal:shown", "files:hidden"]);
    expect(document.querySelector("[data-options]")).toBeNull();
    first.unmount();
    host(<PanelHost kind="coding" views={views} front={null} options={<i data-options />} row={<b>row</b>} />);
    expect(document.querySelector("[data-options]")).not.toBeNull();
    expect(hidden()).toEqual(["browser:hidden", "terminal:hidden", "files:hidden"]);
  });

  test("a view marked onlyFront is drawn only while in front, and one view can serve several tabs", () => {
    const views: PanelView[] = [{ id: "browser", title: "Browser", onlyFront: true, covers: ["browser:1", "browser:2"], content: <p>a page</p> }, { id: "terminal", title: "Terminal", content: <p>shell</p> }];
    const first = host(<PanelHost kind="coding" views={views} front="browser:2" row={null} options={null} />);
    expect(screen.getByText("a page")).toBeTruthy();
    first.unmount();
    host(<PanelHost kind="coding" views={views} front="terminal" row={null} options={null} />);
    expect(screen.queryByText("a page")).toBeNull();
    expect(screen.getByText("shell")).toBeTruthy();
  });

  test("in a bot's tab, the terminal, the changes and the files are never drawn; its agent and the browser are", () => {
    host(
      <PanelHost
        kind="bot"
        views={[
          { id: "files", title: "Files", content: <p>a folder</p> },
          { id: "terminal", title: "Terminal", content: <p>a shell</p>, sessions: ["coding", "bot"] },
          { id: "diff", title: "Changes", content: <p>a diff</p> },
          { id: "agent:agent-export", title: "Fix the CSV export's dates", content: <p>the agent</p> },
          { id: "browser", title: "Browser", content: <p>a page</p> },
        ]}
        front="browser"
        row={null}
        options={null}
      />,
    );
    for (const text of ["a folder", "a shell", "a diff"]) expect(screen.queryByText(text)).toBeNull();
    expect(screen.getByText("the agent")).toBeTruthy();
    expect(screen.getByText("a page")).toBeTruthy();
  });

  test("a view's own kinds count, but never let a code-only panel into a bot's tab", () => {
    expect(belongsIn({ id: "notes", sessions: ["coding"] }, "bot")).toBe(false);
    expect(belongsIn({ id: "notes", sessions: ["coding"] }, "coding")).toBe(true);
    expect(belongsIn({ id: "notes" }, "bot")).toBe(true);
    expect(belongsIn({ id: "files", sessions: ["bot"] }, "bot")).toBe(false);
    expect(belongsIn({ id: "files" }, "coding")).toBe(true);
  });
});
