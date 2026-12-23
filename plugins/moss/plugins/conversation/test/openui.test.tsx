// A reply's interface: `openui-lang` blocks drawn live through OpenUI's Renderer with MOSS's library (client/openui/).
import { faceAccentPaint } from "@waifucave/moss-plugin-sdk/ui";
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
import { AccentContext } from "../client/openui/block-context";
import { COLOUR_NAMES, colourName, faceAccent, seriesColours, type ReplyAccent } from "../client/openui/palette";
import { catalog, COMPONENTS, FENCE_TAG, visualAnswersPrompt } from "../client/openui/catalog";
import { library } from "../client/openui/library";
import { DEVTOOLS_OFF } from "../client/openui/no-devtools";
import { REPLY_REPORT, REPLY_CHARTS, REPLY_CHOICES, BOT, DEVICE, FORMAT, NOW, VISUAL_PROGRAM_FORM, VISUAL_PROGRAM_TIP, VISUAL_PROGRAM_TRIP, VISUAL_PROGRAM_WIDE, bot, openuiBlock } from "../gallery/fixtures";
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

  test("nothing in client/openui sets HTML, an inline style or a colour literal (a colour is a name on an element; styles.css answers it)", () => {
    const dir = join(import.meta.dir, "../client/openui");
    for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
      if (entry.isDirectory()) continue;
      const source = readFileSync(join(entry.parentPath, entry.name), "utf8");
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
    ["an environment that is off (computer_offline)", "Not delivered: Laptop is off", "Not delivered: Laptop is off. You can press it again."],
    ["an agent that runs on another environment (not_main)", "Not delivered: Docs site study notes runs on Laptop; send it there.", "Not delivered: Docs site study notes runs on Laptop; send it there. You can press it again."],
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
  // run where there is no `process` or `window` (and a `document` that is only the one element the Markdown decoder makes while loading): it must load, and keep OpenUI's inspector off.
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
      // The window has a `document`, and the Markdown the card's texts use (react-markdown's character-reference decoder) makes
      // one element with it as it loads; this stand-in gives it that and nothing else. There is still no `process` and no `window`.
      const document = { createElement: () => ({ innerHTML: "", textContent: "" }) };
      const context = createContext({ document, console: { log() {}, info() {}, warn() {}, error() {}, debug() {} }, crypto: globalThis.crypto, TextEncoder, TextDecoder, URL, setTimeout, clearTimeout, queueMicrotask });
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
    // A colour is a theme token, the card's own variable, `color-mix` of those with the text's colour, or none/0/inherit/currentColor.
    const allowed = /^(?:var\(--(?:moss|cl-conv-ui)-[a-z0-9-]+\)|none|0|inherit|currentColor|color-mix\(in srgb, (?:currentColor|var\(--cl-conv-ui-accent\)) \d+%, var\(--moss-color-text\)\))$/;
    // A shorthand border passes when its colour part is one of those: `1px solid <colour>`, or the theme's line (`var(--moss-line-width) solid <colour>`).
    const ok = (property: string, value: string) => allowed.test(value) || (/^border(-left|-top|-bottom)?$/.test(property) && allowed.test(value.replace(/^(?:\d+px|var\(--moss-line-width\)) solid /, "")));
    const offenders = rules.flatMap((r) =>
      r.declarations
        .filter((d) => colourProps.test(d.property))
        .filter((d) => !ok(d.property, d.value.trim()))
        .map((d) => `${r.prelude} { ${d.property}: ${d.value} }`),
    );
    expect(offenders).toEqual([]);
  });

  test("the primary action wears the card's accent, which is by default the text's colour on the surface's: black on light, near-white on dark", () => {
    const primary = rules.find((r) => r.prelude.trim() === `.cl-conv-ui__button[data-variant="primary"]`)!;
    const decl = Object.fromEntries(primary.declarations.map((d) => [d.property, d.value]));
    expect(decl.background).toBe("var(--cl-conv-ui-accent)");
    expect(decl.color).toBe("var(--cl-conv-ui-ink)");
    const base = rules.find((r) => r.prelude.trim() === ".cl-conv-ui" && r.declarations.some((d) => d.property === "--cl-conv-ui-accent"))!;
    const def = Object.fromEntries(base.declarations.map((d) => [d.property, d.value]));
    expect(def["--cl-conv-ui-accent"]).toBe("var(--moss-color-text)");
    expect(def["--cl-conv-ui-ink"]).toBe("var(--moss-color-surface)");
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

// ─── Colours inside cards ───────────────────────────────────────────────────

/** The relative luminance and contrast ratio of two #rrggbb colours (WCAG). */
function rgbOf(hex: string): [number, number, number] {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
}
function luminance([r, g, b]: [number, number, number]): number {
  const f = (v: number) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(rgbOf(a)), luminance(rgbOf(b))].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}
function hueOf(hex: string): number {
  const [r, g, b] = rgbOf(hex).map((v) => v / 255) as [number, number, number];
  const max = Math.max(r, g, b), d = max - Math.min(r, g, b);
  if (d === 0) return 0;
  const h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return h * 60;
}
/** The two surfaces a card sits on per theme: the base theme's `color.raised` and `color.surface`, and MOSS's window, where the
 *  card is the field's translucent tint over the bot's bubble (light: rgba(0,0,0,.055) over #F0F0F0; dark: rgba(255,255,255,.08)
 *  over #262626, both worked out here: #E3E3E3 and #373737). */
const theme = JSON.parse(readFileSync(join(import.meta.dir, "../../base-theme/theme.json"), "utf8")) as { tokens: Record<string, string>; dark: { tokens: Record<string, string> } };
const SURFACES = {
  light: [theme.tokens["color.raised"]!, theme.tokens["color.surface"]!, "#E3E3E3"],
  dark: [theme.dark.tokens["color.raised"]!, theme.dark.tokens["color.surface"]!, "#373737"],
};

/** The bots' ten face colours as the faces kit has them (packages/plugin-sdk/src/ui/faces/living-bots.js, PALETTE, line 29), pinned
 *  here because a bundled plugin's tests may import only public packages. The kit's own test holds its list; this one holds the card's. */
const PALETTE: readonly (readonly [string, string])[] = [
  ["gold", "#E5A72E"], ["coral", "#F0694C"], ["sky", "#4A9CEC"], ["mint", "#3DBE8B"], ["violet", "#9A7BF0"],
  ["lagoon", "#1FB2BE"], ["lime", "#A2C73B"], ["orchid", "#C86FD6"], ["ember", "#F4893A"], ["iris", "#5F70E2"],
];

const palette = (() => {
  const css = readFileSync(join(import.meta.dir, "../client/styles.css"), "utf8");
  const out = new Map<string, { light: string; dark: string; inkLight: string; inkDark: string }>();
  for (const r of parseCss(css)) {
    const m = /^\.cl-conv-ui\[data-accent="([a-z]+)"\]/.exec(r.prelude.trim());
    if (m === null) continue;
    const pair = (prop: string) => /^light-dark\((#[0-9A-Fa-f]{6}), (#[0-9A-Fa-f]{6})\)$/.exec(r.declarations.find((d) => d.property === prop)!.value)!;
    const accent = pair("--cl-conv-ui-accent"), ink = pair("--cl-conv-ui-ink");
    out.set(m[1]!, { light: accent[1]!.toUpperCase(), dark: accent[2]!.toUpperCase(), inkLight: ink[1]!.toUpperCase(), inkDark: ink[2]!.toUpperCase() });
  }
  return out;
})();

describe("the card palette", () => {
  test("its ten names are the bots' face colours, in the faces kit's order", () => {
    expect<string[]>([...COLOUR_NAMES]).toEqual(PALETTE.map(([name]) => name));
    // The neutral bot's (`ink`) has a place in the stylesheet, not among the names a card may ask for.
    expect([...palette.keys()]).toEqual([...COLOUR_NAMES, "ink"]);
    expect(colourName("ink")).toBeUndefined();
    expect(faceAccent({ colorName: "ink", color: "light-dark(#141414, #FAFAFA)" })).toBe("ink");
  });

  test("the neutral bot's accent is black in light and white in dark, and its words flip with it", () => {
    const t = palette.get("ink")!;
    expect(t).toEqual({ light: "#141414", dark: "#FAFAFA", inkLight: "#FFFFFF", inkDark: "#000000" });
    for (const s of SURFACES.light) expect(contrast(t.light, s)).toBeGreaterThanOrEqual(7);
    for (const s of SURFACES.dark) expect(contrast(t.dark, s)).toBeGreaterThanOrEqual(7);
    expect(seriesColours("ink", [undefined, undefined])).toEqual(["ink", "gold"]);
  });

  test("each name holds 3:1 on the card in both themes (and on the window's own surface in MOSS), keeps its hue, and its ink is the better of black and white", () => {
    const rows: string[] = ["name     light    ratio(raised/surface/MOSS)   dark     ratio(raised/surface/MOSS)   ink(light/dark)"];
    for (const [name, base] of PALETTE) {
      const t = palette.get(name)!;
      const lightRatios = SURFACES.light.map((s) => contrast(t.light, s));
      const darkRatios = SURFACES.dark.map((s) => contrast(t.dark, s));
      for (const r of [...lightRatios, ...darkRatios]) expect(r).toBeGreaterThanOrEqual(3);
      for (const hex of [t.light, t.dark]) {
        const gap = Math.abs(hueOf(hex) - hueOf(base));
        expect(Math.min(gap, 360 - gap)).toBeLessThanOrEqual(6);
      }
      for (const [fill, ink] of [[t.light, t.inkLight], [t.dark, t.inkDark]] as const) {
        const better = contrast(fill, "#000000") >= contrast(fill, "#FFFFFF") ? "#000000" : "#FFFFFF";
        expect(ink).toBe(better);
        expect(contrast(fill, ink)).toBeGreaterThanOrEqual(4.5);
      }
      rows.push(`${name.padEnd(8)} ${t.light}  ${lightRatios.map((r) => r.toFixed(2)).join("/")}  ${t.dark}  ${darkRatios.map((r) => r.toFixed(2)).join("/")}  ${t.inkLight}/${t.inkDark}`);
    }
    console.log(`card palette (surfaces light ${SURFACES.light.join(" ")}, dark ${SURFACES.dark.join(" ")}):\n${rows.join("\n")}`);
  });

  test("a colour name is only one of the ten; anything else is none", () => {
    expect(colourName("Coral")).toBe("coral");
    expect(colourName(" mint ")).toBe("mint");
    for (const bad of ["teal", "#ff0000", "", "custom", 3, null, undefined]) expect(colourName(bad)).toBeUndefined();
  });

  test("further series take the next names in the fixed order, skipping the accent and any name picked", () => {
    expect(seriesColours("coral", [undefined, undefined, undefined])).toEqual(["coral", "gold", "sky"]);
    expect(seriesColours("gold", [undefined, undefined, undefined])).toEqual(["gold", "coral", "sky"]);
    expect(seriesColours("coral", [undefined, "gold", undefined])).toEqual(["coral", "gold", "sky"]);
    expect(seriesColours("coral", ["mint", undefined, undefined])).toEqual(["mint", "gold", "sky"]);
    expect(seriesColours(undefined, [undefined, "mint", undefined])).toEqual([undefined, "mint", undefined]);
    const eleven = seriesColours("iris", Array.from({ length: 11 }, () => undefined));
    expect(eleven[0]).toBe("iris");
    expect(eleven.slice(1).includes("iris")).toBe(false);
  });
});

function drawIn(accent: ReplyAccent | undefined, program: string, o: Opts = {}) {
  return render(
    <AccentContext.Provider value={accent}>
      <div className="cl-conv-md">
        <MarkdownText text={openuiBlock(program)} renderFence={openUIFence} {...o} />
      </div>
    </AccentContext.Provider>,
  );
}

const THREE = `root = Card([LineChart(["a", "b"], [Series("One", [1, 2]), Series("Two", [2, 3]), Series("Three", [3, 1])]), BarChart(["a", "b"], [Series("One", [1, 2]), Series("Two", [2, 3]), Series("Three", [3, 1])])])`;

describe("a card's colours", () => {
  test("with no accent nothing is coloured: no name anywhere, series neutral, the primary button the text's own colour", () => {
    drawIn(undefined, `root = Card([Stat("Total", 4), Buttons([Button("Go", null, "primary")]), ${THREE.slice(THREE.indexOf("LineChart"), -2)}])`, { onAction: () => undefined });
    expect(document.querySelector("[data-accent]")).toBeNull();
  });

  test("a bot's accent is the card variable's name on the section; the first series wears it and the rest take the next names", () => {
    drawIn("coral", THREE, { onAction: () => undefined });
    expect(ui()!.getAttribute("data-accent")).toBe("coral");
    const lines = [...document.querySelectorAll('[data-kind="line"] .cl-conv-ui__chart-svg > g[data-accent]')].map((g) => g.getAttribute("data-accent"));
    expect(lines).toEqual(["coral", "gold", "sky"]);
    const bars = [...document.querySelectorAll('[data-kind="bar"] .cl-conv-ui__chart-svg > g[data-accent]')].map((g) => g.getAttribute("data-accent"));
    expect(bars).toEqual(["coral", "gold", "sky"]);
    expect([...document.querySelectorAll('[data-kind="bar"] .cl-conv-ui__chart-svg > g[data-accent]')].map((g) => g.getAttribute("data-step"))).toEqual(["0", "1", "2"]);
  });

  test("a series keeps a non-hue difference: its own dash class, its own marker shape, its own shade step", () => {
    drawIn("coral", THREE, { onAction: () => undefined });
    const line = document.querySelector('[data-kind="line"]')!;
    const groups = [...line.querySelectorAll('.cl-conv-ui__chart-svg > g[class^="cl-conv-ui__s"]')];
    expect(groups.map((g) => g.getAttribute("class"))).toEqual(["cl-conv-ui__s0", "cl-conv-ui__s1", "cl-conv-ui__s2"]);
    const markers = groups.map((g) => g.querySelector(".cl-conv-ui__dot")!.tagName.toLowerCase());
    expect(markers).toEqual(["circle", "rect", "polygon"]);
    // The legend repeats the line's dash and marker.
    expect(line.querySelectorAll(".cl-conv-ui__legend svg .cl-conv-ui__dot").length).toBe(3);
  });

  test("the agent may pick: color on Card, Stat, Button and Series (by name), Callout keeps its variant", () => {
    drawIn("mint", `root = Card([Stat("Total", 4, "ember"), Buttons([Button("Go", null, "primary", "violet"), Button("Stop", null, "secondary", "lagoon")]), LineChart(["a", "b"], [Series("One", [1, 2], "gold"), Series("Two", [2, 3])]), Callout("Care", "x", "warning")], "iris")`, { onAction: () => undefined });
    expect(document.querySelector(".cl-conv-ui__card")!.getAttribute("data-accent")).toBe("iris");
    expect(document.querySelector(".cl-conv-ui__stat")!.getAttribute("data-accent")).toBe("ember");
    expect(screen.getByRole("button", { name: "Go" }).getAttribute("data-accent")).toBe("violet");
    expect(screen.getByRole("button", { name: "Stop" }).getAttribute("data-accent")).toBe("lagoon");
    // Series one picked gold; series two is not the card's first, so it takes the next free name after the accent (iris) and the pick (gold).
    expect([...document.querySelectorAll(".cl-conv-ui__chart-svg > g[data-accent]")].map((g) => g.getAttribute("data-accent"))).toEqual(["gold", "coral"]);
    expect(screen.getByRole("note").getAttribute("data-variant")).toBe("warning");
    expect(screen.getByRole("note").hasAttribute("data-accent")).toBe(false);
  });

  test("a pick works with no bot accent (an agent's reply); a series without one stays neutral", () => {
    drawIn(undefined, `root = Card([LineChart(["a", "b"], [Series("One", [1, 2], "gold"), Series("Two", [2, 3])])])`, { onAction: () => undefined });
    expect([...document.querySelectorAll('.cl-conv-ui__chart-svg > g[class^="cl-conv-ui__s"]')].map((g) => g.getAttribute("data-accent"))).toEqual(["gold", null]);
  });

  test("an unknown name falls back to the default: the card still draws, with nothing said in the console", () => {
    const errors = errorsDuring(() => void drawIn("coral", `root = Card([Buttons([Button("x", null, "primary", "teal")]), Stat("S", 1, "#ff0000")], "chartreuse")`, { onAction: () => undefined }));
    expect(codeBlocks().length).toBe(0);
    expect(screen.getByRole("button", { name: "x" }).hasAttribute("data-accent")).toBe(false);
    expect(document.querySelector(".cl-conv-ui__card")!.hasAttribute("data-accent")).toBe(false);
    expect(ui()!.getAttribute("data-accent")).toBe("coral");
    expect(errors).toEqual([]);
  });

  test("the view draws a bot's accent from its prop, and none for an agent's reply", () => {
    for (const accent of ["mint", undefined] as const) {
      render(
        <TestLayer runtime={mockRuntime()}>
          <ConversationView bot={BOT} now={NOW} device={DEVICE} format={FORMAT} items={[bot(NOW - 60_000, openuiBlock(`root = Card([Stat("S", 1)])`))]} {...(accent !== undefined ? { accent } : {})} />
        </TestLayer>,
      );
      expect(ui()?.getAttribute("data-accent") ?? undefined).toBe(accent);
      cleanup();
    }
  });
});

describe("formatted text inside a card", () => {
  const first = `root = Card([TextContent("Fixed **three** crashes, *two* more, \`code\` and [a link](https://example.com/x).")])`;

  test("TextContent draws bold, italic, code and a link", () => {
    draw(first, { onAction: () => undefined });
    const p = document.querySelector(".cl-conv-ui__text")!;
    expect(p.querySelector("strong")?.textContent).toBe("three");
    expect(p.querySelector("em")?.textContent).toBe("two");
    expect(p.querySelector("code")?.textContent).toBe("code");
    expect(p.querySelector("a")?.textContent).toBe("a link");
    expect(p.textContent).toBe("Fixed three crashes, two more, code and a link (example.com).");
  });

  test("a link goes through the reply's link rule: http, https and mailto open through onOpenLink, anything else is plain text", () => {
    const onOpenLink = mock((_: string) => undefined);
    draw(`root = Card([TextContent("[ok](https://example.com/x) [mail](mailto:a@b.co) [bad](javascript:alert(1)) [file](file:///etc/hosts) [rel](/x)")])`, { onOpenLink });
    const links = [...document.querySelectorAll(".cl-conv-ui__text a")];
    expect(links.map((a) => a.textContent)).toEqual(["ok", "mail"]);
    fireEvent.click(links[0]!);
    expect(onOpenLink.mock.calls).toEqual([["https://example.com/x"]]);
    expect(document.querySelector(".cl-conv-ui__text [data-blocked]")).toBeTruthy();
  });

  test("Callout (title and description), List rows and Table text cells take it too; a header and a number stay as they are", () => {
    draw(`root = Card([Callout("A **note**", "with *care*", "info"), List([ListItem("**One**", "the \`first\`")]), Table(["**H**", "N"], [["**cell**", 3]])])`, { onAction: () => undefined });
    expect(document.querySelector(".cl-conv-ui__callout-title strong")?.textContent).toBe("note");
    expect(document.querySelector(".cl-conv-ui__callout-text em")?.textContent).toBe("care");
    expect(document.querySelector(".cl-conv-ui__row-title strong")?.textContent).toBe("One");
    expect(document.querySelector(".cl-conv-ui__row-subtitle code")?.textContent).toBe("first");
    expect(document.querySelector("td strong")?.textContent).toBe("cell");
    expect(document.querySelector("th strong")).toBeNull();
    expect(screen.getByRole("columnheader", { name: "**H**" })).toBeTruthy();
    expect(screen.getByRole("cell", { name: "3" }).getAttribute("data-number")).toBe("true");
  });

  test("block Markdown is shown as its text, not drawn: headings, lists, quotes, rules, fences, images", () => {
    const text = "# Title\\n- a\\n- b\\n> quoted\\n---\\n![pic](https://example.com/p.png)";
    draw(`root = Card([TextContent("${text}")])`, { onAction: () => undefined });
    const p = document.querySelector(".cl-conv-ui__text")!;
    expect(p.querySelector("h1, ul, ol, li, blockquote, hr, pre, img, table")).toBeNull();
    expect(p.textContent).toContain("# Title");
    expect(p.textContent).toContain("- a");
    expect(p.textContent).toContain("> quoted");
  });

  test("a row that is itself a button draws a link as its words and where it goes, never as a link inside the button", () => {
    draw(`root = Card([List([ListItem("See [the docs](https://example.com/d)", "now", @ToAssistant("see"))])])`, { onAction: () => undefined });
    const row = document.querySelector(".cl-conv-ui__row-button")!;
    expect(row.querySelector("a")).toBeNull();
    expect(row.textContent).toContain("the docs");
    expect(row.textContent).toContain("(example.com)");
  });

  test("plain text, and text with no Markdown in it, draws as it did", () => {
    draw(`root = Card([TextContent("Plain words, 3 < 4 & done")])`, { onAction: () => undefined });
    expect(screen.getByText("Plain words, 3 < 4 & done").tagName).toBe("P");
  });
});

describe("the whole visual reply", () => {
  test("the comparison draws all catalogue parts, including bound choices and slider", () => {
    const programs = [REPLY_REPORT, REPLY_CHOICES, REPLY_CHARTS];
    for (const component of COMPONENTS) expect(programs.some(p => p.includes(component.name + "("))).toBe(true);
    for (const program of programs) drawIn("#22765B", program, { onAction: () => undefined });
    expect(document.querySelectorAll(".cl-conv-ui__card").length).toBe(3);
    expect(document.querySelectorAll(".cl-conv-ui__chart").length).toBe(2);
    expect(document.querySelectorAll(".cl-conv-ui__choice input:checked").length).toBe(2);
    expect(screen.getByRole("slider").getAttribute("data-fill")).toBe("25");
    expect(screen.getByRole("button", { name: "Update plan" }).getAttribute("data-variant")).toBe("primary");
    expect(document.querySelector(".cl-conv-ui__chart-svg g[data-accent]")?.getAttribute("data-accent")).toBe("#22765B");
  });

  test("long axis labels fade at a whole character and keep the accessible name", () => {
    const name = "Weekend".repeat(24);
    draw(`root = Card([LineChart(["${name}", "Tue"], [Series("Days", [2, 4])])])`);
    const axis = document.querySelector(".cl-conv-ui__chart-svg")!;
    expect(axis.querySelectorAll("tspan[fill-opacity]").length).toBe(2);
    expect(axis.textContent).not.toContain("…");
    expect(axis.getAttribute("aria-label")).toContain(name);
  });

  test("only a sole submit gets automatic emphasis, and a named primary keeps it", () => {
    drawIn("coral", `root = Card([Form("plan", [FormControl("Name", Input("name"))], Buttons([Button("Plan", null, "primary"), Button("Another idea")]))])`, { onAction: () => undefined });
    expect(screen.getByRole("button", { name: "Plan" }).getAttribute("data-variant")).toBe("primary");
    expect(screen.getByRole("button", { name: "Another idea" }).getAttribute("data-variant")).toBe("secondary");
    cleanup();
    drawIn("coral", `root = Card([Form("solo", [FormControl("Name", Input("name"))], Buttons([Button("Save")]))])`, { onAction: () => undefined });
    expect(screen.getByRole("button", { name: "Save" }).getAttribute("data-variant")).toBe("primary");
  });

  test("a custom pin is face-only, with contrasting fill ink and readable text on each surface", () => {
    for (const color of ["#FFFFFF", "#000000", "#777777", "#22765B", "#ffeeaa", "#facade", "#801190"] as const) {
      expect(faceAccent({ colorName: "custom", color })).toBe(color);
      expect(colourName(color)).toBeUndefined();
      const paint = faceAccentPaint(color)!;
      expect(paint.fill).toBe(color);
      expect(contrast(paint.fill, paint.ink)).toBeGreaterThanOrEqual(4.5);
      for (const theme of ["light", "dark"] as const) {
        for (const surface of SURFACES[theme]) expect(contrast(paint[theme], surface)).toBeGreaterThanOrEqual(4.5);
        for (const surface of SURFACES[theme]) expect(contrast(paint[theme === "light" ? "rimLight" : "rimDark"], surface)).toBeGreaterThanOrEqual(3);
      }
    }
    expect(faceAccentPaint("invalid")).toBeUndefined();
    expect(faceAccent({ colorName: "custom", color: "var(--unknown)" })).toBeUndefined();
  });

  test("higher contrast switches each accent back to the neutral theme pair", () => {
    const css = readFileSync(join(import.meta.dir, "../client/styles.css"), "utf8");
    const high = parseCss(css).find(r => r.prelude.includes(".cl-conv-ui[") && r.context.some(c => c.includes("prefers-contrast: more")))!;
    expect(high.context.join(" ")).toContain("forced-colors: active");
    expect(high.declarations).toContainEqual({ property: "--cl-conv-ui-accent", value: "var(--moss-color-text)" });
    expect(high.declarations).toContainEqual({ property: "--cl-conv-ui-ink", value: "var(--moss-color-surface)" });
  });
});
