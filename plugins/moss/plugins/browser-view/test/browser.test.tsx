import { afterEach, describe, expect, mock, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { BrowserChrome } from "../client/BrowserChrome";
import { BrowserTabs } from "../client/BrowserTabs";
import type { Found } from "../client/Servers";
import { TABS } from "../gallery/fixtures";

afterEach(cleanup);

describe("the tab row", () => {
  test("tabs switch, close and open", () => {
    const onSelect = mock((_id: string) => undefined);
    const onClose = mock((_id: string) => undefined);
    const onNew = mock(() => undefined);
    render(<BrowserTabs tabs={TABS} active="b1" onSelect={onSelect} onClose={onClose} onNew={onNew} />);
    expect(screen.getByRole("tab", { name: "Docs preview" }).getAttribute("aria-selected")).toBe("true");
    fireEvent.click(screen.getByRole("tab", { name: "Plugin index" }));
    fireEvent.click(screen.getByRole("button", { name: "Close Docs preview" }));
    fireEvent.click(screen.getByRole("button", { name: "New tab" }));
    expect(onSelect).toHaveBeenCalledWith("b2");
    expect(onClose).toHaveBeenCalledWith("b1");
    expect(onNew).toHaveBeenCalledTimes(1);
  });

  test("with no tab active, none is selected; without onNew there is no + button", () => {
    render(<BrowserTabs tabs={TABS} active={undefined} onSelect={() => undefined} onClose={() => undefined} />);
    expect(screen.getAllByRole("tab").map((t) => t.getAttribute("aria-selected"))).toEqual(["false", "false"]);
    expect(screen.queryByRole("button", { name: "New tab" })).toBeNull();
  });

  test("a loading page turns the globe, and a held tab shows a hand with its meaning", () => {
    const { container } = render(
      <BrowserTabs
        tabs={[
          { id: "a", title: "One", url: "https://one.test/", loading: true },
          { id: "b", title: "Two", url: "https://two.test/", held: true },
        ]}
        active="a"
        onSelect={() => undefined}
        onClose={() => undefined}
      />,
    );
    expect(container.querySelectorAll("[data-spin]")).toHaveLength(1);
    expect(screen.getByRole("tab", { name: /^One$/ }).getAttribute("aria-busy")).toBe("true");
    const held = screen.getByRole("tab", { name: "Two" });
    expect(held.getAttribute("title")).toContain("You are using this tab. The bot can see it, but can't click or type until you give it back.");
    expect(held.parentElement?.hasAttribute("data-held")).toBe(true);
  });
});

describe("the chrome", () => {
  test("a tab with no page says where to type, and its words are true; a loading tab keeps today's words; a tab with a page has no hint", () => {
    const view = (tab: { id: string; title: string; url: string; loading?: boolean }) => render(<BrowserChrome tab={tab} live={false} onNavigate={async () => true} frameRef={{ current: null }} />);
    const empty = view({ id: "e", title: "", url: "" });
    expect((screen.getByRole("textbox", { name: "Address" }) as HTMLInputElement).placeholder).toBe("Type an address");
    expect(empty.container.querySelector(".cl-browser__placeholder-title")?.textContent).toBe("Open a page");
    expect(empty.container.querySelector(".cl-browser__placeholder-text")?.textContent).toBe("Type an address to open a site.");
    cleanup();
    const loading = view({ id: "l", title: "", url: "", loading: true });
    expect((screen.getByRole("textbox", { name: "Address" }) as HTMLInputElement).placeholder).toBe("");
    expect(loading.container.querySelector(".cl-browser__placeholder-title")?.textContent).toBe("The live page shows here");
    expect(loading.container.querySelector(".cl-browser__placeholder-text")?.textContent).toBe("The page opens here as soon as the browser has it.");
    cleanup();
    view({ id: "p", title: "Docs", url: "https://x.test/" });
    expect((screen.getByRole("textbox", { name: "Address" }) as HTMLInputElement).placeholder).toBe("");
  });

  test("an empty page says who can open one: the person, and their agent or bot", () => {
    for (const [who, title, text] of [["agent", "Browse with your agent", "ask the agent"], ["bot", "Browse with your bot", "ask the bot"]] as const) {
      const r = render(<BrowserChrome tab={undefined} canOpen who={who} frameRef={{ current: null }} />);
      expect(r.container.querySelector(".cl-browser__placeholder-title")?.textContent).toBe(title);
      expect(r.container.querySelector(".cl-browser__placeholder-text")?.textContent).toContain(text);
      expect(screen.queryByText("Detect dev server")).toBeNull();
      cleanup();
    }
  });

  test("the dev servers: looked for when asked, one here opens with a press, one that can't be opened says where it is, none is said", async () => {
    const opened: string[] = [];
    let answer: (f: Found) => void = () => undefined;
    let looks = 0;
    render(<BrowserChrome tab={undefined} canOpen who="agent" frameRef={{ current: null }} onNavigate={(url) => { opened.push(url); return true; }}
      onDetect={() => { looks += 1; return new Promise((done) => { answer = done; }); }} />);
    expect(screen.getByText("Preview your app instead?")).toBeDefined();
    expect(looks).toBe(0);
    fireEvent.click(screen.getByText("Detect dev server"));
    fireEvent.click(screen.getByText("Detect dev server"));
    expect(looks).toBe(1);
    expect(screen.getByText("Looking for servers…")).toBeDefined();
    await act(async () => answer({ servers: [] }));
    expect(screen.getByText("No dev server is running for this session.")).toBeDefined();
    fireEvent.click(screen.getByText("Look again"));
    await act(async () => answer({ servers: [
      { url: "http://localhost:5173/", title: "bun run dev" }, { url: "http://localhost:3000/", title: "vite", elsewhere: "Notebook" }, { url: "http://localhost:80/", title: "serve", inside: true }] }));
    const rows = [...document.querySelectorAll(".cl-browser__server")];
    expect(rows.map((r) => [r.tagName, r.textContent])).toEqual([
      ["BUTTON", "localhost:5173bun run dev"], ["BUTTON", "localhost:3000vite, runs on Notebook"], ["DIV", "localhost:80Only this session's own commands can reach it"]]);
    await act(async () => { fireEvent.click(rows[0]!); });
    expect(opened).toEqual(["http://localhost:5173/"]);
  });

  test("servers that couldn't be looked for: the reason, and it can be tried again", async () => {
    let fail = true;
    render(<BrowserChrome tab={undefined} canOpen who="agent" frameRef={{ current: null }}
      onDetect={async () => { if (fail) throw new Error("away"); return { servers: [], notice: "Notebook can't be reached now, so its servers can't be looked for." }; }} />);
    await act(async () => { fireEvent.click(screen.getByText("Detect dev server")); });
    expect(screen.getByText("The servers couldn't be looked for.")).toBeDefined();
    fail = false;
    await act(async () => { fireEvent.click(screen.getByText("Look again")); });
    expect(screen.getByText("Notebook can't be reached now, so its servers can't be looked for.")).toBeDefined();
  });

  test("the bar in its order: back, forward, reload, the address, the device, the page's menu; the menu is off without a page and opens under its button", () => {
    const at: { x: number; y: number }[] = [];
    const r = render(<BrowserChrome tab={TABS[0]} onNavigate={() => undefined} onMore={(p) => at.push(p)} />);
    expect([...r.container.querySelector(".cl-browser__bar")!.children].map((e) => e.getAttribute("aria-label"))).toEqual(["Back", "Forward", "Reload", "Address", "Device", "More"]);
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    expect(at).toHaveLength(1);
    cleanup();
    render(<BrowserChrome tab={undefined} canOpen />);
    expect((screen.getByRole("button", { name: "More" }) as HTMLButtonElement).disabled).toBe(true);
  });

  test("the address bar hands what was typed to the container on Enter", () => {
    const onNavigate = mock((_u: string) => undefined);
    render(<BrowserChrome tab={TABS[0]} onNavigate={onNavigate} />);
    const address = screen.getByRole("textbox", { name: "Address" }) as HTMLInputElement;
    expect(address.value).toBe("http://localhost:4321/docs/");
    fireEvent.change(address, { target: { value: "moss.dev/docs" } });
    fireEvent.keyDown(address, { key: "Enter" });
    expect(onNavigate).toHaveBeenCalledWith("moss.dev/docs");
  });

  test("Return that only ends a Japanese word's conversion goes nowhere; the next Return goes", () => {
    const onNavigate = mock((_u: string) => undefined);
    render(<BrowserChrome tab={TABS[0]} onNavigate={onNavigate} />);
    const address = screen.getByRole("textbox", { name: "Address" }) as HTMLInputElement;
    fireEvent.change(address, { target: { value: "てんき" } });
    fireEvent.keyDown(address, { key: "Enter", isComposing: true });
    fireEvent.keyDown(address, { key: "Enter", keyCode: 229 });
    expect(onNavigate).not.toHaveBeenCalled();
    fireEvent.keyDown(address, { key: "Escape", isComposing: true });
    expect(address.value).toBe("てんき");
    fireEvent.change(address, { target: { value: "天気" } });
    fireEvent.keyDown(address, { key: "Enter" });
    expect(onNavigate.mock.calls).toEqual([["天気"]]);
  });

  test("Escape gives the bar back to the page; a blank address goes nowhere", () => {
    const onNavigate = mock((_u: string) => undefined);
    render(<BrowserChrome tab={TABS[0]} onNavigate={onNavigate} />);
    const address = screen.getByRole("textbox", { name: "Address" }) as HTMLInputElement;
    fireEvent.change(address, { target: { value: "   " } });
    fireEvent.keyDown(address, { key: "Enter" });
    expect(onNavigate).not.toHaveBeenCalled();
    fireEvent.change(address, { target: { value: "half a thou" } });
    fireEvent.keyDown(address, { key: "Escape" });
    expect(address.value).toBe("http://localhost:4321/docs/");
  });

  test("typing is not taken away when the page changes under it, and the page's address returns after an open", async () => {
    const { rerender } = render(<BrowserChrome tab={TABS[0]} onNavigate={() => true} />);
    const address = screen.getByRole("textbox", { name: "Address" }) as HTMLInputElement;
    fireEvent.change(address, { target: { value: "exam" } });
    rerender(<BrowserChrome tab={{ ...TABS[0]!, url: "http://localhost:4321/docs/next" }} onNavigate={() => true} />);
    expect(address.value).toBe("exam");
    fireEvent.change(address, { target: { value: "example.com" } });
    await act(async () => {
      fireEvent.keyDown(address, { key: "Enter" });
    });
    expect(address.value).toBe("http://localhost:4321/docs/next");
  });

  test("an address that could not be opened stays in the bar, with the failure by it", async () => {
    render(<BrowserChrome tab={TABS[0]} onNavigate={() => false} error="Couldn't open that address." />);
    const address = screen.getByRole("textbox", { name: "Address" }) as HTMLInputElement;
    fireEvent.change(address, { target: { value: "file:///x" } });
    await act(async () => {
      fireEvent.keyDown(address, { key: "Enter" });
    });
    expect(address.value).toBe("file:///x");
    expect(screen.getByRole("alert").textContent).toBe("Couldn't open that address.");
    expect(address.getAttribute("aria-describedby")).toBe(screen.getByRole("alert").id);
  });

  test("without a live view, a placeholder frame says what goes there; with one, the frame is empty", () => {
    const { rerender } = render(<BrowserChrome tab={TABS[0]} />);
    expect(screen.getByRole("region", { name: "Page: Docs preview" }).textContent).toContain("The live page shows here");
    expect((screen.getByRole("button", { name: "Back" }) as HTMLButtonElement).disabled).toBe(true);
    rerender(<BrowserChrome tab={TABS[0]} live />);
    expect(screen.getByRole("region", { name: "Page: Docs preview" }).textContent).toBe("");
  });

  test("with no tab: the frame says so and the address bar is off", () => {
    render(<BrowserChrome tab={undefined} />);
    expect(screen.getByRole("region", { name: "No tab open" }).textContent).toContain("No tab open");
    expect((screen.getByRole("textbox", { name: "Address" }) as HTMLInputElement).disabled).toBe(true);
  });

  test("the annotate tools sit in a strip below the page, never inside its frame", () => {
    const { container } = render(<BrowserChrome tab={TABS[0]} annotate={{ tool: null, onTool: () => undefined }} />);
    const strip = screen.getByRole("toolbar", { name: "Mark up the page" });
    expect(container.querySelector(".cl-browser__frame")?.contains(strip)).toBe(false);
    expect(strip.previousElementSibling?.className).toBe("cl-browser__frame");
  });

  test("annotate tools: one at a time, pressed again to put down, and a way out", () => {
    const onTool = mock((_t: string | null) => undefined);
    const { rerender } = render(<BrowserChrome tab={TABS[0]} annotate={{ tool: null, onTool }} />);
    fireEvent.click(screen.getByRole("button", { name: "Draw a box" }));
    expect(onTool).toHaveBeenLastCalledWith("box");
    rerender(<BrowserChrome tab={TABS[0]} annotate={{ tool: "box", onTool }} />);
    expect(screen.getByRole("button", { name: "Draw a box" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Draw a box" }));
    expect(onTool).toHaveBeenLastCalledWith(null);
    fireEvent.click(screen.getByRole("button", { name: "Stop marking up" }));
    expect(onTool).toHaveBeenLastCalledWith(null);
  });
});
