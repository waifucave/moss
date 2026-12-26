import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, createEvent, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { newestOfEach } from "@waifucave/moss-plugin-sdk/choice-menu";
import { Composer } from "../client/Composer";
import type { ComposerAttachment, ComposerProps } from "../client/types";
import { ATTACHMENTS, LEVEL, MODELS } from "../gallery/stories";

afterEach(cleanup);

function setup(props: Partial<ComposerProps> = {}) {
  const onSend = mock((_m: { text: string; attachments: ComposerAttachment[] }) => undefined);
  const onChange = mock((_v: string) => undefined);
  const result = render(<Composer botName="Alpha" value="" onChange={onChange} onSend={onSend} {...props} />);
  const field = screen.getByRole("textbox", { name: "Message to Alpha" }) as HTMLTextAreaElement;
  return { ...result, onSend: (props.onSend as typeof onSend | undefined) ?? onSend, onChange, field };
}

/** A composer that keeps its own draft, as the host does. */
function Controlled({ onSend }: { onSend: (m: { text: string }) => void }) {
  const [value, setValue] = useState("");
  return <Composer botName="Alpha" value={value} onChange={setValue} onSend={(m) => { onSend(m); setValue(""); }} />;
}

describe("writing and sending", () => {
  test("typing reaches the host; the placeholder names the bot", () => {
    const { field, onChange } = setup();
    expect(field.placeholder).toBe("Message Alpha");
    fireEvent.change(field, { target: { value: "hello" } });
    expect(onChange).toHaveBeenCalledWith("hello");
  });

  test("Enter sends the text and attachments; the host clears the draft", () => {
    const sent: string[] = [];
    render(<Controlled onSend={(m) => sent.push(m.text)} />);
    const field = screen.getByRole("textbox") as HTMLTextAreaElement;
    fireEvent.change(field, { target: { value: "ship it" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(sent).toEqual(["ship it"]);
    expect(field.value).toBe("");
  });

  test("the send happens inside the key press itself, so the app can count it as the user's", () => {
    const { field, onSend } = setup({ value: "now" });
    let calledDuringDispatch = false;
    const late = () => {
      calledDuringDispatch = onSend.mock.calls.length > 0;
    };
    document.addEventListener("keydown", late);
    try {
      fireEvent.keyDown(field, { key: "Enter" });
    } finally {
      document.removeEventListener("keydown", late);
    }
    expect(calledDuringDispatch).toBe(true);
  });

  test("a click on Send sends inside the click", () => {
    const { onSend } = setup({ value: "now", attachments: ATTACHMENTS });
    let calledDuringDispatch = false;
    const late = () => {
      calledDuringDispatch = onSend.mock.calls.length > 0;
    };
    document.addEventListener("click", late);
    try {
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
    } finally {
      document.removeEventListener("click", late);
    }
    expect(calledDuringDispatch).toBe(true);
    expect(onSend).toHaveBeenCalledWith({ text: "now", attachments: ATTACHMENTS });
  });

  test("a held Enter sends once: its repeats send nothing", () => {
    const { field, onSend } = setup({ value: "hello" });
    fireEvent.keyDown(field, { key: "Enter" });
    fireEvent.keyDown(field, { key: "Enter", repeat: true });
    fireEvent.keyDown(field, { key: "Enter", repeat: true });
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  test("Shift+Enter and an input method's Enter do not send", () => {
    const { field, onSend } = setup({ value: "line one" });
    fireEvent.keyDown(field, { key: "Enter", shiftKey: true });
    fireEvent.keyDown(field, { key: "Enter", keyCode: 229 });
    expect(onSend).not.toHaveBeenCalled();
  });

  test("nothing to send: no Send, and Enter does nothing", () => {
    const { field, onSend } = setup({ value: "   " });
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onSend).not.toHaveBeenCalled();
  });
});

describe("while the bot works", () => {
  test("with nothing typed, the one round button stops the turn; Escape does too", () => {
    const onStop = mock(() => undefined);
    const { field } = setup({ running: true, onStop });
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    fireEvent.keyDown(field, { key: "Escape" });
    expect(onStop).toHaveBeenCalledTimes(2);
  });

  test("with a draft, sending interrupts: Send and Stop both show, and the hint says so", () => {
    const onStop = mock(() => undefined);
    const { field, onSend } = setup({ running: true, onStop, value: "use staging" });
    expect(screen.getByRole("button", { name: "Stop" })).toBeTruthy();
    expect(screen.getByText("Sending now interrupts Alpha.")).toBeTruthy();
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onSend).toHaveBeenCalledWith({ text: "use staging", attachments: [] });
  });
});

describe("asleep and limits", () => {
  test("asleep: the draft stays editable, sending waits, and the note says why", () => {
    const { field, onSend, onChange } = setup({ value: "later", asleep: { reason: "Studio can't be reached" } });
    expect(screen.getByRole("status").textContent).toBe("Alpha is asleep: Studio can't be reached. Your message waits here until it's back.");
    expect((screen.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onSend).not.toHaveBeenCalled();
    fireEvent.change(field, { target: { value: "later, please" } });
    expect(onChange).toHaveBeenCalledWith("later, please");
  });

  test("more attachments than a message carries: an alert, and no send", () => {
    const many = Array.from({ length: 21 }, (_, i): ComposerAttachment => ({ id: `f${i}`, kind: "file", name: `f${i}` }));
    setup({ attachments: many });
    expect(screen.getByRole("alert").textContent).toBe("A message can carry at most 20 attachments.");
    expect((screen.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("attachments", () => {
  test("chips show each attachment; remove and attach reach the host", () => {
    const onRemoveAttachment = mock((_id: string) => undefined);
    const onAttach = mock(() => undefined);
    const { container } = setup({ attachments: ATTACHMENTS, onRemoveAttachment, onAttach });
    expect(container.querySelectorAll(".cl-composer__thumb").length).toBe(2);
    fireEvent.click(screen.getByRole("button", { name: "Remove island-b.png" }));
    expect(onRemoveAttachment).toHaveBeenCalledWith("a2");
    fireEvent.click(screen.getByRole("button", { name: "Attach files" }));
    expect(onAttach).toHaveBeenCalledTimes(1);
  });

  test("pasted and dropped files are handed over; pasted text is not", () => {
    const onAddFiles = mock((_f: File[]) => undefined);
    const { field, container } = setup({ onAddFiles });
    const file = new File(["x"], "shot.png", { type: "image/png" });
    fireEvent.paste(field, { clipboardData: { files: [file], types: ["Files"] } });
    expect(onAddFiles).toHaveBeenCalledWith([file]);
    fireEvent.paste(field, { clipboardData: { files: [], types: ["text/plain"] } });
    expect(onAddFiles).toHaveBeenCalledTimes(1);
    // Text pasted together with an image still lands in the field: only the file goes to the host.
    const both = createEvent.paste(field, {
      clipboardData: { files: [file], types: ["Files", "text/plain"], getData: (t: string) => (t === "text/plain" ? "the caption" : "") },
    });
    fireEvent(field, both);
    expect(onAddFiles).toHaveBeenCalledTimes(2);
    expect(both.defaultPrevented).toBe(false);
    const root = container.querySelector(".cl-composer") as HTMLElement;
    fireEvent.dragEnter(root, { dataTransfer: { types: ["Files"], files: [] } });
    expect(screen.getByText("Drop files to attach them")).toBeTruthy();
    fireEvent.drop(root, { dataTransfer: { types: ["Files"], files: [file] } });
    expect(onAddFiles).toHaveBeenCalledTimes(3);
    expect(screen.queryByText("Drop files to attach them")).toBeNull();
  });

  test("the microphone stands beside Send, and alone while there is nothing to send", () => {
    const mic = <button type="button">Mic</button>;
    const empty = setup({ mic });
    expect(screen.getByRole("button", { name: "Mic" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    empty.unmount();
    setup({ mic, attachments: ATTACHMENTS });
    expect(screen.getByRole("button", { name: "Send" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Mic" })).toBeTruthy();
  });

  test("a running turn with nothing typed shows the microphone and Stop", () => {
    setup({ mic: <button type="button">Mic</button>, running: true, onStop: () => undefined });
    expect(screen.getByRole("button", { name: "Stop" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Mic" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
  });

  test("one line at rest; two rows with a picture or a second line, until the box is empty again", () => {
    const row = () => document.querySelector(".cl-composer__row")!.hasAttribute("data-tall");
    const props = { botName: "Alpha", onChange: () => undefined, onSend: () => undefined };
    const { rerender } = render(<Composer {...props} value="hello" />);
    expect(row()).toBe(false);
    rerender(<Composer {...props} value={"hello\nagain"} />);
    expect(row()).toBe(true);
    rerender(<Composer {...props} value="hello" />);
    expect(row()).toBe(true);
    rerender(<Composer {...props} value="" />);
    expect(row()).toBe(false);
    rerender(<Composer {...props} value="" attachments={ATTACHMENTS} />);
    expect(row()).toBe(true);
    // A picture is drawn as itself, named for a screen reader; another file by its name.
    expect([...document.querySelectorAll(".cl-composer__attachment")].map((e) => [e.querySelector("img")?.alt, e.textContent])).toEqual([["island-a.png", ""], ["island-b.png", ""], [undefined, "notes-from-the-design-review.md"]]);
  });

  test("the picture key opens the picker; where plugins have commands, + is a menu of both", () => {
    const onAttach = mock(() => undefined);
    const { field, unmount } = setup({ onAttach });
    fireEvent.keyDown(field, { key: "u", metaKey: true });
    expect(onAttach).toHaveBeenCalledTimes(1);
    unmount();
    const { onChange } = setup({ onAttach, slash: { commands: [], onOpen: () => undefined, onRun: () => undefined, onDismissResult: () => undefined } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect([...document.querySelectorAll(".cl-menu__label")].map((e) => e.textContent)).toEqual(["Add pictures", "Commands"]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Add pictures" }));
    expect(onAttach).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Commands" }));
    expect(onChange).toHaveBeenCalledWith("/");
  });
});

describe("model, voice and actions", () => {
  test("the model pill opens a menu; a model or an effort reaches the host, and focus comes back", () => {
    const onChange = mock((_c: { model: string; effort?: string }) => undefined);
    setup({ model: { ...MODELS, onChange } });
    const pill = screen.getByRole("button", { name: "Model: GPT-6, medium" });
    fireEvent.click(pill);
    expect(pill.getAttribute("aria-expanded")).toBe("true");
    const menu = screen.getByRole("menu", { name: "Model and effort" });
    // Focus starts on the checked model; arrow keys move through every item.
    expect(document.activeElement?.textContent).toContain("GPT-6");
    fireEvent.keyDown(menu, { key: "ArrowDown" });
    expect(document.activeElement?.textContent).toContain("Grok 5");
    fireEvent.keyDown(menu, { key: "End" });
    expect(document.activeElement?.textContent).toBe("EffortMedium");
    // The effort has a menu of its own beside this one: the right arrow goes in, the left one comes back.
    fireEvent.keyDown(menu, { key: "ArrowRight" });
    const efforts = screen.getByRole("menu", { name: "Effort" });
    expect(document.activeElement?.textContent).toContain("Medium");
    fireEvent.keyDown(efforts, { key: "End" });
    expect(document.activeElement?.textContent).toContain("Max");
    fireEvent.keyDown(efforts, { key: "ArrowLeft" });
    expect(screen.queryByRole("menu", { name: "Effort" })).toBeNull();
    expect(document.activeElement?.textContent).toBe("EffortMedium");
    fireEvent.keyDown(menu, { key: "ArrowDown" });
    expect(document.activeElement?.textContent).toContain("GPT-6");
    fireEvent.click(screen.getByRole("menuitem", { name: /^Effort/ }));
    // Each level says in a line what it means.
    expect(screen.getByRole("menuitemradio", { name: /^High/ }).textContent).toBe("High"); // names only, as in the reference (117)
    fireEvent.click(screen.getByRole("menuitemradio", { name: /^High/ }));
    expect(onChange).toHaveBeenCalledWith({ model: "openai/gpt-6", effort: "high" });
    expect(menu.isConnected).toBe(false);
    expect(document.activeElement).toBe(pill);
    fireEvent.click(pill);
    fireEvent.click(screen.getByRole("menuitemradio", { name: /Grok 5/ }));
    expect(onChange).toHaveBeenLastCalledWith({ model: "xai/grok-5", effort: "medium" });
    fireEvent.click(pill);
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(pill);
  });

  test("the number keys pick a model, as the menu shows at its rows' ends", () => {
    const onChange = mock((_c: { model: string; effort?: string }) => undefined);
    setup({ model: { ...MODELS, onChange } });
    fireEvent.click(screen.getByRole("button", { name: /^Model:/ }));
    expect([...document.querySelectorAll('[role="menuitemradio"] .cl-menu__end')].map((e) => e.textContent)).toEqual(["", "2", "3", "4"]);
    fireEvent.keyDown(screen.getByRole("menu"), { key: "3" });
    expect(onChange).toHaveBeenCalledWith({ model: "moonshot/kimi-k3", effort: "medium" });
    expect(screen.queryByRole("menu")).toBeNull();
  });

  test("a long list keeps the first few and the one in use; the others are one row further, with a field to find them", () => {
    const models = Array.from({ length: 20 }, (_, i) => ({ id: `m/${i}`, label: `Model ${"ABCDEFGHIJKLMNOPQRST"[i]}`, signedIn: i < 12 }));
    const onChange = mock((_c: { model: string; effort?: string }) => undefined);
    setup({ model: { model: "m/9", models, onChange } });
    fireEvent.click(screen.getByRole("button", { name: /^Model:/ }));
    const names = () => screen.getAllByRole("menuitemradio").map((e) => e.querySelector(".cl-menu__label")!.textContent);
    expect(names()).toEqual(["Model J", "Model A", "Model B", "Model C", "Model D", "Model E"]);
    fireEvent.click(screen.getByRole("menuitem", { name: /More models/ }));
    expect(names()).toHaveLength(12);
    fireEvent.change(screen.getByRole("textbox", { name: "Find a model" }), { target: { value: "model r" } });
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Model R" }));
    expect(onChange).toHaveBeenCalledWith({ model: "m/17", effort: undefined });
  });

  test("the menu itself lists the newest of each model; under More models each model stands once, by its short name; a dated copy of one is left out unless it is in use, and only two that would read the same say their ids", () => {
    const models = [["a/fable-5", "Claude Fable 5"], ["a/fable-5-2", "Claude Fable 5.2"], ["a/haiku-4-5-20251001", "Claude Haiku 4.5"], ["a/haiku-4-5", "Claude Haiku 4.5"], ["o/6-sol", "GPT-6 Sol"], ["o/6-2-sol", "GPT-6.2 Sol"], ["o/6-2", "GPT-6.2"], ["x/grok", "Grok"]]
      .map(([id, label]) => ({ id: id!, label: label!, signedIn: true }));
    expect([...newestOfEach(models)]).toEqual(["a/fable-5-2", "a/haiku-4-5", "o/6-2-sol", "o/6-2", "x/grok"]);
    setup({ model: { model: "x/grok", models, onChange: () => undefined } });
    fireEvent.click(screen.getByRole("button", { name: /^Model:/ }));
    fireEvent.click(screen.getByRole("menuitem", { name: /More models/ }));
    const more = within(screen.getByRole("menu", { name: "More models" })).getAllByRole("menuitemradio").map((e) => e.querySelector(".cl-menu__words")!.textContent);
    expect(more).toEqual(["Fable 5", "GPT-6 Sol"]);
    // The plain one is an older model itself by now: still one line.
    cleanup();
    setup({ model: { model: "x/grok", models: [...models, { id: "a/haiku-5-5", label: "Claude Haiku 5.5", signedIn: true }], onChange: () => undefined } });
    fireEvent.click(screen.getByRole("button", { name: /^Model:/ }));
    fireEvent.click(screen.getByRole("menuitem", { name: /More models/ }));
    expect(within(screen.getByRole("menu", { name: "More models" })).getAllByRole("menuitemradio").map((e) => e.querySelector(".cl-menu__words")!.textContent)).toEqual(["Fable 5", "Haiku 4.5", "GPT-6 Sol"]);
    // The copy itself in use: it is shown, with its id, beside the model.
    cleanup();
    setup({ model: { model: "a/haiku-4-5-20251001", models, onChange: () => undefined } });
    fireEvent.click(screen.getByRole("button", { name: /^Model:/ }));
    expect(screen.getAllByRole("menuitemradio").map((e) => e.querySelector(".cl-menu__words")!.textContent).filter((t) => t!.startsWith("Haiku"))).toEqual(["Haiku 4.5haiku-4-5-20251001", "Haiku 4.5"]);
    // Two of one name that are no copies of each other.
    cleanup();
    setup({ model: { model: "x/grok", models: [...models, { id: "o/6-sol-preview", label: "GPT-6 Sol", signedIn: true }], onChange: () => undefined } });
    fireEvent.click(screen.getByRole("button", { name: /^Model:/ }));
    fireEvent.click(screen.getByRole("menuitem", { name: /More models/ }));
    expect(within(screen.getByRole("menu", { name: "More models" })).getAllByRole("menuitemradio").map((e) => e.querySelector(".cl-menu__words")!.textContent)).toEqual(["Fable 5", "GPT-6 Sol", "GPT-6 Sol6-sol-preview"]);
  });

  test("the one in use stands first, so 1 is the model taken most; then the strongest of each maker first", () => {
    const models = [["a/haiku-5-5", "Claude Haiku 5.5"], ["a/opus-5-5", "Claude Opus 5.5"], ["a/sonnet-5-5", "Claude Sonnet 5.5"], ["a/fable-5-2", "Claude Fable 5.2"]].map(([id, label]) => ({ id: id!, label: label!, signedIn: true }));
    setup({ model: { model: "a/sonnet-5-5", models, onChange: () => undefined } });
    fireEvent.click(screen.getByRole("button", { name: /^Model:/ }));
    expect(screen.getAllByRole("menuitemradio").map((e) => e.querySelector(".cl-menu__label")!.textContent)).toEqual(["Sonnet 5.5", "Fable 5.2", "Opus 5.5", "Haiku 5.5"]);
  });

  test("where it works stands at the row's start, the model and the level at its end", () => {
    const { container } = setup({ model: MODELS, level: LEVEL, place: { folder: { name: "web", path: "home/Studio/web" }, computer: { name: "Studio" } } });
    const row = [...container.querySelector(".cl-composer__under")!.children];
    // The level goes by its short name; its whole one is in the tooltip and read aloud.
    expect(row.map((c) => c.textContent)).toEqual(["web", "Studio", "", "GPT-6Medium", "Ask if risky"]);
    expect(container.querySelector<HTMLElement>("[data-level] [data-short]")!.title).toBe("Ask before risky actions, Studio");
    expect(container.querySelector("[data-level]")!.getAttribute("aria-label")).toContain("Ask before risky actions");
  });

  test("a model's faster modes: the model is listed once, its modes are a Speed choice, a pick sets the mode's own model id", () => {
    const onChange = mock((_c: { model: string; effort?: string }) => undefined);
    const models = [
      { id: "anthropic/claude-opus-5-5", label: "Claude Opus 5.5", efforts: ["low", "high"] },
      { id: "anthropic/claude-opus-5-5-fast", label: "Claude Opus 5.5 (fast)", efforts: ["low", "high"], variantOf: { model: "anthropic/claude-opus-5-5", label: "fast" } },
      // An ordinary model whose name happens to end in "-fast": listed as itself, never as a mode.
      { id: "xai/grok-code-fast-1", label: "Grok Code Fast 1" },
    ];
    setup({ model: { model: "anthropic/claude-opus-5-5", effort: "high", models, efforts: ["low", "high"], onChange } });
    fireEvent.click(screen.getByRole("button", { name: "Model: Claude Opus 5.5, high" }));
    const items = screen.getAllByRole("menuitemradio").map((i) => i.querySelector(".cl-menu__label")?.textContent ?? i.textContent);
    expect(items.filter((t) => t?.includes("Opus 5.5"))).toEqual(["Opus 5.5"]);
    expect(items).toContain("Grok Code Fast 1");
    fireEvent.click(screen.getByRole("menuitem", { name: /^Speed/ }));
    expect(screen.getByRole("menuitemradio", { name: "Standard" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("menuitemradio", { name: "fast" }));
    expect(onChange).toHaveBeenCalledWith({ model: "anthropic/claude-opus-5-5-fast", effort: "high" });
  });

  test("on a mode, its base model stays ticked and Standard goes back to it; a model with no modes shows no Speed", () => {
    const onChange = mock((_c: { model: string; effort?: string }) => undefined);
    const models = [
      { id: "openai/gpt-6.2-sol", label: "GPT-6.2 Sol" },
      { id: "openai/gpt-6.2-sol-ultrafast", label: "GPT-6.2 Sol (ultrafast)", variantOf: { model: "openai/gpt-6.2-sol", label: "ultrafast" } },
      { id: "xai/grok-5", label: "Grok 5" },
    ];
    setup({ model: { model: "openai/gpt-6.2-sol-ultrafast", models, onChange } });
    fireEvent.click(screen.getByRole("button", { name: "Model: GPT-6.2 Sol (ultrafast)" }));
    expect(screen.getByRole("menuitemradio", { name: /GPT-6.2 Sol/ }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("menuitem", { name: /^Speed/ }));
    expect(screen.getByRole("menuitemradio", { name: "ultrafast" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Standard" }));
    expect(onChange).toHaveBeenCalledWith({ model: "openai/gpt-6.2-sol" });
    cleanup();
    setup({ model: { model: "xai/grok-5", models, onChange } });
    fireEvent.click(screen.getByRole("button", { name: "Model: Grok 5" }));
    expect(screen.queryByRole("menuitem", { name: /^Speed/ })).toBeNull();
  });

  test("the level's words open its menu of MOSS's five levels; a pick is the person's own", () => {
    const onRequest = mock((_l: string | null) => undefined);
    setup({ level: { ...LEVEL, follows: LEVEL.level, onRequest } });
    fireEvent.click(screen.getByRole("button", { name: "Approval level: Ask before risky actions" }));
    expect(screen.getByRole("menu", { name: "Approval level of this session" })).toBeTruthy();
    const items = screen.getAllByRole("menuitemradio");
    expect(items.map((i) => i.querySelector(".cl-menu__label")?.textContent)).toEqual([
      "Read only", "Ask before every action", "Ask before risky actions", "Ask before risky actions, edits allowed", "Fully automatic",
    ]);
    fireEvent.click(screen.getByRole("menuitemradio", { name: /edits allowed/ }));
    expect(onRequest).toHaveBeenCalledWith("accept-edits");
    // Picking the level it already has asks for nothing.
    fireEvent.click(screen.getByRole("button", { name: /^Approval level/ }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: /^Ask before risky actions(?!,)/ }));
    expect(onRequest).toHaveBeenCalledTimes(1);
  });

  test("a level that is the environment's stands as plain words; one of its own stands in a box whose cross, and the menu's last row, follow the environment again", () => {
    const onRequest = mock((_l: string | null) => undefined);
    const { container } = setup({ level: { ...LEVEL, follows: LEVEL.level, onRequest } });
    expect(container.querySelector("[data-own]")).toBeNull();
    expect(screen.queryByRole("button", { name: "Same as Studio" })).toBeNull();
    cleanup();
    const own = setup({ level: { ...LEVEL, level: "accept-edits", follows: "ask-risky", onRequest } });
    expect(own.container.querySelector(".cl-composer__level[data-own]")).toBeTruthy();
    const cross = screen.getByRole("button", { name: "Same as Studio" });
    expect(cross.title).toBe("Same as Studio: Ask before risky actions");
    fireEvent.click(cross);
    expect(onRequest.mock.calls).toEqual([[null]]);
    fireEvent.click(screen.getByRole("button", { name: /^Approval level/ }));
    fireEvent.click(screen.getByRole("menuitem", { name: /^Same as Studio/ }));
    expect(onRequest.mock.calls).toEqual([[null], [null]]);
  });

  test("where the level can't be changed from here (a bot's) it is plain words", () => {
    const { container } = setup({ level: { ...LEVEL, onRequest: undefined, follows: "ask" } });
    expect(container.querySelector("button[data-level]")).toBeNull();
    expect(container.querySelector("[data-level]")!.getAttribute("aria-label")).toBe("Approval level on Studio: Ask before risky actions");
    expect(container.querySelector("[data-own]")).toBeNull();
  });

  test("a card arriving closes the menu, and the pills wait while it is pending (review item 1)", () => {
    const props = { botName: "Alpha", value: "", onChange: () => undefined, onSend: () => undefined, model: MODELS, level: LEVEL };
    const { rerender } = render(<Composer {...props} />);
    fireEvent.click(screen.getByRole("button", { name: /^Model:/ }));
    expect(screen.getByRole("menu")).toBeTruthy();
    rerender(<Composer {...props} cardPending />);
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.querySelector(".cl-composer__menu-place")).toBeNull();
    expect((screen.getByRole("button", { name: /^Model:/ }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: /^Approval level/ }) as HTMLButtonElement).disabled).toBe(true);
    // One tried meanwhile says why nothing opens, until the card is answered.
    expect(screen.queryByRole("status")).toBeNull();
    fireEvent.pointerDown(screen.getByRole("button", { name: /^Model:/ }));
    expect(screen.getByRole("status").textContent).toBe("Answer the card first. Then menus and commands work again.");
    rerender(<Composer {...props} />);
    expect(screen.queryByRole("status")).toBeNull();
    rerender(<Composer {...props} cardPending />);
    expect(screen.queryByRole("status")).toBeNull();
  });

  test("while a card waits the box takes a dropped and a pasted file, and shows what it holds, as at any time", () => {
    const came: string[][] = [];
    const { container } = render(<Composer botName="Alpha" value="" onChange={() => undefined} onSend={() => undefined} cardPending attachments={ATTACHMENTS} onRemoveAttachment={() => undefined} onAddFiles={(f) => { came.push(f.map((x) => x.name)); }} />);
    expect(container.querySelectorAll(".cl-composer__box .cl-composer__attachment")).toHaveLength(ATTACHMENTS.length);
    fireEvent.drop(container.querySelector(".cl-composer")!, { dataTransfer: { types: ["Files"], files: [new File(["x"], "report.pdf")] } });
    fireEvent.paste(screen.getByRole("textbox"), { clipboardData: { files: [new File(["x"], "tide.png")], getData: () => "" } });
    expect(came).toEqual([["report.pdf"], ["tide.png"]]);
  });

  test("a press on Send leaves the cursor in the box, so the next words go there; a finger's press doesn't bring the keyboard up", () => {
    setup({ value: "and use staging" });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(document.activeElement).toBe(screen.getByRole("textbox"));
    (document.activeElement as HTMLElement).blur();
    fireEvent(screen.getByRole("button", { name: "Send" }), Object.assign(new MouseEvent("click", { bubbles: true, cancelable: true }), { pointerType: "touch" }));
    expect(document.activeElement).toBe(document.body);
  });

  test("Send and Stop never look alike", () => {
    setup({ value: "and use staging", running: true, onStop: () => undefined });
    const send = screen.getByRole("button", { name: "Send" });
    const stop = screen.getByRole("button", { name: "Stop" });
    expect(send.className).toBe("cl-composer__send");
    expect(stop.className).toBe("cl-composer__stop");
  });

  test("composer.action: a plugin adds a button of its own and hides another", () => {
    setup({
      value: "hi",
      onAttach: () => undefined,
      renderAction: (id, standard) => (id === "attach" ? null : standard),
      added: <button type="button">Suggest</button>,
    });
    expect(screen.getByRole("button", { name: "Suggest" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Hold to talk" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Attach files" })).toBeNull();
    expect(screen.getByRole("button", { name: "Send" })).toBeTruthy();
  });
});

describe("the theme's arrangement (composer.controls.inside)", () => {
  test("by default the level and the model sit under the box and send beside the text", () => {
    const { container } = setup({ value: "hi", model: MODELS, level: LEVEL });
    const box = container.querySelector(".cl-composer__box")!;
    expect(box.querySelector(".cl-composer__under")).toBeNull();
    expect(container.querySelector(".cl-composer > .cl-composer__under")).toBeTruthy();
    expect(container.querySelector(".cl-composer__row .cl-composer__send")).toBeTruthy();
  });

  test("inside: one row under the text in the box, the level and the model at its start, send at its end", () => {
    const { container, onSend } = setup({ value: "hi", model: MODELS, level: LEVEL, controlsInside: true });
    const under = container.querySelector(".cl-composer__box > .cl-composer__under[data-inside]")!;
    expect(under).toBeTruthy();
    expect(container.querySelector(".cl-composer > .cl-composer__under")).toBeNull();
    expect(container.querySelector(".cl-composer__row .cl-composer__send")).toBeNull();
    const order = [...under.children].map((c) => c.className.split(" ")[0]);
    expect(order).toEqual(["cl-composer__level", "cl-composer__pill", "cl-composer__spacer", "cl-composer__send"]);
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  test("inside, while running: stop takes send's place at the row's end", () => {
    const { container } = setup({ value: "", running: true, onStop: () => undefined, controlsInside: true });
    const under = container.querySelector(".cl-composer__box > .cl-composer__under[data-inside]")!;
    expect(under.lastElementChild?.className).toContain("cl-composer__stop");
  });
});
