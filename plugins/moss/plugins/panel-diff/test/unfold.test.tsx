// The lines between the changes, a file marked as seen, another base, and a file opened from its row.
import { DiffPanel } from "../client/DiffPanel";
import { fakeApi, fakeCore, runtimeWith, settle, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import type { SessionView } from "@waifucave/moss-plugin-sdk";
import { afterEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { DiffEntry } from "../client/entry";
import { gapsOf } from "../client/gaps";
import type { DiffFile } from "../client/types";

afterEach(cleanup);

const context = (from: number, shift = 0) => [0, 1, 2].map((i) => ({ kind: "context" as const, old: from + i + shift, new: from + i, text: `line ${from + i}` }));
const FILE: DiffFile = {
  path: "src/a.ts", status: "modified", added: 2, removed: 1, mark: "m1",
  hunks: [
    { header: "@@ -8,7 +8,8 @@ fn", lines: [...context(8), { kind: "del", old: 11, text: "old" }, { kind: "add", new: 11, text: "new" }, { kind: "add", new: 12, text: "more" }, ...context(13, -1)] },
    { header: "@@ -30,0 +32 @@", lines: [{ kind: "add", new: 32, text: "last" }, ...context(33, -1)] },
  ],
};
const DIFF = { base: "main", bases: ["main", "fix"], target: "working tree", targets: ["working tree", "last commit"], files: [FILE] };

async function mount(o: { files?: DiffFile[]; onOpenFile?: (p: string) => void } = {}) {
  const core = fakeCore({
    "session.diff": ({ base }) => ({ ...DIFF, ...(o.files ? { files: o.files } : {}), base: base ?? "main" }),
    "session.diffLines": ({ from, to }) => ({ lines: Array.from({ length: Math.min(to, 40) - from + 1 }, (_, i) => `line ${from + i}`), total: 40 }),
    "session.markSeen": () => ({ ok: true }),
  });
  let say: ((v: SessionView) => void) | undefined;
  const api = fakeApi({ sessions: { watch: (fn: (v: SessionView) => void) => { say = fn; return () => undefined; } } as never });
  const header = document.createElement("div");
  document.body.append(header);
  render(<TestLayer runtime={runtimeWith({ core: () => core, api: () => api })}><DiffEntry props={{ session: "code-1", header, ...(o.onOpenFile ? { onOpenFile: o.onOpenFile } : {}) }} /></TestLayer>);
  await act(() => settle());
  return { core, header, say: async (v: Partial<SessionView>) => { act(() => say!({ id: "code-1", ...v } as SessionView)); await act(() => settle()); } };
}

describe("the changes panel", () => {
  test("knows what each place leaves out, and how the old numbers run beside the new", () => {
    expect(gapsOf(FILE)).toEqual([{ from: 1, to: 7, shift: 0 }, { from: 16, to: 31, shift: -1 }, { from: 33, shift: -2 }]);
    expect(gapsOf({ ...FILE, status: "added" })).toEqual([]);
  });

  test("a press unfolds the lines before a change, and after the last one to the file's end", async () => {
    const { core } = await mount();
    fireEvent.click(screen.getByRole("button", { name: "7 unchanged lines" }));
    await act(() => settle());
    const lines = () => [...document.querySelectorAll(".cl-diff-line__text")].map((e) => e.textContent);
    expect(lines()).toContain("line 1");
    expect(screen.queryByRole("button", { name: "7 unchanged lines" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show the rest of the file" }));
    await act(() => settle());
    expect(lines()).toContain("line 40");
    expect(screen.queryByRole("button", { name: "Show the rest of the file" })).toBeNull();
    expect(core.calls.filter((c) => c.method === "session.diffLines").map((c) => c.params)).toEqual([{ id: "code-1", path: "src/a.ts", from: 1, to: 7 }, { id: "code-1", path: "src/a.ts", from: 33, to: 1032 }]);
  });

  test("a file is marked as seen, which folds it, and that can be taken back", async () => {
    const { core } = await mount();
    fireEvent.click(screen.getByRole("button", { name: "Mark src/a.ts as seen" }));
    await act(() => settle());
    const row = screen.getByRole("button", { name: "Mark src/a.ts as not seen" });
    expect(row.getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByText("new")).toBeNull();
    fireEvent.click(row);
    await act(() => settle());
    expect(core.calls.filter((c) => c.method === "session.markSeen").map((c) => c.params)).toEqual([true, false].map((seen) => ({ id: "code-1", path: "src/a.ts", mark: "m1", seen })));
  });

  test("a changed line wears its language's colours with its words as they came; one that holds a hidden character shows that instead", async () => {
    const line = (text: string) => ({ kind: "add" as const, new: 1, text });
    const file = { path: "src/a.ts", status: "modified" as const, added: 2, removed: 0, hunks: [{ header: "@@ -1 +1 @@", lines: [line('const a = "b"; // why'), line("const b\u200B = 1")] }] };
    render(<DiffPanel files={[file]} layout="unified" initialOpen={["src/a.ts"]} />);
    const [one, two] = [...document.querySelectorAll(".cl-diff-line__text")];
    expect([one!.textContent, [...one!.querySelectorAll("[data-code]")].map((e) => e.getAttribute("data-code"))]).toEqual(['const a = "b"; // why', ["keyword", "string", "comment"]]);
    expect([two!.querySelector("[data-code]"), two!.querySelector(".cl-diff-hidden") !== null]).toEqual([null, true]);
    // Nothing taken away is no number.
    expect([document.querySelector(".cl-diff-file__added")!.textContent, document.querySelector(".cl-diff-file__removed")]).toEqual(["+2", null]);
  });

  test("another base is asked for by its name; the changes are read again when the session's row says they moved", async () => {
    const { core, header, say } = await mount();
    fireEvent.change(within(header).getByRole("combobox", { name: "Base" }), { target: { value: "fix" } });
    await act(() => settle());
    expect(within(header).getByLabelText("Comparing fix with working tree")).toBeTruthy();
    await say({ added: 3 });
    await say({ added: 3 });
    await say({ id: "other", added: 9 });
    expect(core.calls.filter((c) => c.method === "session.diff").map((c) => c.params)).toEqual([{ id: "code-1" }, { id: "code-1", base: "fix" }, { id: "code-1", base: "fix" }]);
  });

  test("a file opens from its row; a deleted one has nothing to open", async () => {
    const opened: string[] = [];
    await mount({ files: [FILE, { path: "gone.ts", status: "deleted", added: 0, removed: 1, mark: "m2" }], onOpenFile: (p) => opened.push(p) });
    fireEvent.click(screen.getByRole("button", { name: "Open src/a.ts" }));
    expect(opened).toEqual(["src/a.ts"]);
    expect(screen.queryByRole("button", { name: "Open gone.ts" })).toBeNull();
    // Its row keeps the arrow's room, so its numbers stand under the others'.
    expect(document.querySelector('[data-status="deleted"] .cl-diff-file__room')).not.toBeNull();
    expect(document.querySelectorAll(".cl-diff-file__room")).toHaveLength(1);
  });
});
