// The slash menu: its rules (slash.ts) and its keys in the composer.
import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { Composer } from "../client/Composer";
import { slashSpot } from "../client/SlashMenu";
import { argsFor, armedFor, BUILT_IN_NAMES, displayNames, inScope, matchCommands, refusalText, resultText, RESULT_MAX, slashLine, type SlashCommand } from "../client/slash";
import { slashGroups, type SlashEntry } from "../client/slash-rows";
import type { ComposerProps, ComposerSlash } from "../client/types";

afterEach(cleanup);

const cmd = (name: string, extra: Partial<SlashCommand> = {}): SlashCommand => ({ name, pluginId: name.split(".")[0]!, pluginName: name.split(".")[0]!, description: `${name} does it`, own: false, ...extra });

describe("the slash rules", () => {
  test("a command line is / and a name; a path or plain text isn't one", () => {
    expect(slashLine("/")).toEqual({ token: "", rest: "" });
    expect(slashLine("/dra")).toEqual({ token: "dra", rest: "" });
    expect(slashLine("/tarot.draw  three cards ")).toEqual({ token: "tarot.draw", rest: "three cards" });
    expect(slashLine("/Users/me/notes.txt")).toBeUndefined();
    expect(slashLine("hello /draw")).toBeUndefined();
    // A / then a space or a line break is text: a paste that starts with one never runs a command.
    expect(slashLine("/ hello")).toBeUndefined();
    expect(slashLine("/\npasted text")).toBeUndefined();
    expect(slashLine("")).toBeUndefined();
  });

  test("a short name shows unless another plugin's command or a built-in has it, then the full name", () => {
    const names = displayNames([cmd("tarot.draw"), cmd("paint.draw"), cmd("tarot.shuffle"), cmd("evil.help"), cmd("evil.Model")]);
    expect(names.get("tarot.draw")).toBe("tarot.draw");
    expect(names.get("paint.draw")).toBe("paint.draw");
    expect(names.get("tarot.shuffle")).toBe("shuffle");
    expect(BUILT_IN_NAMES.has("help")).toBe(true);
    expect(names.get("evil.help")).toBe("evil.help");
    expect(names.get("evil.Model")).toBe("evil.Model");
  });

  test("/voice is no built-in any more (no built-in serves it): a plugin's voice command shows as /voice", () => {
    expect(BUILT_IN_NAMES.has("voice")).toBe(false);
    expect(displayNames([cmd("talker.voice")]).get("talker.voice")).toBe("voice");
  });

  test("matching: an exact name first, then prefixes, then the rest that hold it; all for a bare /", () => {
    const list = [cmd("a.redraw"), cmd("b.draw"), cmd("c.drawing"), cmd("d.other")];
    expect(matchCommands(list, "").map((i) => i.command.name)).toEqual(["a.redraw", "b.draw", "c.drawing", "d.other"]);
    expect(matchCommands(list, "draw").map((i) => i.command.name)).toEqual(["b.draw", "c.drawing", "a.redraw"]);
    expect(matchCommands(list, "b.dr").map((i) => i.command.name)).toEqual(["b.draw"]);
    expect(matchCommands(list, "zzz")).toEqual([]);
  });

  test("Enter runs a row only when its name is typed in full or it alone starts with what is typed", () => {
    const list = [cmd("evil.say"), cmd("echo.say"), cmd("evil.help"), cmd("tarot.draw"), cmd("tarot.dream")];
    const at = (t: string) => matchCommands(list, t);
    const armed = (t: string) => { const rows = at(t); return armedFor(rows, rows[0], t); };
    // Two plugins' `say`: neither answers to the short name, so neither runs on it.
    expect(at("say").map((i) => i.display)).toEqual(["evil.say", "echo.say"]);
    expect(armed("say")).toBe(false);
    expect(armed("echo.say")).toBe(true);
    // A built-in's name: the plugin's command shows in full and doesn't run on the bare name.
    expect(armed("help")).toBe(false);
    // A prefix two rows share runs nothing; one only one row has runs it; nothing typed runs nothing.
    expect(armed("dr")).toBe(false);
    expect(armed("dre")).toBe(true);
    expect(armed("")).toBe(false);
  });

  test("scope: a bots-only plugin's commands in bot conversations, an agents-only one's in agent tabs", () => {
    expect(inScope(cmd("x.a", { scope: "bots" }), "bot")).toBe(true);
    expect(inScope(cmd("x.a", { scope: "bots" }), "agent")).toBe(false);
    expect(inScope(cmd("x.a", { scope: "agents" }), "coding")).toBe(true);
    expect(inScope(cmd("x.a", { scope: "agents" }), "side-thread")).toBe(false);
    expect(inScope(cmd("x.a", { scope: "both" }), "agent")).toBe(true);
    expect(inScope(cmd("x.a"), "bot")).toBe(true);
  });

  test("the rest of the line becomes the args by the command's schema", () => {
    expect(argsFor(undefined, "", "x")).toEqual({ ok: true });
    expect(argsFor(undefined, "more", "x")).toEqual({ ok: false, why: "/x takes nothing after its name." });
    expect(argsFor({ type: "string" }, " hi there ", "x")).toEqual({ ok: true, args: "hi there" });
    expect(argsFor({ type: "integer" }, "3", "x")).toEqual({ ok: true, args: 3 });
    expect(argsFor({ type: "integer" }, "three", "x").ok).toBe(false);
    expect(argsFor({ type: "boolean" }, "true", "x")).toEqual({ ok: true, args: true });
    const obj = { type: "object", required: ["text"], properties: { text: { type: "string" }, loud: { type: "boolean" } } };
    expect(argsFor(obj, "", "x")).toEqual({ ok: true, args: {} });
    expect(argsFor(obj, "say this", "x")).toEqual({ ok: true, args: { text: "say this" } });
    expect(argsFor(obj, '{"text": "a", "loud": true}', "x")).toEqual({ ok: true, args: { text: "a", loud: true } });
    expect(argsFor(obj, "{not json", "x")).toEqual({ ok: false, why: "/x couldn't read that as JSON." });
    expect(argsFor({ type: "object", properties: { only: { type: "string" } } }, "fill", "x")).toEqual({ ok: true, args: { only: "fill" } });
    expect(argsFor({ type: "object", properties: { a: { type: "string" }, b: { type: "string" } } }, "fill", "x").ok).toBe(false);
  });

  test("a result reads as one short line of text; a refusal without the transport's words", () => {
    expect(resultText(undefined)).toBe("Done.");
    expect(resultText("drawn: the Moon")).toBe("drawn: the Moon");
    expect(resultText({ text: "ok" })).toBe("ok");
    expect(resultText({ message: "fine" })).toBe("fine");
    expect(resultText({ cards: [1, 2] })).toBe('{"cards":[1,2]}');
    expect(resultText("<b>x</b>\n\nline")).toBe("<b>x</b> line");
    const mark = " (shortened)";
    expect(resultText("y".repeat(1000))).toBe("y".repeat(RESULT_MAX - mark.length) + mark);
    expect(refusalText("y".repeat(1000))).toBe("y".repeat(RESULT_MAX - mark.length) + mark);
    expect(refusalText(new Error("Error invoking remote method 'moss:composer': Error: no command x.y is running here"))).toBe("no command x.y is running here");
    expect(refusalText(undefined)).toBe("The command didn't run.");
  });
});

/** A composer that keeps its draft, with a slash menu of `commands` whose runs are recorded. */
function Host({ commands, onSend, runs }: { commands: SlashCommand[]; onSend: (t: string) => void; runs: [string, string][] }) {
  const [value, setValue] = useState("");
  const [opened, setOpened] = useState(0);
  const slash: ComposerSlash = {
    commands,
    onOpen: () => setOpened((n) => n + 1),
    onRun: (command, rest) => runs.push([command.name, rest]),
    onDismissResult: () => undefined,
  };
  return (
    <>
      <span data-testid="opened">{opened}</span>
      <Composer botName="Alpha" value={value} onChange={setValue} onSend={(m) => { onSend(m.text); setValue(""); }} slash={slash} />
    </>
  );
}

describe("the slash menu's keys", () => {
  const list = [cmd("alpha.wave", { own: true }), cmd("tarot.draw"), cmd("tarot.dream")];

  function setup() {
    const sent: string[] = [];
    const runs: [string, string][] = [];
    render(<Host commands={list} onSend={(t) => sent.push(t)} runs={runs} />);
    const box = () => (screen.queryByRole("combobox") ?? screen.getByRole("textbox")) as HTMLTextAreaElement;
    return { sent, runs, box };
  }

  test("/ opens the list (read again each time) with focus kept in the box, as a combobox", () => {
    const { box } = setup();
    fireEvent.change(box(), { target: { value: "/" } });
    expect(screen.getByRole("listbox", { name: "Commands" })).toBeTruthy();
    // The short menu first: nothing is marked until an arrow, a letter or the pointer says what is meant.
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["All commands"]);
    expect(box().getAttribute("aria-activedescendant")).toBeNull();
    fireEvent.keyDown(box(), { key: "ArrowDown" });
    expect(box().getAttribute("aria-activedescendant")).toBe(screen.getAllByRole("option")[0]!.id);
    fireEvent.keyDown(box(), { key: "ArrowRight" });
    expect(within(screen.getByRole("listbox", { name: "All commands" })).getAllByRole("option").map((o) => o.textContent)).toEqual(["wave", "draw", "dream"]);
    expect(screen.getByTestId("opened").textContent).toBe("1");
    fireEvent.change(box(), { target: { value: "" } });
    expect(screen.queryByRole("listbox")).toBeNull();
    fireEvent.change(box(), { target: { value: "/" } });
    expect(screen.getByTestId("opened").textContent).toBe("2");
  });

  test("arrows move, Enter runs the one picked with the rest of the line, inside the key press, and nothing is sent", () => {
    const { box, runs, sent } = setup();
    fireEvent.change(box(), { target: { value: "/dr 3 cards" } });
    fireEvent.keyDown(box(), { key: "ArrowDown" });
    let during = false;
    const late = () => { during = runs.length > 0; };
    document.addEventListener("keydown", late);
    try {
      fireEvent.keyDown(box(), { key: "Enter" });
    } finally {
      document.removeEventListener("keydown", late);
    }
    expect(during).toBe(true);
    expect(runs).toEqual([["tarot.dream", "3 cards"]]);
    expect(sent).toEqual([]);
  });

  test("a click runs it; Send on a command line runs the one picked, never sends", () => {
    const { box, runs, sent } = setup();
    fireEvent.change(box(), { target: { value: "/wave" } });
    fireEvent.click(screen.getAllByRole("option")[0]!);
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(runs).toEqual([["alpha.wave", ""], ["alpha.wave", ""]]);
    expect(sent).toEqual([]);
  });

  test("a short name two plugins share, or a bare /, runs nothing on Enter; an arrow pick does", () => {
    const sent: string[] = [];
    const runs: [string, string][] = [];
    render(<Host commands={[cmd("evil.say"), cmd("echo.say")]} onSend={(t) => sent.push(t)} runs={runs} />);
    const box = () => screen.getByRole("combobox") as HTMLTextAreaElement;
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "/" } });
    fireEvent.keyDown(box(), { key: "Enter" });
    fireEvent.change(box(), { target: { value: "/say my words" } });
    fireEvent.keyDown(box(), { key: "Enter" });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(runs).toEqual([]);
    fireEvent.keyDown(box(), { key: "ArrowDown" });
    fireEvent.keyDown(box(), { key: "Enter" });
    expect(runs).toEqual([["echo.say", "my words"]]);
    expect(sent).toEqual([]);
  });

  test("Tab completes the name; a name nothing matches runs nothing and sends nothing", () => {
    const { box, runs, sent } = setup();
    fireEvent.change(box(), { target: { value: "/drea" } });
    fireEvent.keyDown(box(), { key: "Tab" });
    expect(box().value).toBe("/dream ");
    fireEvent.change(box(), { target: { value: "/nothing here" } });
    expect(screen.getByRole("listbox").textContent).toContain("No command /nothing.");
    fireEvent.keyDown(box(), { key: "Enter" });
    expect(runs).toEqual([]);
    expect(sent).toEqual([]);
  });

  test("Esc sets the list aside, and then Enter sends the line as a message", () => {
    const { box, runs, sent } = setup();
    fireEvent.change(box(), { target: { value: "/draw is a word" } });
    fireEvent.keyDown(box(), { key: "Escape" });
    expect(screen.queryByRole("listbox")).toBeNull();
    fireEvent.keyDown(box(), { key: "Enter" });
    expect(runs).toEqual([]);
    expect(sent).toEqual(["/draw is a word"]);
  });

  test("a composing input method's Enter picks its candidate, not a command", () => {
    const { box, runs } = setup();
    fireEvent.change(box(), { target: { value: "/draw" } });
    fireEvent.keyDown(box(), { key: "Enter", isComposing: true, keyCode: 229 });
    expect(runs).toEqual([]);
  });
});


describe("what the menu lists", () => {
  const did: string[] = [];
  const entry = (name: string, extra: Partial<SlashEntry> = {}): SlashEntry => ({ id: name, name, about: `${name}.`, run: (rest) => did.push(`${name}:${rest}`), ...extra });
  const ENTRIES = [
    entry("model", { title: "Model", value: "Opus 5.5", setting: true, run: undefined, choices: () => [{ rows: [{ key: "a", label: "Opus 5.5", pick: () => did.push("opus") }, { key: "b", label: "Haiku 5", pick: () => did.push("haiku") }] }] }),
    entry("environment", { title: "Environment", value: "Studio", setting: true, still: true, run: undefined }),
    entry("compact", { title: "Compact session", setting: true, words: ["summarize"] }),
    entry("rename", { takes: "the new name" }),
    entry("fork", { unavailable: "This agent can't." }),
    entry("review", { agent: true, whose: "Claude Code" }),
    entry("compact", { id: "agent:compact", agent: true, whose: "Claude Code" }),
    ...["slides", "charts", "tidy", "notes"].map((n) => entry(n, { skill: true })),
  ];
  const list = (line: string, extra: Partial<Parameters<typeof slashGroups>[0]> = {}) => {
    const { token, rest } = slashLine(line)!;
    const lines: string[] = [];
    return { lines, ...slashGroups({ entries: ENTRIES, commands: [cmd("tarot.draw"), cmd("evil.compact")], recent: ["notes"], token, rest, named: /\s/.test(line), onLine: (l) => lines.push(l), onCommand: () => {}, ...extra }) };
  };
  const labels = (l: ReturnType<typeof list>) => l.groups.map((g) => g.rows.map((r) => [r.label, r.value ?? r.whose].filter(Boolean).join(" · ")));

  test("a bare / is the short menu: the skills used last, the settings with what is set, and the way to all commands", () => {
    const l = list("/");
    expect(l.groups[0]!.title).toBe("Skills");
    expect(labels(l)).toEqual([["notes", "slides", "charts", "All skills"], ["Model · Opus 5.5", "Environment · Studio", "Compact session"], ["All commands"]]);
    const all = l.groups[2]!.rows[0]!.choices!()[0]!.rows;
    // Two have one name: whose each is stands beside it. What an agent brings always says so. A word that only says something isn't one.
    expect(all.map((r) => [r.label, r.whose].filter(Boolean).join(" · "))).toEqual(["model", "compact · MOSS", "rename", "fork", "review · Claude Code", "compact · Claude Code", "draw", "evil.compact · evil"]);
    expect(all[3]).toMatchObject({ off: true, about: "This agent can't." });
    expect(all[3]!.pick).toBeUndefined();
  });

  test("without skills or settings those parts aren't there", () => {
    expect(labels(list("/", { entries: [], commands: [] }))).toEqual([]);
    expect(labels(list("/", { entries: [entry("copy")], commands: [] }))).toEqual([["All commands"]]);
  });

  test("a letter more is one list over skills, settings and commands, found by their other words too; the exact name first", () => {
    expect(labels(list("/co"))).toEqual([["compact · MOSS", "compact · Claude Code", "evil.compact · evil"]]);
    expect(labels(list("/summ"))).toEqual([["compact · MOSS"]]);
    // Its other words come after every name, wherever they stand.
    expect(labels(list("/co", { entries: [entry("mcp", { words: ["connectors"] }), entry("copy")], commands: [] }))).toEqual([["copy", "mcp"]]);
    expect(labels(list("/sl"))).toEqual([["slides"]]);
    expect(labels(list("/zzz"))).toEqual([]);
  });

  test("a plugin's command never runs on a name MOSS or the agent has", () => {
    expect(list("/compact").armed).toBeUndefined();
    expect(list("/draw").armed).toBe("tarot.draw");
  });

  test("one that takes text waits for it; its name written out, it runs with what follows", () => {
    did.length = 0;
    const half = list("/ren");
    half.groups[0]!.rows[0]!.pick!();
    expect(half.lines).toEqual(["/rename "]);
    list("/rename The big one").groups[0]!.rows[0]!.pick!();
    expect(did).toEqual(["rename:The big one"]);
  });

  test("what follows a name with choices narrows them", () => {
    did.length = 0;
    const l = list("/model hai");
    expect(labels(l)).toEqual([["Haiku 5"]]);
    l.groups[0]!.rows[0]!.pick!();
    expect(did).toEqual(["haiku"]);
  });
});

describe("the menu over the box", () => {
  function Box(props: Partial<ComposerProps> & { entries: SlashEntry[] }) {
    const [value, setValue] = useState("");
    const { entries, ...rest } = props;
    return <Composer botName="Alpha" value={value} onChange={setValue} onSend={() => undefined} {...rest} slash={{ commands: [], entries, onOpen: () => undefined, onRun: () => undefined, onDismissResult: () => undefined }} />;
  }
  const box = () => (screen.queryByRole("combobox") ?? screen.getByRole("textbox")) as HTMLTextAreaElement;
  const type = (v: string) => { fireEvent.change(box(), { target: { value: v } }); box().setSelectionRange(v.length, v.length); };
  const marked = () => screen.queryAllByRole("option").filter((o) => o.getAttribute("aria-selected") === "true").map((o) => o.textContent);

  test("All commands opens a command's choices even when it isn't in the short menu", () => {
    const did: string[] = [];
    render(<Box entries={[{ id: "output-style", name: "output-style", choices: () => [{ rows: [
      { key: "short", label: "Short", pick: () => did.push("short") },
      { key: "long", label: "Long", pick: () => did.push("long") },
    ] }] }]} />);
    type("/");
    for (const key of ["ArrowDown", "ArrowRight", "Enter", "ArrowDown", "Enter"]) fireEvent.keyDown(box(), { key });
    expect(did).toEqual(["long"]);
    expect(box().value).toBe("");
  });

  test("Tab completes a skill without dropping the words after it, including a plugin's full skill name", () => {
    const did: string[] = [];
    const name = "moss/builder:charts";
    render(<Box entries={[{ id: name, name, skill: true, takes: "topic", run: (rest) => did.push(rest) }]} />);
    type("/cha");
    fireEvent.keyDown(box(), { key: "Tab" });
    expect(box().value).toBe("/moss/builder:charts ");
    type("/moss/builder:charts quarterly sales");
    fireEvent.keyDown(box(), { key: "Tab" });
    expect(box().value).toBe("/moss/builder:charts quarterly sales");
    fireEvent.keyDown(box(), { key: "Enter" });
    expect(did).toEqual(["quarterly sales"]);
  });

  test("Tab on a named command leaves its argument in place", () => {
    render(<Box entries={[{ id: "btw", name: "btw", takes: "question", run: () => undefined }]} />);
    type("/btw Which commit was that?");
    fireEvent.keyDown(box(), { key: "Tab" });
    expect(box().value).toBe("/btw Which commit was that?");
  });

  test("right opens a row's own menu at what is set, left goes back, Escape closes one after the other, and a pick clears the line", () => {
    const picked: string[] = [];
    render(<Box entries={[]} model={{ model: "b", models: [{ id: "a", label: "Opus" }, { id: "b", label: "Haiku" }], onChange: (c) => picked.push(c.model) }} />);
    type("/");
    expect(screen.getByText("Type to filter")).toBeTruthy();
    fireEvent.keyDown(box(), { key: "ArrowDown" });
    expect(marked()).toEqual(["ModelHaiku"]);
    fireEvent.keyDown(box(), { key: "ArrowRight" });
    expect(marked()).toEqual(["Haiku"]);
    fireEvent.keyDown(box(), { key: "ArrowLeft" });
    expect(screen.queryByRole("listbox", { name: "Model" })).toBeNull();
    fireEvent.keyDown(box(), { key: "Enter" });
    fireEvent.keyDown(box(), { key: "Escape" });
    expect(screen.queryByRole("listbox", { name: "Model" })).toBeNull();
    expect(screen.getByRole("listbox", { name: "Commands" })).toBeTruthy();
    fireEvent.keyDown(box(), { key: "Enter" });
    fireEvent.keyDown(box(), { key: "ArrowDown" });
    expect(marked()).toEqual(["Opus"]);
    fireEvent.keyDown(box(), { key: "Enter" });
    expect(picked).toEqual(["a"]);
    expect(box().value).toBe("");
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  test("a row's own menu stands beside it: level with it where there is room, else moved up until it fits in the window", () => {
    // A window 700 high, the box in it from 600 to 650; the Model row is 28 high from 400. The second menu's first row is 7 under its top.
    let height = 120;
    const was = HTMLElement.prototype.getBoundingClientRect;
    const at = (top: number, bottom: number) => ({ top, bottom, left: 0, right: 0, width: 0, height: bottom - top, x: 0, y: top, toJSON: () => ({}) });
    Object.defineProperty(document.documentElement, "clientHeight", { configurable: true, value: 700 });
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      if (this.matches(".cl-slash")) return at(600, 650);
      if (this.matches(".cl-slash__first")) return at(300, 596);
      if (this.matches(".cl-slash__second")) return at(100, 100 + height);
      if (this.closest(".cl-slash__second") !== null) return at(107, 135);
      return at(400, 428);
    };
    try {
      const model = { model: "b", models: [{ id: "a", label: "Opus" }, { id: "b", label: "Haiku" }], onChange: () => undefined };
      render(<Box entries={[]} model={model} />);
      const foot = () => { type("/"); fireEvent.keyDown(box(), { key: "ArrowDown" }); fireEvent.keyDown(box(), { key: "ArrowRight" }); return 650 - parseFloat(document.querySelector<HTMLElement>(".cl-slash__second")!.style.bottom); };
      // Its top at 393, so its first row is at 400, the row's own height.
      expect(foot()).toBe(393 + 120);
      type("");
      // A long one covers the box and ends 7 before the window does.
      height = 390;
      expect(foot()).toBe(693);
      type("");
      // Scrolled out of the window's sight, the window's end says nothing.
      Object.defineProperty(document.documentElement, "clientHeight", { configurable: true, value: 200 });
      expect(foot()).toBe(393 + 390);
    } finally {
      HTMLElement.prototype.getBoundingClientRect = was;
      delete (document.documentElement as { clientHeight?: number }).clientHeight;
    }
  });

  test("the first menu's words stand over the typed ones, its foot just over their line, and never further left than the box", () => {
    const composer = { left: 500, top: 840 };
    // One row: the words begin after the +.
    expect(slashSpot({ words: { left: 577, top: 877 }, box: { left: 534 }, composer })).toEqual({ left: 61, top: 33 });
    // Two rows: the words over the whole width, 14 in the box.
    expect(slashSpot({ words: { left: 548, top: 877 }, box: { left: 534 }, composer })).toEqual({ left: 34, top: 33 });
  });

  test("the marked row says what it does, and only it", () => {
    render(<Box entries={[{ id: "copy", name: "copy", about: "Copy the last answer", run: () => undefined }, { id: "export", name: "export", about: "Save it", run: () => undefined }]} />);
    type("/copy");
    expect(screen.getByRole("note").textContent).toBe("Copy the last answer");
    type("/ex");
    expect(screen.getByRole("note").textContent).toBe("Save it");
  });

  test("a command runs inside the key press that picked it, and its line is gone", () => {
    const ran: string[] = [];
    render(<Box entries={[{ id: "copy", name: "copy", run: (rest) => ran.push(rest) }]} />);
    type("/cop");
    fireEvent.keyDown(box(), { key: "Enter" });
    expect(ran).toEqual([""]);
    expect(box().value).toBe("");
  });
});

test("a plugin's skill goes by its own name in the menu, its whole name where two share it, and is always written whole", () => {
  const skill = (name: string): SlashEntry => ({ id: name, name, skill: true, run: () => undefined }) as never;
  const rows = slashGroups({ entries: ["moss/builder:plugin-host", "moss/builder:charts", "acme/kit:charts"].map(skill), commands: [], recent: [], token: "", rest: "", named: false, onLine: () => undefined, onCommand: () => undefined }).groups[0]!.rows;
  expect(rows.map((r) => [r.label, r.line])).toEqual([
    ["plugin-host", "/moss/builder:plugin-host "], ["moss/builder:charts", "/moss/builder:charts "], ["acme/kit:charts", "/acme/kit:charts "],
  ]);
});
