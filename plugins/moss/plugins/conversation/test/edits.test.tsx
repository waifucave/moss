// The files a coding session's steps changed: added up per file, in the row's words and numbers, and in the box under the steps.
import { settle, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { afterEach, describe, expect, mock, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { ConversationView, type ConversationViewProps } from "../client/ConversationView";
import { barLength, countsOf, editedFiles, editVerb, fileIcon, namesOf, nameParts, readEdits } from "../client/edits";
import { BOX_FILES } from "../client/messages/EditsBox";
import { project } from "../client/project";
import { buildTimeline, withEdits } from "../client/timeline";
import { toolSentence } from "../client/tool-phrases";
import type { FileEdit, MadeEdit, ToolCall } from "../client/types";
import { BOT, DEVICE, FORMAT, NOW, at, bot, note, thinking, tool, user } from "../gallery/fixtures";
import { mockRuntime } from "../gallery/mock-runtime";

afterEach(cleanup);

const call = (edits: FileEdit[], more: Partial<ToolCall> = {}): ToolCall => ({ callId: "c", name: "Edit", status: "succeeded", edits, ...more });

describe("the files the steps changed", () => {
  test("one entry per file with all its edits, a script's own calls too; new stays new, gone is gone, uncounted has no numbers", () => {
    const files = editedFiles([
      call([{ path: "a.ts", added: 2, removed: 1 }]),
      call([{ path: "new.ts", added: 5, removed: 0, change: "added" }, { path: "big.json", added: 1, removed: 1 }]),
      call([], { name: "exec", children: [call([{ path: "a.ts", added: 1, removed: 0 }, { path: "new.ts", added: 1, removed: 2 }])] }),
      call([{ path: "big.json" }, { path: "old.ts", added: 0, removed: 9, change: "deleted" }]),
    ]);
    expect(files).toEqual([
      { path: "a.ts", added: 3, removed: 1 },
      { path: "new.ts", added: 6, removed: 2, change: "added" },
      { path: "big.json" },
      { path: "old.ts", added: 0, removed: 9, change: "deleted" },
    ]);
    expect(countsOf(files)).toEqual({ added: 9, removed: 12 });
  });

  test("the words of the row: a kind of step by its files, whatever tool made them; all new, all gone; one by its name", () => {
    const four = [call([{ path: "a.ts", added: 1, removed: 0 }]), call([{ path: "a.ts", added: 1, removed: 0 }, { path: "b.ts", added: 1, removed: 0 }], { name: "Editing files" }), call([{ path: "c.ts", added: 1, removed: 0, change: "added" }], { name: "Write" })];
    const ran: ToolCall = { callId: "r", name: "Bash", status: "succeeded" };
    expect(toolSentence([...four, ran])).toBe("Edited 3 files and ran a command");
    expect(toolSentence([ran, call([{ path: "x/a.ts", added: 3, removed: 0, change: "added" }], { name: "Write" })])).toBe("Ran a command and created a file");
    expect(toolSentence([call([{ path: "x/a.ts", added: 0, removed: 3, change: "deleted" }])])).toBe("Deleted a.ts");
    expect(toolSentence([call([{ path: "x/a.ts" }], { status: "running", edits: undefined, detail: "x/a.ts" })])).toBe("Editing a.ts");
    expect(editVerb([{ path: "a", added: 0, removed: 0, change: "renamed" }])).toBe("renamed");
  });

  test("names, icons and bars: the folder where two share a name; a long name in two parts; a dot for a line, never longer than its room", () => {
    expect(namesOf([{ path: "panel/client/index.tsx" }, { path: "shell/client/index.tsx" }, { path: "docs/words.md" }])).toEqual(["panel/client/index.tsx", "shell/client/index.tsx", "words.md"]);
    const long = "ConversationListWithEveryEnvironmentTogether.swift";
    expect(nameParts(long).head + nameParts(long).tail).toBe(long);
    expect(nameParts(long).tail.endsWith(".swift")).toBe(true);
    expect(nameParts("words-in-every-language.json").tail.endsWith("language.json")).toBe(true);
    expect(nameParts("cart.ts")).toEqual({ head: "cart.ts", tail: "" });
    expect(["a.tsx", "a.css", "a.png", "a.md", "a.yml", "Makefile"].map(fileIcon)).toEqual(["code", "file-style", "image", "file-text", "file-config", "file"]);
    expect([0, 1, 4, 100, 5_000].map(barLength)).toEqual([0, 4, 6, 30, 32]);
  });

  test("an event's edits are read entry by entry; the same call's later result counts", () => {
    expect(readEdits([{ path: "a.ts", added: 1, removed: 2 }, { path: "" }, null, { path: "b.ts", added: 1 }, { path: "c.ts", added: 0, removed: 1, change: "gone" }])).toEqual([{ path: "a.ts", added: 1, removed: 2 }, { path: "b.ts" }, { path: "c.ts", added: 0, removed: 1 }]);
    expect(readEdits("x")).toBeUndefined();
    const result = (edits?: unknown) => ({ type: "tool_result", ts: NOW, callId: "c", output: "", ...(edits === undefined ? {} : { edits }) });
    const { items } = project([{ type: "tool_call", ts: NOW, callId: "c", name: "Write a.ts", argsJson: "{}" }, result([{ path: "a.ts", added: 9, removed: 0, change: "added" }]), result([{ path: "a.ts", added: 1, removed: 0 }])]);
    expect(items.map((i) => (i.kind === "tool" ? i.call.edits : i.kind))).toEqual([[{ path: "a.ts", added: 1, removed: 0 }]]);
  });
});

describe("where the box stands", () => {
  const step = (m: number, path?: string) => tool(at(0, 9, m), path === undefined ? { name: "Read", detail: "x.ts" } : { name: "Edit", edits: [{ path, added: 1, removed: 0 }] });
  const kinds = (units: ReturnType<typeof withEdits>) => units.filter((u) => u.type !== "day").map((u) => (u.type === "edits" ? u.files.map((f) => f.path).join("+") : u.type === "message" ? u.item.kind : u.type));

  test("one per stretch of steps, after its last step or thought and before the words; none for a stretch that changed nothing", () => {
    const items = [user(at(0, 9, 0), "go"), step(1, "a.ts"), thinking(at(0, 9, 2), { text: "hm" }), step(3, "b.ts"), step(3), note(at(0, 9, 4), "a note"), bot(at(0, 9, 5), "Now the tests."), step(6), bot(at(0, 9, 7), "Done.")];
    expect(kinds(withEdits(buildTimeline(items, NOW, FORMAT), false))).toEqual(["user", "tools", "thinking", "tools", "a.ts+b.ts", "note", "bot", "tools", "bot"]);
  });

  test("the stretch still going has none, so nothing moves under the reader; it comes with the next words, or with the turn's end", () => {
    const items = [user(at(0, 9, 0), "go"), step(1, "a.ts"), step(2)];
    expect(kinds(withEdits(buildTimeline(items, NOW, FORMAT), true))).toEqual(["user", "tools"]);
    expect(kinds(withEdits(buildTimeline(items, NOW, FORMAT), false))).toEqual(["user", "tools", "a.ts"]);
    const spoken = [...items, bot(at(0, 9, 3), "I ch", { streaming: true })];
    expect(kinds(withEdits(buildTimeline(spoken, NOW, FORMAT), true))).toEqual(["user", "tools", "a.ts", "bot"]);
  });
});

describe("the box", () => {
  const FILES: FileEdit[] = Array.from({ length: BOX_FILES + 3 }, (_, i) => ({ path: `src/file-${i}.ts`, added: i + 1, removed: i }));
  const items = (files: FileEdit[]) => [user(at(0, 9, 0), "go"), tool(at(0, 9, 1), { name: "Edit", edits: files }), bot(at(0, 9, 2), "Done.")];
  const draw = async (props: Partial<ConversationViewProps> & Pick<ConversationViewProps, "items">) => {
    const r = render(<TestLayer runtime={mockRuntime({})}><ConversationView bot={BOT} now={NOW} device={DEVICE} format={FORMAT} {...props} /></TestLayer>);
    await act(() => settle());
    return r;
  };

  test("its head and the row say the same; a press opens the changes at these files, one on a file at that one; the rest unfold", async () => {
    const onOpenChanges = mock((_files: readonly string[], _file?: string, _made?: readonly MadeEdit[]) => undefined);
    const { container } = await draw({ items: items(FILES), showEdits: true, onOpenChanges });
    const box = screen.getByRole("region", { name: "Edited 9 files" });
    expect(box.querySelector(".cl-conv-edits__top")!.textContent).toBe("Edited 9 files+45−36View changes");
    expect(container.querySelector(".cl-conv-tools__summary")!.textContent).toBe("Edited 9 files+45−36");
    const paths = FILES.map((f) => f.path);
    fireEvent.click(within(box).getByRole("button", { name: "View changes" }));
    fireEvent.click(within(box).getByRole("button", { name: "src/file-2.ts, 3 lines added, 2 removed" }));
    expect(onOpenChanges.mock.calls.map(([files, file]) => [files, file])).toEqual([[paths, undefined], [paths, "src/file-2.ts"]]);
    // With the edits one by one, by the calls that made them.
    for (const [, , made] of onOpenChanges.mock.calls) expect(made!.map(({ call, ...e }) => [typeof call, e])).toEqual(FILES.map((f) => ["string", f]));
    expect(box.querySelectorAll("li")).toHaveLength(BOX_FILES + 1);
    fireEvent.click(within(box).getByRole("button", { name: "Show 3 more" }));
    expect([...box.querySelectorAll(".cl-conv-edits__name")].map((e) => e.textContent)).toEqual(paths.map((p) => p.slice(4)));
    expect(within(box).queryByRole("button", { name: /^Show/ })).toBeNull();
  });

  test("a new, a deleted and an uncounted file say so, each with its whole path to hover", async () => {
    await draw({ items: items([{ path: "src/new.ts", added: 4, removed: 0, change: "added" }, { path: "src/old.ts", added: 0, removed: 7, change: "deleted" }, { path: "data/all.json" }]), showEdits: true });
    const rows = [...document.querySelectorAll<HTMLElement>(".cl-conv-edits__file")];
    expect(rows.map((r) => [r.title, r.textContent, r.querySelectorAll(".cl-conv-edits__bars > span").length])).toEqual([
      ["src/new.ts", "new.tsNew", 1], ["src/old.ts", "old.tsDeleted", 1], ["data/all.json", "all.jsonNot counted", 0],
    ]);
    // With nowhere to open the changes, it offers no press.
    expect(document.querySelector(".cl-conv-edits button")).toBeNull();
  });

  test("a bot's conversation has no box", async () => {
    await draw({ items: items(FILES) });
    expect(document.querySelector(".cl-conv-edits")).toBeNull();
  });
});
