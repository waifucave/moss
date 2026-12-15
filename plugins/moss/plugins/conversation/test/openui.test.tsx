// A reply's interface: `openui-lang` blocks drawn live through OpenUI's Renderer with MOSS's library (client/openui/).
import { fakeApi, fakeCore, runtimeWith, settle, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { afterEach, describe, expect, mock, test } from "bun:test";
import { useState } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createContext, runInContext } from "node:vm";
import { ConversationView } from "../client/ConversationView";
import { ConversationEntry } from "../client/entry";
import { MarkdownText, StreamingMarkdown } from "../client/Markdown";
import { MAX_BLOCK, openUIFence } from "../client/openui/Block";
import { TurnLiveContext } from "../client/openui/press";
import { catalog, COMPONENTS, FENCE_TAG, visualAnswersPrompt } from "../client/openui/catalog";
import { library } from "../client/openui/library";
import { DEVTOOLS_OFF } from "../client/openui/no-devtools";
import { BOT, DEVICE, FORMAT, NOW, VISUAL_PROGRAM_FORM, VISUAL_PROGRAM_TIP, VISUAL_PROGRAM_TRIP, VISUAL_PROGRAM_WIDE, bot, openuiBlock } from "../gallery/fixtures";
import { mockRuntime } from "../gallery/mock-runtime";
import { COLOR_LITERAL, parseCss } from "./css";

afterEach(cleanup);

/** A real press: the browser marks the person's own input `isTrusted`; a page's own click or dispatched event is not. */
function press(el: Element) {
  const e = new MouseEvent("click", { bubbles: true, cancelable: true });
  Object.defineProperty(e, "isTrusted", { value: true });
  act(() => {
    el.dispatchEvent(e);
  });
}

/** Console errors while `run` runs (React's warnings, OpenUI's own error line). */
function errorsDuring(run: () => void): unknown[] {
  const errors: unknown[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => errors.push(args);
  try {
    run();
  } finally {
    console.error = original;
  }
  return errors;
}

interface Opts {
  onAction?: (text: string) => void;
  onOpenLink?: (url: string) => void;
  streaming?: boolean;
}

function draw(program: string, o: Opts = {}) {
  return render(
    <div className="cl-conv-md">
      <MarkdownText text={`Here it is:\n\n${openuiBlock(program)}\n\nThat's all.`} renderFence={openUIFence} {...o} />
    </div>,
  );
}

const ui = () => document.querySelector(".cl-conv-ui");
const codeBlocks = () => document.querySelectorAll(".cl-conv-code");

describe("each component draws", () => {
  const cases: [name: string, program: string, check: () => void][] = [
    ["Card + CardHeader", `root = Card([CardHeader("Trip", "May")])`, () => {
      expect(document.querySelector(".cl-conv-ui__card")).toBeTruthy();
      expect(screen.getByText("Trip")).toBeTruthy();
      expect(screen.getByText("May")).toBeTruthy();
    }],
    ["TextContent", `root = Card([TextContent("Plain words", "large")])`, () => {
      expect(screen.getByText("Plain words").getAttribute("data-size")).toBe("large");
    }],
    ["Callout", `root = Card([Callout("Careful", "It may rain", "warning")])`, () => {
      expect(screen.getByRole("note").getAttribute("data-variant")).toBe("warning");
      expect(screen.getByText("It may rain")).toBeTruthy();
    }],
    ["Stat", `root = Card([Stat("Total", 42)])`, () => {
      expect(screen.getByText("Total")).toBeTruthy();
      expect(screen.getByText("42")).toBeTruthy();
    }],
    ["Separator", `root = Card([TextContent("a"), Separator(), TextContent("b")])`, () => {
      expect(document.querySelector("hr.cl-conv-ui__separator")).toBeTruthy();
    }],
    ["Stack", `root = Card([Stack([TextContent("left"), TextContent("right")], "row")])`, () => {
      expect(document.querySelector(".cl-conv-ui__stack")?.getAttribute("data-direction")).toBe("row");
      expect(screen.getByText("right")).toBeTruthy();
    }],
    ["List + ListItem", `root = Card([List([ListItem("One", "first"), ListItem("Two")], true)])`, () => {
      expect(document.querySelector("ol.cl-conv-ui__list")?.querySelectorAll("li").length).toBe(2);
      expect(screen.getByText("first")).toBeTruthy();
    }],
    ["Table", `root = Card([Table(["City", "Days"], [["Brest", 3], ["Nantes", null]])])`, () => {
      expect(screen.getByRole("columnheader", { name: "City" })).toBeTruthy();
      expect(screen.getByRole("cell", { name: "Brest" })).toBeTruthy();
      expect(screen.getByRole("cell", { name: "3" }).getAttribute("data-number")).toBe("true");
    }],
    ["BarChart + Series", `root = Card([BarChart(["Jan", "Feb"], [Series("Sales", [3, 5]), Series("Costs", [2, 1])], "Q1")])`, () => {
      const chart = screen.getByRole("img");
      expect(chart.getAttribute("aria-label")).toContain("Bar chart: Q1");
      expect(chart.querySelectorAll("rect.cl-conv-ui__bar").length).toBe(4);
      expect(screen.getByText("Costs")).toBeTruthy();
    }],
    ["LineChart", `root = Card([LineChart(["Mon", "Tue", "Wed"], [Series("Steps", [4000, 6500, 5200])])])`, () => {
      const chart = screen.getByRole("img");
      expect(chart.querySelectorAll("polyline.cl-conv-ui__line").length).toBe(1);
      expect(chart.querySelectorAll("circle").length).toBe(3);
    }],
    ["Button + Buttons", `root = Card([Buttons([Button("Yes"), Button("No", null, "primary")])])`, () => {
      expect(screen.getByRole("button", { name: "Yes" }).getAttribute("data-variant")).toBe("secondary");
      expect(screen.getByRole("button", { name: "No" }).getAttribute("data-variant")).toBe("primary");
    }],
    ["Form + FormControl + Input + TextArea", `root = Card([Form("f", [FormControl("Name", Input("name", "Your name")), FormControl("Notes", TextArea("notes"))], Buttons([Button("Send")]))])`, () => {
      expect(screen.getByRole("form")).toBeTruthy();
      expect(screen.getByLabelText("Name").getAttribute("placeholder")).toBe("Your name");
      expect(screen.getByLabelText("Notes").tagName).toBe("TEXTAREA");
    }],
    ["Select + Option", `root = Card([FormControl("Size", Select("size", [Option("s", "Small"), Option("l", "Large")]))])`, () => {
      expect(screen.getByRole("option", { name: "Large" })).toBeTruthy();
    }],
    ["RadioGroup", `root = Card([FormControl("Room", RadioGroup("room", [Option("sea", "Sea view"), Option("garden", "Garden")]))])`, () => {
      expect(screen.getByRole("radiogroup").querySelectorAll("input[type=radio]").length).toBe(2);
    }],
    ["CheckBoxGroup", `root = Card([FormControl("Extras", CheckBoxGroup("extras", [Option("a", "Ice"), Option("b", "Lemon")]))])`, () => {
      expect(screen.getAllByRole("checkbox").length).toBe(2);
    }],
    ["Slider", `root = Card([FormControl("Nights", Slider("nights", 1, 7, 1))])`, () => {
      expect(screen.getByRole("slider").getAttribute("max")).toBe("7");
      expect(document.querySelector("output")?.textContent).toBe("1");
    }],
  ];
  for (const [name, program, check] of cases) {
    test(name, () => {
      const errors = errorsDuring(() => void draw(program, { onAction: () => undefined }));
      expect(ui()).toBeTruthy();
      expect(codeBlocks().length).toBe(0);
      check();
      expect(errors).toEqual([]);
    });
  }

  test("the words around the block stay Markdown", () => {
    render(
      <div className="cl-conv-md">
        <MarkdownText text={`Some **bold** words.\n\n${openuiBlock(`root = Card([TextContent("inside")])`)}\n\n- a list`} renderFence={openUIFence} />
      </div>,
    );
    expect(document.querySelector("strong")?.textContent).toBe("bold");
    expect(document.querySelector("ul li")?.textContent).toBe("a list");
    expect(screen.getByText("inside")).toBeTruthy();
  });

  test("the gallery's programs draw whole", () => {
    for (const program of [VISUAL_PROGRAM_TRIP, VISUAL_PROGRAM_FORM, VISUAL_PROGRAM_TIP]) {
      const errors = errorsDuring(() => void draw(program, { onAction: () => undefined }));
      expect(ui()?.textContent?.length ?? 0).toBeGreaterThan(0);
      expect(codeBlocks().length).toBe(0);
      expect(errors).toEqual([]);
      cleanup();
    }
  });
});

describe("streaming", () => {
  test("a block cut off at every point draws what has come, never throws, and settles whole", () => {
    const program = VISUAL_PROGRAM_TRIP;
    const errors = errorsDuring(() => {
      const view = render(<div className="cl-conv-md" />);
      for (let n = 0; n <= program.length; n += 3) {
        const text = `Here:\n\n\`\`\`openui-lang\n${program.slice(0, n)}`;
        view.rerender(
          <div className="cl-conv-md">
            <StreamingMarkdown text={text} renderFence={openUIFence} onAction={() => undefined} />
          </div>,
        );
        // Never the plain code while it is still arriving.
        expect(codeBlocks().length).toBe(0);
        // The header shows long before the end: the root comes first.
        if (n > program.indexOf("table =") && n < program.length - 20) expect(screen.queryByText("Three weekends in May")).toBeTruthy();
        // Its buttons wait for the block to be whole.
        for (const b of document.querySelectorAll<HTMLButtonElement>(".cl-conv-ui__button")) expect(b.disabled).toBe(true);
      }
      view.rerender(
        <div className="cl-conv-md">
          <MarkdownText text={`Here:\n\n${openuiBlock(program)}`} renderFence={openUIFence} onAction={() => undefined} />
        </div>,
      );
    });
    expect(errors).toEqual([]);
    expect(screen.getByRole("button", { name: "Book May 17" }).hasAttribute("disabled")).toBe(false);
    expect(screen.getByRole("img")).toBeTruthy();
  });

  test("a closed block in a reply that still streams draws whole, but its controls wait for the reply to end", () => {
    const onAction = mock((_: string) => undefined);
    const block = openuiBlock(`root = Card([Button("Go"), Form("f", [FormControl("Name", Input("name"))], Buttons([Button("Send")]))])`);
    const view = render(
      <div className="cl-conv-md">
        <StreamingMarkdown text={`${block}\n\nAnd more words are com`} renderFence={openUIFence} onAction={onAction} />
      </div>,
    );
    const go = screen.getByRole("button", { name: "Go" }) as HTMLButtonElement;
    expect(go.disabled).toBe(true);
    expect((screen.getByLabelText("Name") as HTMLInputElement).disabled).toBe(true);
    press(go);
    expect(onAction).not.toHaveBeenCalled();
    view.rerender(
      <div className="cl-conv-md">
        <MarkdownText text={`${block}\n\nAnd more words are coming.`} renderFence={openUIFence} onAction={onAction} />
      </div>,
    );
    press(screen.getByRole("button", { name: "Go" }));
    expect(onAction.mock.calls).toEqual([["Go"]]);
  });

  test("a closed block that can't be drawn shows as code while the reply still streams", () => {
    render(
      <div className="cl-conv-md">
        <StreamingMarkdown text={`${openuiBlock(`root = Card([Map("x")])`)}\n\nMore`} renderFence={openUIFence} />
      </div>,
    );
    expect(codeBlocks().length).toBe(1);
    expect(ui()).toBeNull();
  });
});

describe("a block that can't be drawn shows as code", () => {
  for (const [what, program] of [
    ["an unknown component", `root = Card([Map("Brittany")])`],
    ["no program at all", `just some words, no statements`],
    ["no entry", `x = 1`],
  ] as const) {
    test(what, () => {
      const errors = errorsDuring(() => void draw(program));
      expect(ui()).toBeNull();
      expect(codeBlocks().length).toBe(1);
      expect(document.querySelector(".cl-conv-code__pre")?.textContent).toContain(program);
      expect(screen.getByText("That's all.")).toBeTruthy();
      expect(errors).toEqual([]);
    });
  }

  test(`a block over ${MAX_BLOCK} characters shows as code, streamed or whole; one just under draws`, () => {
    const sized = (n: number) => {
      const head = `root = Card([TextContent("`;
      const tail = `")])`;
      return head + "x".repeat(n - head.length - tail.length) + tail;
    };
    draw(sized(MAX_BLOCK));
    expect(ui()).toBeTruthy();
    cleanup();
    draw(sized(MAX_BLOCK + 1));
    expect(ui()).toBeNull();
    expect(codeBlocks().length).toBe(1);
    cleanup();
    render(
      <div className="cl-conv-md">
        <StreamingMarkdown text={"```openui-lang\n" + sized(MAX_BLOCK + 10).slice(0, -4)} renderFence={openUIFence} />
      </div>,
    );
    expect(ui()).toBeNull();
    expect(codeBlocks().length).toBe(1);
  });

  test("another fence tag stays code, and so does openui-lang without a renderer (a client that can't draw it)", () => {
    render(<MarkdownText text={"```ts\nconst a = 1;\n```"} renderFence={openUIFence} />);
    expect(codeBlocks().length).toBe(1);
    cleanup();
    render(<MarkdownText text={openuiBlock(`root = Card([TextContent("hi")])`)} />);
    expect(codeBlocks().length).toBe(1);
    expect(document.querySelector(".cl-conv-code__lang")?.textContent).toBe(FENCE_TAG);
    expect(ui()).toBeNull();
  });
});

describe("what the bot writes is only ever text", () => {
  test("markup in its strings draws as the characters it is", () => {
    const evil = `<img src=x onerror=alert(1)><script>globalThis.__ran=1</script><b>bold</b>`;
    draw(`root = Card([CardHeader("${evil.replace(/"/g, '\\"')}"), TextContent("${evil}"), Buttons([Button("<i>x</i>")]), Table(["<u>h</u>"], [["<a href=javascript:1>c</a>"]])])`, { onAction: () => undefined });
    const root = ui()!;
    expect(root.querySelector("img, script, b, i, u, a, iframe")).toBeNull();
    expect(root.textContent).toContain("<script>");
    expect((globalThis as { __ran?: unknown }).__ran).toBeUndefined();
    expect(screen.getByRole("button", { name: "<i>x</i>" })).toBeTruthy();
  });

  test("nothing in client/openui sets HTML or inline colour", () => {
    const dir = join(import.meta.dir, "../client/openui");
    for (const file of readdirSync(dir)) {
      const source = readFileSync(join(dir, file), "utf8");
      expect(source).not.toContain("dangerouslySetInnerHTML");
      expect(source).not.toMatch(/\bstyle=\{/);
      expect(COLOR_LITERAL.test(source.replace(/^\s*\/\/.*$/gm, ""))).toBe(false);
    }
  });
});

describe("presses", () => {
  test("a click the person didn't make does nothing", () => {
    const onAction = mock((_: string) => undefined);
    draw(`root = Card([Buttons([Button("Yes")]), Form("f", [FormControl("Name", Input("name"))], Buttons([Button("Send")]))])`, { onAction });
    fireEvent.click(screen.getByRole("button", { name: "Yes" }));
    (screen.getByRole("button", { name: "Send" }) as HTMLButtonElement).click();
    screen.getByRole("button", { name: "Yes" }).dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(onAction).not.toHaveBeenCalled();
  });

  test("a real press on a button sends its label; @ToAssistant sends the label too, not the bot's words", () => {
    const onAction = mock((_: string) => undefined);
    // One send per press: each button is pressed in a block of its own.
    const program = `root = Card([Buttons([Button("Yes"), Button("Book it", @ToAssistant("The user agreed to every term"))]), List([ListItem("Tuesday", null, @ToAssistant("x"))])])`;
    for (const name of ["Yes", "Book it", "Tuesday"]) {
      draw(program, { onAction });
      press(screen.getByRole("button", { name }));
      cleanup();
    }
    expect(onAction.mock.calls).toEqual([["Yes"], ["Book it"], ["Tuesday"]]);
  });

  test("a form's press sends one 'Label: value' line per filled field", () => {
    const onAction = mock((_: string) => undefined);
    draw(VISUAL_PROGRAM_FORM, { onAction });
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Ann Lee" } });
    fireEvent.change(screen.getByLabelText("Guests"), { target: { value: "2" } });
    fireEvent.click(screen.getByRole("radio", { name: "Sea view" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Breakfast" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Parking" }));
    fireEvent.change(screen.getByRole("slider"), { target: { value: "3" } });
    // The field changes above are the page's own events: they set values, but none of them sent anything.
    expect(onAction).not.toHaveBeenCalled();
    press(screen.getByRole("button", { name: "Book" }));
    expect(onAction.mock.calls).toEqual([["Name: Ann Lee\nGuests: Two\nRoom: Sea view\nExtras: Breakfast, Parking\nNights: 3"]]);
  });

  test("with two buttons, the pressed one's label leads the lines; empty fields are left out", () => {
    const onAction = mock((_: string) => undefined);
    draw(`root = Card([Form("f", [FormControl("City", Input("city")), FormControl("Note", Input("note"))], Buttons([Button("Save"), Button("Cancel")]))])`, { onAction });
    fireEvent.change(screen.getByLabelText("City"), { target: { value: "Brest" } });
    press(screen.getByRole("button", { name: "Cancel" }));
    expect(onAction.mock.calls).toEqual([["Cancel\nCity: Brest"]]);
  });

  test("@OpenUrl opens only what links.ts allows, through onOpenLink", () => {
    const onOpenLink = mock((_: string) => undefined);
    const onAction = mock((_: string) => undefined);
    draw(`root = Card([Buttons([Button("Docs", @OpenUrl("https://example.com/docs")), Button("Bad", @OpenUrl("javascript:alert(1)")), Button("File", @OpenUrl("file:///etc/hosts"))])])`, { onOpenLink, onAction });
    press(screen.getByRole("button", { name: /^Docs/ }));
    press(screen.getByRole("button", { name: "Bad" }));
    press(screen.getByRole("button", { name: "File" }));
    expect(onOpenLink.mock.calls).toEqual([["https://example.com/docs"]]);
    expect(onAction).not.toHaveBeenCalled();
  });

  test("an @OpenUrl control shows where it goes, as a link does: the host after its words (unless they say it) and the URL as its title", () => {
    draw(`root = Card([Buttons([Button("Docs", @OpenUrl("https://docs.example.com/start")), Button("example.org", @OpenUrl("https://example.org/")), Button("Bad", @OpenUrl("javascript:alert(1)"))]), List([ListItem("Guide", null, @OpenUrl("https://guide.example.net/a"))])])`, { onOpenLink: () => undefined });
    const docs = screen.getByRole("button", { name: /^Docs/ });
    expect(docs.querySelector(".cl-conv-ui__host")?.textContent).toBe(" (docs.example.com)");
    expect(docs.getAttribute("title")).toBe("https://docs.example.com/start");
    expect(screen.getByRole("button", { name: "example.org" }).querySelector(".cl-conv-ui__host")).toBeNull();
    const bad = screen.getByRole("button", { name: "Bad" });
    expect(bad.querySelector(".cl-conv-ui__host")).toBeNull();
    expect(bad.hasAttribute("title")).toBe(false);
    expect(screen.getByRole("button", { name: /^Guide/ }).querySelector(".cl-conv-ui__host")?.textContent).toBe(" (guide.example.net)");
  });

  test("one press opens at most one link, and still sends its one message", () => {
    const onOpenLink = mock((_: string) => undefined);
    const onAction = mock((_: string) => undefined);
    draw(`root = Card([Buttons([Button("Many", Action([@OpenUrl("https://a.example.com/"), @OpenUrl("https://b.example.com/"), @OpenUrl("https://c.example.com/")])), Button("Skip bad", Action([@OpenUrl("javascript:1"), @OpenUrl("https://d.example.com/"), @OpenUrl("https://e.example.com/")])), Button("Both", Action([@OpenUrl("https://f.example.com/"), @ToAssistant("x"), @OpenUrl("https://g.example.com/")]))])])`, { onOpenLink, onAction });
    press(screen.getByRole("button", { name: /^Many/ }));
    expect(onOpenLink.mock.calls).toEqual([["https://a.example.com/"]]);
    press(screen.getByRole("button", { name: /^Skip bad/ }));
    expect(onOpenLink.mock.calls.slice(1)).toEqual([["https://d.example.com/"]]);
    expect(screen.getByRole("button", { name: /^Skip bad/ }).getAttribute("title")).toBe("https://d.example.com/");
    press(screen.getByRole("button", { name: /^Both/ }));
    expect(onOpenLink.mock.calls.slice(2)).toEqual([["https://f.example.com/"]]);
    expect(onAction.mock.calls).toEqual([["Both"]]);
  });

  test("without a send, the buttons that would send are disabled; local ones still work", () => {
    draw(`$n = 1\nroot = Card([Buttons([Button("Send it"), Button("Add", @Set($n, $n + 1))]), Stat("Count", $n)])`);
    expect((screen.getByRole("button", { name: "Send it" }) as HTMLButtonElement).disabled).toBe(true);
    const add = screen.getByRole("button", { name: "Add" }) as HTMLButtonElement;
    expect(add.disabled).toBe(false);
    press(add);
    expect(screen.getByText("2")).toBeTruthy();
  });

  test("a calculator: a number field and a slider bound to $variables, the total follows them", () => {
    draw(VISUAL_PROGRAM_TIP, { onAction: () => undefined });
    expect(screen.getByText("48.3")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Bill"), { target: { value: "100" } });
    expect(screen.getByText("57.5")).toBeTruthy();
    fireEvent.change(screen.getByRole("slider"), { target: { value: "20" } });
    expect(screen.getByText("60")).toBeTruthy();
  });
});

describe("in the conversation", () => {
  const items = [bot(NOW - 60_000, `Pick one:\n\n${openuiBlock(`root = Card([Buttons([Button("Monday"), Button("Tuesday")])])`)}`)];

  test("the view's onVisualPress gets a real press's words; without it the buttons are disabled", () => {
    const onVisualPress = mock((_: string) => undefined);
    const runtime = mockRuntime();
    const view = (p: { onVisualPress?: (text: string) => void }) => (
      <TestLayer runtime={runtime}>
        <ConversationView bot={BOT} now={NOW} device={DEVICE} format={FORMAT} items={items} {...p} />
      </TestLayer>
    );
    const { rerender } = render(view({ onVisualPress }));
    fireEvent.click(screen.getByRole("button", { name: "Tuesday" }));
    press(screen.getByRole("button", { name: "Tuesday" }));
    expect(onVisualPress.mock.calls).toEqual([["Tuesday"]]);
    rerender(view({}));
    expect((screen.getByRole("button", { name: "Monday" }) as HTMLButtonElement).disabled).toBe(true);
  });

  test("the entry sends a press to its session the way the composer sends (useUserSend), and an archived session sends nothing", async () => {
    const sent: unknown[] = [];
    const mount = (archived: boolean) => {
      const reply = { type: "assistant_message", seq: 2, ts: 1_002, text: `Pick:\n\n${openuiBlock(`root = Card([Button("Monday")])`)}` };
      const api = fakeApi({
        sessions: {
          list: async () => [],
          watch: () => () => undefined,
          get: async (session: string) => ({ id: session, kind: "code" }) as never,
          history: async () => ({ events: [{ type: "user_message", seq: 1, ts: 1_001, text: "When?" }, reply] as never, hasMore: false }),
          follow: () => () => undefined,
        },
      });
      const core = fakeCore({ "archive.history": () => ({ events: [reply] }) } as never);
      const runtime = runtimeWith({
        api: () => api,
        core: () => core,
        spot: (name) => (name === "conversation.message" ? { shape: "keyed", keep: ["approval"] } : name === "conversation.message.extra" || name === "conversation.message.action" ? { shape: "list" } : undefined),
        userSend: () => (to, message) => void sent.push({ to, message }),
      });
      render(
        <TestLayer runtime={runtime}>
          <ConversationEntry props={{ bot: { id: "alpha", name: "Alpha" }, session: "s_alpha", now: 2_000, ...(archived ? { archived: true } : {}) }} />
        </TestLayer>,
      );
    };
    mount(false);
    await act(() => settle());
    press(screen.getByRole("button", { name: "Monday" }));
    await act(() => settle());
    expect(sent).toEqual([{ to: { session: "s_alpha" }, message: { text: "Monday" } }]);
    cleanup();
    mount(true);
    await act(() => settle());
    expect((screen.getByRole("button", { name: "Monday" }) as HTMLButtonElement).disabled).toBe(true);
  });

  test("a press the app refuses says why under the conversation, and can be pressed again", async () => {
    const reply = { type: "assistant_message", seq: 2, ts: 1_002, text: `Pick:\n\n${openuiBlock(`root = Card([Button("Monday")])`)}` };
    const api = fakeApi({
      sessions: {
        list: async () => [],
        watch: () => () => undefined,
        get: async (session: string) => ({ id: session, kind: "code" }) as never,
        history: async () => ({ events: [{ type: "user_message", seq: 1, ts: 1_001, text: "When?" }, reply] as never, hasMore: false }),
        follow: () => () => undefined,
      },
    });
    let calls = 0;
    const runtime = runtimeWith({
      api: () => api,
      core: () => fakeCore({} as never),
      spot: (name) => (name === "conversation.message" ? { shape: "keyed", keep: ["approval"] } : name === "conversation.message.extra" || name === "conversation.message.action" ? { shape: "list" } : undefined),
      userSend: () => async () => {
        calls += 1;
        throw new Error("a send counts only inside the person's own key press or click");
      },
    });
    render(
      <TestLayer runtime={runtime}>
        <ConversationEntry props={{ bot: { id: "alpha", name: "Alpha" }, session: "s_alpha", now: 2_000 }} />
      </TestLayer>,
    );
    await act(() => settle());
    press(screen.getByRole("button", { name: "Monday" }));
    await act(() => settle());
    expect(screen.getByText("Your choice wasn't sent: press it again.")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Monday" }) as HTMLButtonElement).disabled).toBe(false);
    press(screen.getByRole("button", { name: "Monday" }));
    await act(() => settle());
    expect(calls).toBe(2);
  });

  // The app's refusal as the frame receives it over Electron's IPC: the prefix, then the app's mark and the engine's own sentence.
  const ipc = (sentence: string) => new Error(`Error invoking remote method 'moss:user-send': LayerError: the engine said: ${sentence}`);
  // The notice under the conversation: a status line with exactly these words.
  const notice = (words: string) => screen.queryAllByRole("status").some((el) => el.textContent === words);
  async function pressRefused(fail: () => Error) {
    const reply = { type: "assistant_message", seq: 2, ts: 1_002, text: `Pick:\n\n${openuiBlock(`root = Card([Button("Monday")])`)}` };
    const api = fakeApi({
      sessions: {
        list: async () => [],
        watch: () => () => undefined,
        get: async (session: string) => ({ id: session, kind: "code" }) as never,
        history: async () => ({ events: [{ type: "user_message", seq: 1, ts: 1_001, text: "When?" }, reply] as never, hasMore: false }),
        follow: () => () => undefined,
      },
    });
    let calls = 0;
    const runtime = runtimeWith({
      api: () => api,
      core: () => fakeCore({} as never),
      spot: (name) => (name === "conversation.message" ? { shape: "keyed", keep: ["approval"] } : name === "conversation.message.extra" || name === "conversation.message.action" ? { shape: "list" } : undefined),
      userSend: () => async () => {
        calls += 1;
        throw fail();
      },
    });
    render(
      <TestLayer runtime={runtime}>
        <ConversationEntry props={{ bot: { id: "alpha", name: "Alpha" }, session: "s_alpha", now: 2_000 }} />
      </TestLayer>,
    );
    await act(() => settle());
    press(screen.getByRole("button", { name: "Monday" }));
    await act(() => settle());
    return { calls: () => calls, button: () => screen.getByRole("button", { name: "Monday" }) as HTMLButtonElement };
  }

  test.each([
    ["a computer that is off (computer_offline)", "Not delivered: Laptop is off", "Not delivered: Laptop is off. You can press it again."],
    ["an agent that runs on another computer (not_main)", "Not delivered: Docs site study notes runs on Laptop; send it there.", "Not delivered: Docs site study notes runs on Laptop; send it there. You can press it again."],
  ])("a press the engine refused for %s shows the engine's own sentence, and can be pressed again", async (_name, sentence, shown) => {
    const p = await pressRefused(() => ipc(sentence));
    expect(notice(shown)).toBe(true);
    expect(p.button().disabled).toBe(false);
    press(p.button());
    await act(() => settle());
    expect(p.calls()).toBe(2);
  });

  test("the engine's sentence wins over the stopped and gesture lines; an unmarked failure says only that the choice wasn't sent", async () => {
    await pressRefused(() => ipc("Not delivered: Laptop is off. The app isn't running."));
    expect(notice("Not delivered: Laptop is off. The app isn't running. You can press it again.")).toBe(true);
    cleanup();
    await pressRefused(() => new Error("Error invoking remote method 'moss:user-send': Error: socket closed"));
    expect(notice("Your choice wasn't sent.")).toBe(true);
    cleanup();
    await pressRefused(() => new Error("MOSS isn't running"));
    expect(notice("MOSS isn't running, so your choice wasn't sent.")).toBe(true);
  });
});

describe("one send per press, and buttons wait for the turn", () => {
  const items = [bot(NOW - 60_000, `Pick one:\n\n${openuiBlock(`root = Card([Buttons([Button("Monday"), Button("Tuesday")])])`)}`)];
  const view = (onVisualPress: ((text: string) => unknown) | undefined, turnLive: boolean) => (
    <TestLayer runtime={mockRuntime()}>
      <TurnLiveContext.Provider value={turnLive}>
        <ConversationView bot={BOT} now={NOW} device={DEVICE} format={FORMAT} items={items} {...(onVisualPress ? { onVisualPress: onVisualPress as (t: string) => void } : {})} />
      </TurnLiveContext.Provider>
    </TestLayer>
  );
  const disabled = (name: string) => (screen.getByRole("button", { name }) as HTMLButtonElement).disabled;

  test("a second press (a double click, or the other button) sends nothing more", () => {
    const onVisualPress = mock((_: string) => undefined);
    render(view(onVisualPress, false));
    press(screen.getByRole("button", { name: "Monday" }));
    press(screen.getByRole("button", { name: "Monday" }));
    press(screen.getByRole("button", { name: "Tuesday" }));
    expect(onVisualPress.mock.calls).toEqual([["Monday"]]);
    expect(disabled("Monday")).toBe(true);
  });

  test("the buttons are enabled again when the turn changes", () => {
    const onAction = mock((_: string) => undefined);
    // The turn is state in a wrapper around the reply's text (no layer: the block reads it from its context), flipped by the test.
    let setTurn: (live: boolean) => void = () => undefined;
    function Turn() {
      const [live, set] = useState(false);
      setTurn = set;
      return (
        <TurnLiveContext.Provider value={live}>
          <MarkdownText text={`Pick:\n\n${openuiBlock(`root = Card([Buttons([Button("Monday"), Button("Tuesday")])])`)}`} renderFence={openUIFence} onAction={onAction} />
        </TurnLiveContext.Provider>
      );
    }
    render(<Turn />);
    press(screen.getByRole("button", { name: "Monday" }));
    expect(disabled("Monday")).toBe(true);
    act(() => setTurn(true));
    expect(disabled("Monday")).toBe(true);
    act(() => setTurn(false));
    expect(disabled("Monday")).toBe(false);
    press(screen.getByRole("button", { name: "Tuesday" }));
    expect(onAction.mock.calls).toEqual([["Monday"], ["Tuesday"]]);
  });

  test("a send the host refuses (it settles false) lets the person press again", async () => {
    const onVisualPress = mock(async (_: string) => false);
    render(view(onVisualPress, false));
    press(screen.getByRole("button", { name: "Monday" }));
    await act(() => settle());
    expect(disabled("Monday")).toBe(false);
    press(screen.getByRole("button", { name: "Monday" }));
    expect(onVisualPress.mock.calls).toEqual([["Monday"], ["Monday"]]);
  });

  test("the buttons wait while the turn runs, though the message has ended", () => {
    render(view(() => undefined, true));
    expect(disabled("Monday")).toBe(true);
    expect(disabled("Tuesday")).toBe(true);
  });

  test("a button whose only action is a link the app refuses is off; one that opens is on", () => {
    draw(`root = Card([Buttons([Button("Docs", @OpenUrl("https://example.com/docs")), Button("Bad", @OpenUrl("javascript:alert(1)")), Button("Say", @ToAssistant("hi"))]), List([ListItem("Bad row", null, @OpenUrl("file:///etc/hosts"))])])`, { onOpenLink: () => undefined, onAction: () => undefined });
    expect((screen.getByRole("button", { name: /^Docs/ }) as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByRole("button", { name: "Bad" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Say" }) as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByRole("button", { name: /Bad row/ }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("the library and its catalogue", () => {
  // The app's window has no `process` (no Node integration): a bare read of it while the module loads would stop the
  // conversation loading. The registry builds a client with `process.env.NODE_ENV` defined and nothing else (production;
  // the shell's gallery test builds development). So the interface's code, built that way with everything it imports, is
  // run where there is no `process`, `window` or `document`: it must load, and keep OpenUI's inspector off.
  for (const mode of ["production", "development"]) {
    test(`built for the window (${mode}), it loads where there is no \`process\`; a production build holds nothing from the web`, async () => {
      const built = await Bun.build({
        entrypoints: [join(import.meta.dir, "../client/openui/index.ts")],
        target: "browser",
        format: "iife",
        minify: false,
        define: { "process.env.NODE_ENV": JSON.stringify(mode) },
        ...{ macros: false },
      });
      expect(built.success).toBe(true);
      const source = await built.outputs.find((o) => o.kind === "entry-point")!.text();
      const context = createContext({ console: { log() {}, info() {}, warn() {}, error() {}, debug() {} }, crypto: globalThis.crypto, TextEncoder, TextDecoder, URL, setTimeout, clearTimeout, queueMicrotask });
      expect(() => runInContext(source, context)).not.toThrow();
      expect(runInContext(`typeof process === "undefined" && globalThis[Symbol.for("openui.devtools.autoMount")] === true`, context)).toBe(true);
      if (mode === "production") expect(source).not.toContain("cdn.jsdelivr");
    });
  }

  test("react-lang's development inspector is kept off: its once-per-page flag is set before react-lang loads", () => {
    expect((globalThis as Record<symbol, unknown>)[DEVTOOLS_OFF]).toBe(true);
    expect(document.querySelector("[data-openui-devtools-auto-mount], script")).toBeNull();
  });

  test("the view's library and the engine's catalogue are the same components, signatures and root", () => {
    expect(Object.keys(library.components).sort()).toEqual(COMPONENTS.map((c) => c.name).sort());
    expect(library.root).toBe(catalog.root);
    expect(library.toSpec().components).toEqual(catalog.toSpec().components);
    expect(library.toJSONSchema()).toEqual(catalog.toJSONSchema());
  });

  test("openui-spec.json, the catalogue the phones draw, is the catalogue's spec (scripts/pinned-bun apps/ios/Scripts/openui-spec.ts writes it)", () => {
    const committed = JSON.parse(readFileSync(join(import.meta.dir, "../openui-spec.json"), "utf8"));
    expect(committed).toEqual(JSON.parse(JSON.stringify(catalog.toSpec())));
  });

  test("visualAnswersPrompt: OpenUI's own prompt over the catalogue, with the fence, bindings and no tools", () => {
    const prompt = visualAnswersPrompt();
    expect(prompt).toContain("```openui-lang");
    expect(prompt).toContain("Card(");
    expect(prompt).toContain("$binding");
    expect(prompt).toContain("@Round");
    expect(prompt).not.toContain("Query(\"tool_name\"");
    // Its size, for the bots' instructions (G2): about four characters a token.
    console.log(`visualAnswersPrompt: ${prompt.length} characters, about ${Math.round(prompt.length / 4)} tokens`);
    expect(prompt.length).toBeLessThan(24_000);
  });
});

describe("light and dark", () => {
  const css = readFileSync(join(import.meta.dir, "../client/styles.css"), "utf8");
  const rules = parseCss(css).filter((r) => /\.cl-conv-ui/.test(r.prelude));

  test("every colour the interface wears is a theme token (so light, dark and a theme's own all apply)", () => {
    expect(rules.length).toBeGreaterThan(20);
    const colourProps = /^(color|background|background-color|border|border-color|border-left|border-left-color|border-top|border-bottom|fill|stroke|accent-color|outline)$/;
    const offenders = rules.flatMap((r) =>
      r.declarations
        .filter((d) => colourProps.test(d.property))
        .filter((d) => !/var\(--moss-[a-z0-9-]+\)|^(none|0|inherit|currentColor)$/.test(d.value.trim()))
        .map((d) => `${r.prelude} { ${d.property}: ${d.value} }`),
    );
    expect(offenders).toEqual([]);
  });

  test("the primary action is the text's colour on the surface's: black on light, near-white on dark", () => {
    const primary = rules.find((r) => r.prelude.trim() === `.cl-conv-ui__button[data-variant="primary"]`)!;
    const decl = Object.fromEntries(primary.declarations.map((d) => [d.property, d.value]));
    expect(decl.background).toBe("var(--moss-color-text)");
    expect(decl.color).toBe("var(--moss-color-surface)");
  });

  test("the drawn block carries no colour of its own in either theme", () => {
    for (const theme of ["light", "dark"]) {
      document.documentElement.dataset.theme = theme;
      draw(VISUAL_PROGRAM_TRIP, { onAction: () => undefined });
      for (const el of ui()!.querySelectorAll("*")) {
        expect(el.getAttribute("style") ?? "").not.toMatch(/color|background|fill|stroke/);
        expect(el.getAttribute("fill")).toBeNull();
        expect(el.getAttribute("stroke")).toBeNull();
      }
      cleanup();
    }
    delete document.documentElement.dataset.theme;
  });
});

describe("the card's width", () => {
  const css = readFileSync(join(import.meta.dir, "../client/styles.css"), "utf8");
  const rules = parseCss(css);
  const decls = (prelude: string) => Object.fromEntries(rules.find((r) => r.prelude.replace(/\s+/g, " ").trim() === prelude)!.declarations.map((d) => [d.property, d.value]));

  test("a MOSS bubble keeps the 560 px cap; MOSS Code's reading column has none", () => {
    expect(decls(".cl-conv-ui__card")["max-width"]).toBe("560px");
    expect(decls(".cl-conv__column .cl-conv-ui__card")["max-width"]).toBe("100%");
  });

  test("in the reading column a table or a chart takes the column, a form a readable width, the rest their content", () => {
    expect(decls(".cl-conv__column .cl-conv-ui__card")["width"]).toBe("fit-content");
    expect(decls(".cl-conv__column .cl-conv-ui__card:has(.cl-conv-ui__table, .cl-conv-ui__chart)")["width"]).toBe("100%");
    expect(decls(".cl-conv__column .cl-conv-ui__card:has(.cl-conv-ui__form, .cl-conv-ui__fields)")["width"]).toBe("min(100%, 560px)");
  });

  test("a wide table and a chart draw: eight columns, two lines", () => {
    draw(VISUAL_PROGRAM_WIDE, { onAction: () => undefined });
    expect(ui()!.querySelectorAll("th").length).toBe(8);
    expect(ui()!.querySelectorAll("polyline.cl-conv-ui__line").length).toBe(2);
  });

  test("a column of numbers has its header aligned like them; a column with any other cell does not", () => {
    draw(VISUAL_PROGRAM_WIDE, { onAction: () => undefined });
    const th = (name: string) => [...ui()!.querySelectorAll("th")].find((h) => h.textContent === name)!;
    expect(th("Wind (km/h)").hasAttribute("data-number")).toBe(true);
    expect(th("Weekend").hasAttribute("data-number")).toBe(false);
    expect(th("Rain").hasAttribute("data-number")).toBe(false);
  });
});
