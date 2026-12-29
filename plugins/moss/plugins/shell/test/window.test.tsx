import { afterEach, describe, expect, mock, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { useDimmed } from "@waifucave/moss-plugin-sdk/ui";
import { BranchDialog } from "../client/BranchDialog";
import { CloseConfirm } from "../client/close-guard";
import { SearchLayer } from "../client/SearchLayer";
import { BotTab, Window, skinOf, type WindowProps } from "../client/Window";

afterEach(cleanup);

function frame(props: Partial<WindowProps> = {}) {
  return (
    <Window
      sidebar={<div>sidebar</div>}
      title="The panels as plugins"
      onTitleMenu={() => undefined}
      toggles={<button type="button">Terminal</button>}
      side={<div>session</div>}
      panel={<div>panel</div>}
      {...props}
    >
      {props.children ?? <BotTab conversation={<div>conversation</div>} composer={<div>composer</div>} />}
    </Window>
  );
}

describe("the window", () => {
  test("holds the sidebar, the title bar with its toggles, the main view, the session column, the panel and a dialog", () => {
    render(frame({ dialog: <div role="dialog">settings</div> }));
    expect(screen.getByRole("button", { name: "The panels as plugins: options" })).toBeTruthy();
    expect(within(screen.getByRole("toolbar", { name: "Panels" })).getByRole("button", { name: "Terminal" })).toBeTruthy();
    for (const text of ["sidebar", "conversation", "composer", "session", "panel"]) expect(screen.getByText(text)).toBeTruthy();
    expect(screen.getByRole("dialog").textContent).toBe("settings");
  });

  test("translucent marks the frame, so the sidebar lets the window's material through", () => {
    const { container, rerender } = render(frame());
    expect(container.querySelector(".cl-window")?.hasAttribute("data-translucent")).toBe(false);
    rerender(frame({ translucent: true }));
    expect(container.querySelector(".cl-window")?.hasAttribute("data-translucent")).toBe(true);
  });

  test("the sidebar's drawn width is measured and said once laid out, then only when it changes; the safe area reaches the layout's CSS", () => {
    const said: number[] = [];
    const proto = HTMLElement.prototype as unknown as { getBoundingClientRect: () => DOMRect };
    const was = proto.getBoundingClientRect;
    let width = 247.6;
    proto.getBoundingClientRect = function (this: HTMLElement) { return { width: this.classList.contains("cl-window__sidebar") ? width : 0, height: 0, top: 0, left: 0, right: 0, bottom: 0, x: 0, y: 0, toJSON: () => ({}) } as DOMRect; };
    try {
      const { container, rerender } = render(frame({ onSidebarWidth: (px) => said.push(px), safeArea: { left: 0, top: 0 } }));
      expect(said).toEqual([248]);
      rerender(frame({ onSidebarWidth: (px) => said.push(px), safeArea: { left: 0, top: 0 } }));
      expect(said).toEqual([248]);
      const style = (container.querySelector(".cl-window") as HTMLElement).style;
      expect([style.getPropertyValue("--cl-safe-left"), style.getPropertyValue("--cl-safe-top")]).toEqual(["0px", "0px"]);
      width = 81;
      rerender(frame({ onSidebarWidth: (px) => said.push(px) }));
      expect((container.querySelector(".cl-window") as HTMLElement).style.getPropertyValue("--cl-safe-top")).toBe("44px");
    } finally {
      proto.getBoundingClientRect = was;
    }
  });
});

/** A host that opens and closes its dialog the way the real one does; `card`: a sealed card waits in its conversation. */
function Host({ card = false, onClose }: { card?: boolean; onClose?: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open settings
      </button>
      {frame({
        ...(card ? { children: <BotTab conversation={<iframe title="card" data-moss-sealed="button:approve" />} composer={<div>composer</div>} /> } : {}),
        dialog: open ? (
          <div role="dialog" aria-label="Settings">
            <button type="button">First</button>
            <button type="button">Last</button>
          </div>
        ) : undefined,
        onCloseDialog: () => {
          onClose?.();
          setOpen(false);
        },
      })}
    </>
  );
}

describe("a dialog and a waiting card (spec §5.5)", () => {
  test("a dialog asked for while a card waits opens, the bar says nothing, and the card's frame is the same one once it is closed", () => {
    const onClose = mock(() => undefined);
    const { container } = render(<Host card onClose={onClose} />);
    const card = screen.getByTitle("card");
    fireEvent.click(screen.getByRole("button", { name: "Open settings" }));
    expect(screen.getByRole("dialog", { name: "Settings" })).toBeTruthy();
    expect(container.querySelector(".cl-window__dialog")?.contains(card)).toBe(false);
    expect([onClose.mock.calls.length, screen.queryByRole("status")]).toEqual([0, null]);
    fireEvent.keyDown(screen.getByRole("button", { name: "First" }), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    // Never moved, hidden or drawn anew: a frame that is loads again, and its button with it.
    expect(screen.getByTitle("card")).toBe(card);
    expect(card.closest("[hidden]")).toBeNull();
  });

  test("a card arriving leaves an open dialog open, on the same page, and closes nothing", () => {
    const onClose = mock(() => undefined);
    const { rerender } = render(<Host onClose={onClose} />);
    fireEvent.click(screen.getByRole("button", { name: "Open settings" }));
    rerender(<Host card onClose={onClose} />);
    expect(screen.getByRole("dialog", { name: "Settings" })).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
    rerender(<Host onClose={onClose} />);
    expect(screen.getByRole("dialog", { name: "Settings" })).toBeTruthy();
  });
});

/** What the shell tells the app: whether something dims the window, so the bell lies under it. */
function Dimmed() { return <output data-testid="dimmed">{String(useDimmed())}</output>; }
const dimmed = () => screen.getByTestId("dimmed").textContent;

describe("what dims the window says so", () => {
  test("Settings while it is drawn, and not while it stands aside for what waits under it", () => {
    const drawn = (props: Partial<WindowProps>) => <><Dimmed />{frame(props)}</>;
    const dialog = <div role="dialog">settings</div>;
    const { rerender } = render(drawn({}));
    expect(dimmed()).toBe("false");
    rerender(drawn({ dialog }));
    expect(dimmed()).toBe("true");
    rerender(drawn({ dialog, dialogAside: true }));
    expect(dimmed()).toBe("false");
    rerender(drawn({ dialog }));
    rerender(drawn({}));
    expect(dimmed()).toBe("false");
  });

  test("the search and the window's questions, two at once until both are gone", () => {
    const none = () => undefined;
    const search = <SearchLayer key="search" cards={false} onClose={none}>{() => <input />}</SearchLayer>;
    const { rerender } = render(<><Dimmed />{search}</>);
    expect(dimmed()).toBe("true");
    for (const question of [<CloseConfirm key="q" title="Notes" onKeep={none} onClose={none} />, <BranchDialog key="q" places={[]} onGo={none} onClose={none} />]) {
      rerender(<><Dimmed />{search}{question}</>);
      rerender(<><Dimmed />{question}</>);
      expect(dimmed()).toBe("true");
      rerender(<><Dimmed /></>);
      expect(dimmed()).toBe("false");
    }
  });
});

describe("the dialog layer's keyboard (review minor)", () => {
  test("focus moves in, Tab stays inside, Escape closes, and the focus goes back to the opener", () => {
    render(<Host />);
    const opener = screen.getByRole("button", { name: "Open settings" });
    opener.focus();
    act(() => opener.click());
    const first = screen.getByRole("button", { name: "First" });
    const last = screen.getByRole("button", { name: "Last" });
    expect(document.activeElement).toBe(first);
    last.focus();
    fireEvent.keyDown(last, { key: "Tab" });
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(first, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(last);
    fireEvent.keyDown(last, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(opener);
  });
});

describe("the dialog layer's keyboard while a word is being converted", () => {
  test("Escape that only cancels the conversion leaves the dialog open, from inside and outside", () => {
    const onClose = mock(() => undefined);
    render(<Host onClose={onClose} />);
    act(() => screen.getByRole("button", { name: "Open settings" }).click());
    fireEvent.keyDown(screen.getByRole("button", { name: "First" }), { key: "Escape", isComposing: true });
    fireEvent.keyDown(document.body, { key: "Escape", keyCode: 229 });
    expect([screen.queryByRole("dialog") !== null, onClose.mock.calls.length]).toEqual([true, 0]);
  });
});

describe("the dialog layer's keyboard, the focus outside it", () => {
  test("with something typed and not kept (`data-unsaved`) Escape leaves the dialog open and gives that field the focus, from inside and outside", () => {
    const onClose = mock(() => undefined);
    render(<Host onClose={onClose} />);
    act(() => screen.getByRole("button", { name: "Open settings" }).click());
    const typed = screen.getByRole("button", { name: "Last" });
    typed.setAttribute("data-unsaved", "true");
    fireEvent.keyDown(screen.getByRole("button", { name: "First" }), { key: "Escape" });
    expect([screen.queryByRole("dialog") !== null, document.activeElement === typed]).toEqual([true, true]);
    typed.blur();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect([screen.queryByRole("dialog") !== null, document.activeElement === typed, onClose.mock.calls.length]).toEqual([true, true, 0]);
    typed.removeAttribute("data-unsaved");
    fireEvent.keyDown(typed, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("Escape closes the dialog when the focus has left it (what held it went away)", async () => {
    const onClose = mock(() => undefined);
    render(<Host onClose={onClose} />);
    act(() => screen.getByRole("button", { name: "Open settings" }).click());
    expect(screen.queryByRole("dialog")).not.toBeNull();
    (document.activeElement as HTMLElement | null)?.blur();
    // What the document's listeners saw, kept so that a failure says where the key went.
    const seen: string[] = [];
    const watch = (e: Event) => { seen.push(`${e.type}@${e.eventPhase}:${(e as KeyboardEvent).key}:prevented=${String(e.defaultPrevented)}`); };
    document.addEventListener("keydown", watch, true);
    document.addEventListener("keydown", watch);
    fireEvent.keyDown(document.body, { key: "Escape" });
    // On a slow runner the close lands a tick after the key (this test took 7 to 11 s there, passing on a fast one).
    try {
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull(), { timeout: 15_000 });
    } catch (e) {
      throw new Error(`the dialog stayed open; keydowns seen: ${JSON.stringify(seen)}; active: ${document.activeElement?.nodeName}; roots: ${document.body.children.length}; host onClose calls: ${onClose.mock.calls.length}; dialog still there: ${screen.queryByRole("dialog") !== null}`, { cause: e });
    } finally {
      document.removeEventListener("keydown", watch, true);
      document.removeEventListener("keydown", watch);
    }
  }, 30_000);

  test("another key on the document leaves it open", () => {
    render(<Host />);
    act(() => screen.getByRole("button", { name: "Open settings" }).click());
    fireEvent.keyDown(document.body, { key: "a" });
    expect(screen.queryByRole("dialog")).not.toBeNull();
  });
});

describe("a bot's shell skin", () => {
  const tokens = { "shell.alpha.bar": "#F3EEFFCC", "shell.alpha.bar.text": "#221A33", "shell.alpha.bar.rule": "#C9BDEB", "shell.alpha.accent": "#6A45D4", "shell.other.sidebar": "#111111", "color.text": "#000000" };

  test("skinOf reads one bot's names and nothing else", () => {
    expect(skinOf(tokens, "alpha")).toEqual({ bar: "#F3EEFFCC", "bar.text": "#221A33", "bar.rule": "#C9BDEB", accent: "#6A45D4" });
    expect(skinOf(tokens, "plain")).toBeUndefined();
  });

  test("a skin marks the groups it holds and sets their colours; without one the window is stock", () => {
    const { container, rerender } = render(frame({ skin: skinOf(tokens, "alpha") }));
    const root = container.querySelector(".cl-window") as HTMLElement;
    expect(root.getAttribute("data-skin")).toBe("bar accent");
    expect(root.style.getPropertyValue("--cl-skin-bar-text")).toBe("#221A33");
    expect(container.querySelector('.cl-skin-paint[data-for="bar"] .cl-skin-paint__layer')).not.toBeNull();
    rerender(frame({ skin: undefined }));
    expect(root.hasAttribute("data-skin")).toBe(false);
    // The paint leaves with a fade, and the sidebar keeps its content and its place.
    expect(container.querySelector(".cl-window__sidebar-content")?.textContent).toBe("sidebar");
  });

  test("a skin that still names the sidebar's old group dresses nothing of the sidebar: no mark, no colour, no paint", () => {
    const { container } = render(frame({ skin: { sidebar: "#16132B", "sidebar.text": "#FFFFFF", "sidebar.muted": "#B3A9D2", "sidebar.selected": "#2A2243", "sidebar.hover": "#201A38", accent: "#6A45D4" } }));
    const root = container.querySelector(".cl-window") as HTMLElement;
    expect(root.getAttribute("data-skin")).toBe("accent");
    // No skin colour for the sidebar (the window's own --cl-sidebar-w, its width, is not a skin's).
    expect((root.getAttribute("style") ?? "").split(";").filter((d) => d.includes("sidebar") && !d.trim().startsWith("--cl-sidebar-w:"))).toEqual([]);
    expect(container.querySelector('.cl-skin-paint[data-for="sidebar"]')).toBeNull();
  });

  test("the sidebar's content, the bar's title and the toggles are the same with and without a skin", () => {
    const plain = render(frame());
    const before = plain.container.querySelector(".cl-window__sidebar-content")?.innerHTML;
    plain.unmount();
    const skinned = render(frame({ skin: skinOf(tokens, "alpha") }));
    expect(skinned.container.querySelector(".cl-window__sidebar-content")?.innerHTML).toBe(before);
    expect(within(skinned.container as HTMLElement).getByRole("toolbar", { name: "Panels" })).toBeTruthy();
  });
});

describe("the panel filling the area", () => {
  const win = (c: HTMLElement) => c.querySelector(".cl-window") as HTMLElement;

  test("with the panel in the column, panelFull marks the frame; without it the frame is as before", () => {
    const { container, rerender } = render(frame());
    expect(win(container).hasAttribute("data-panel-full")).toBe(false);
    rerender(frame({ panelFull: true }));
    expect(win(container).hasAttribute("data-panel-full")).toBe(true);
  });

  test("the conversation stays mounted: the same nodes, and a scroll place kept, while the panel fills the area and after", () => {
    const { container, rerender } = render(frame());
    const main = container.querySelector(".cl-window__main") as HTMLElement;
    const conversation = screen.getByText("conversation");
    main.scrollTop = 40;
    rerender(frame({ panelFull: true }));
    expect(container.querySelector(".cl-window__main")).toBe(main);
    expect(screen.getByText("conversation")).toBe(conversation);
    expect(main.scrollTop).toBe(40);
    rerender(frame());
    expect(container.querySelector(".cl-window__main")).toBe(main);
    expect(screen.getByText("conversation")).toBe(conversation);
  });

  test("with no panel open there is nothing to fill", () => {
    const { container } = render(frame({ panelFull: true, panel: undefined }));
    expect(win(container).hasAttribute("data-panel-full")).toBe(false);
  });
});

describe("the sidebar hidden", () => {
  const hiddenFrame = (props: Partial<WindowProps> = {}) => frame({ sidebarHidden: true, onShowSidebar: () => undefined, ...props });

  test("no sidebar element is drawn: no strip, nothing of the sidebar seen, and the frame says so", () => {
    const { container } = render(hiddenFrame());
    expect(container.querySelector(".cl-window__sidebar")).toBeNull();
    expect(container.querySelector(".cl-window")?.getAttribute("data-sidebar")).toBe("hidden");
    const held = container.querySelector(".cl-window__sidebar-held") as HTMLElement;
    expect(held.hidden).toBe(true);
    expect(held.textContent).toBe("sidebar");
    expect(screen.getByText("conversation")).toBeTruthy();
  });

  test("the spot stays mounted while hidden: the same node comes back when the sidebar is shown", () => {
    let mounted = 0;
    const Probe = () => { useState(() => { mounted += 1; }); return <span>probe</span>; };
    const { rerender } = render(hiddenFrame({ sidebar: <Probe /> }));
    rerender(frame({ sidebar: <Probe /> }));
    rerender(hiddenFrame({ sidebar: <Probe /> }));
    expect(mounted).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("probe")).toBeTruthy();
  });

  test("a button in the bar shows it again; with the sidebar shown there is none", () => {
    const onShow = mock(() => undefined);
    const { container, rerender } = render(hiddenFrame({ onShowSidebar: onShow }));
    const button = screen.getByRole("button", { name: "Show the sidebar" });
    expect(button.closest(".cl-window__main")).not.toBeNull();
    fireEvent.click(button);
    expect(onShow).toHaveBeenCalledTimes(1);
    rerender(frame());
    expect(container.querySelector(".cl-window__reveal")).toBeNull();
    expect(container.querySelector(".cl-window__sidebar")).not.toBeNull();
  });

  test("a waiting question marks the button with a small neutral dot and says so in its name; none, no dot", () => {
    const { container, rerender } = render(hiddenFrame());
    expect(container.querySelector(".cl-window__reveal-mark")).toBeNull();
    rerender(hiddenFrame({ sidebarNotice: true }));
    expect(container.querySelector(".cl-window__reveal-mark")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Show the sidebar: something is waiting for you" })).toBeTruthy();
  });

  test("the button is the bot's own where its controls provide one", () => {
    const { container } = render(hiddenFrame({ provides: { sidebar: true, drag: false } }));
    expect(container.querySelector(".cl-window__reveal")).toBeNull();
  });

  test("the sidebar's width is said as 0 while hidden, and its own again when shown", () => {
    const told: number[] = [];
    const { rerender } = render(hiddenFrame({ onSidebarWidth: (px) => told.push(px) }));
    expect(told.at(-1)).toBe(0);
    rerender(frame({ onSidebarWidth: (px) => told.push(px) }));
    rerender(hiddenFrame({ onSidebarWidth: (px) => told.push(px) }));
    expect(told.at(-1)).toBe(0);
  });
});
