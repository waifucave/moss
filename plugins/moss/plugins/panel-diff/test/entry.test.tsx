// The changes on the runtime: the session's diff from the core, its base and target in the panel's header row.
import { fakeCore, settle, runtimeWith, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { afterEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { DiffEntry } from "../client/entry";
import { FILES } from "../gallery/fixtures";

afterEach(cleanup);

describe("the diff entry", () => {
  test("a change of session clears the previous files even while the next environment is offline", async () => {
    const core = fakeCore({ "session.diff": ({ id }) => {
      if (id === "second") throw new Error("Offline");
      return { base: "main", target: "working tree", targets: [], files: FILES };
    } });
    const runtime = runtimeWith({ core: () => core });
    const at = (session: string) => <TestLayer runtime={runtime}><DiffEntry props={{ session }} /></TestLayer>;
    const view = render(at("first"));
    await act(() => settle());
    expect(document.querySelector(".cl-diff-file")).not.toBeNull();
    view.rerender(at("second"));
    await act(() => settle());
    expect(document.querySelector(".cl-diff-file")).toBeNull();
    expect(document.body.textContent).toContain("Offline");
  });

  test("a comparison picked that can't be read says why over the one shown, and a mark that wasn't kept goes back and says why", async () => {
    const core = fakeCore({
      "session.diff": ({ target }) => { if (target !== undefined) throw new Error("That commit is gone."); return { base: "main", target: "working tree", targets: ["last commit"], files: FILES.map((f) => ({ ...f, mark: "m1" })) }; },
      "session.markSeen": () => { throw new Error("The session was deleted."); },
    });
    const header = document.createElement("div");
    document.body.append(header);
    render(<TestLayer runtime={runtimeWith({ core: () => core })}><DiffEntry props={{ session: "code-1", header }} /></TestLayer>);
    await act(() => settle());
    const notice = () => document.querySelector(".cl-diff__notice")?.textContent;
    expect(notice()).toBeUndefined();
    const mark = () => screen.getAllByRole("button", { name: /^Mark .+ as (?:not )?seen$/ })[0]!, was = mark().getAttribute("aria-label");
    fireEvent.click(mark());
    await act(() => settle());
    expect([mark().getAttribute("aria-label"), notice()]).toEqual([was, "The session was deleted."]);
    fireEvent.change(within(header).getByRole("combobox", { name: "Compare with" }), { target: { value: "last commit" } });
    await act(() => settle());
    expect(notice()).toBe("The changes couldn't be read: That commit is gone.");
    expect(document.querySelectorAll(".cl-diff-file").length).toBe(FILES.length);
    header.remove();
  });

  test("reads the diff, opens the first file, and asks again for another target", async () => {
    const core = fakeCore({ "session.diff": ({ target }) => ({ base: "main", target: target ?? "working tree", targets: ["last commit"], files: target ? FILES.slice(0, 1) : FILES }) });
    const header = document.createElement("div");
    document.body.append(header);
    render(
      <TestLayer runtime={runtimeWith({ core: () => core })}>
        <DiffEntry props={{ session: "code-1", header }} />
      </TestLayer>,
    );
    await act(() => settle());
    expect(within(header).getByLabelText("Comparing main with working tree")).toBeTruthy();
    // The list of files in the head: a pick opens that one, beside what is open.
    const other = FILES.filter((f) => (f.hunks?.length ?? 0) > 0)[1]!.path;
    fireEvent.click(within(header).getByRole("button", { name: "Changed files" }));
    expect(within(header).getAllByRole("menuitem")).toHaveLength(FILES.length);
    fireEvent.click(within(header).getAllByRole("menuitem").find((i) => i.dataset.menuItem === other)!);
    expect([...document.querySelectorAll<HTMLElement>(".cl-diff-file[data-open]")].map((e) => e.dataset.path)).toEqual([FILES[0]!.path, other]);
    fireEvent.change(within(header).getByRole("combobox", { name: "Compare with" }), { target: { value: "last commit" } });
    await act(() => settle());
    expect(core.calls.filter((c) => c.method === "session.diff").map((c) => c.params)).toEqual([{ id: "code-1" }, { id: "code-1", target: "last commit" }]);
    expect(within(header).getByLabelText("Comparing main with last commit")).toBeTruthy();
    fireEvent.click(within(header).getByRole("button", { name: "Layout" }));
    fireEvent.click(within(header).getByRole("menuitemradio", { name: "Split" }));
    expect(document.querySelector(".cl-diff-file__body")!.getAttribute("data-layout")).toBe("split");
    expect(screen.getAllByText(FILES[0]!.path.split("/").pop()!).length).toBeGreaterThan(0);
    header.remove();
  });

  test("asked for from the transcript, it opens at those files or at the one pressed, in the comparison it opens with, and says it shows the session's changes", async () => {
    const seen: string[] = [];
    const was = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) { seen.push(this.dataset.path ?? ""); };
    try {
      const core = fakeCore({ "session.diff": ({ target }) => ({ base: "main", target: target ?? "working tree", targets: ["last commit"], files: FILES }) });
      const header = document.createElement("div");
      document.body.append(header);
      const runtime = runtimeWith({ core: () => core });
      const view = (openChanges?: { files: string[]; file?: string; n: number }) => <TestLayer runtime={runtime}><DiffEntry props={{ session: "code-1", header, ...(openChanges ? { openChanges } : {}) }} /></TestLayer>;
      const open = () => [...document.querySelectorAll<HTMLElement>(".cl-diff-file[data-open]")].map((e) => e.dataset.path);
      const [first, second] = FILES.filter((f) => (f.hunks?.length ?? 0) > 0).map((f) => f.path) as [string, string];
      const { rerender } = render(view());
      await act(() => settle());
      expect(within(header).getByTitle("Everything this session changed so far, not one turn alone")).toBeTruthy();
      expect(seen).toEqual([]);
      fireEvent.change(within(header).getByRole("combobox", { name: "Compare with" }), { target: { value: "last commit" } });
      await act(() => settle());
      rerender(view({ files: [second, first, "src/undone.ts"], n: 1 }));
      await act(() => settle());
      expect(open()).toEqual([first, second]);
      expect(seen).toEqual([first]);
      expect(screen.getByRole("status").textContent).toBe("undone.ts isn't among this session's changes");
      expect(core.calls.filter((c) => c.method === "session.diff").at(-1)!.params).toEqual({ id: "code-1" });
      rerender(view({ files: [second, first], file: second, n: 2 }));
      await act(() => settle());
      expect(open()).toEqual([second]);
      expect(seen).toEqual([first, second]);
      expect(screen.queryByRole("status")).toBeNull();
      header.remove();
    } finally {
      HTMLElement.prototype.scrollIntoView = was;
    }
  });

  const MADE = [
    { call: "c1", path: "src/a.ts", added: 1, removed: 1 }, { call: "c1", path: "src/b.ts", added: 1, removed: 0, change: "added" as const },
    { call: "c2", path: "src/a.ts", added: 2, removed: 0 }, { call: "c2", path: "src/lost.ts", added: 3, removed: 3 },
  ];
  const line = (kind: "add" | "del" | "context", text: string, n?: number) => ({ kind, text, ...(n === undefined ? {} : { new: n }) });
  const KEPT = [
    { call: "c1", path: "src/a.ts", hunks: [{ header: "@@ -4,1 +4,1 @@", lines: [line("del", "first was"), line("add", "first is", 4)] }] },
    { call: "c1", path: "src/b.ts", hunks: [{ header: "@@ -0,0 +1,1 @@", lines: [line("add", "all new", 1)] }] },
    { call: "c2", path: "src/a.ts", hunks: [{ header: "", lines: [line("add", "second one")] }] },
  ];

  test("asked with the edits, it shows that turn alone: each file once with what every edit changed, what isn't kept said; the session's is a press away", async () => {
    const core = fakeCore({ "session.diff": () => ({ base: "main", target: "working tree", targets: [], files: FILES }), "session.turnChanges": () => ({ edits: KEPT, dropped: true }) });
    const header = document.createElement("div");
    document.body.append(header);
    render(<TestLayer runtime={runtimeWith({ core: () => core })}><DiffEntry props={{ session: "code-1", header, openChanges: { files: MADE.map((m) => m.path), made: MADE, n: 1 } }} /></TestLayer>);
    await act(() => settle());
    expect(core.calls.filter((c) => c.method === "session.turnChanges").map((c) => c.params)).toEqual([{ id: "code-1", calls: ["c1", "c2"] }]);
    // The head's title says what is shown, and nothing of a comparison stands beside it.
    expect(within(header).getByRole("button", { name: "This turn" })).toBeTruthy();
    expect(header.querySelector(".cl-diff-title")).toBeNull();
    const rows = () => [...document.querySelectorAll<HTMLElement>(".cl-diff-file")];
    expect(rows().map((r) => [r.dataset.path, r.dataset.status, r.dataset.open !== undefined, r.querySelector(".cl-diff-file__note")?.textContent])).toEqual([
      ["src/a.ts", "modified", true, undefined], ["src/b.ts", "added", true, undefined], ["src/lost.ts", "modified", true, "Lines not kept"],
    ]);
    expect(rows()[0]!.querySelector(".cl-diff-file__added")!.textContent).toBe("+3");
    expect([...rows()[0]!.querySelectorAll(".cl-diff-line__text")].map((e) => e.textContent)).toEqual(["first was", "first is", "second one"]);
    expect(rows()[0]!.querySelectorAll(".cl-diff-part")).toHaveLength(1);
    expect(screen.getByText("The oldest changes of this session are no longer kept.")).toBeTruthy();
    const pick = (from: string, to: string) => {
      fireEvent.click(within(header).getByRole("button", { name: from }));
      expect(within(header).getByRole("menuitemradio", { name: from }).getAttribute("aria-checked")).toBe("true");
      fireEvent.click(within(header).getByRole("menuitemradio", { name: to }));
    };
    pick("This turn", "Session");
    expect(header.querySelector(".cl-diff-title")!.textContent).toContain("main");
    expect(rows()).toHaveLength(FILES.length);
    pick("Session", "This turn");
    expect(rows()).toHaveLength(3);
    header.remove();
  });

  test("where nothing of that turn is kept (an older conversation, an older environment) it is the session's changes at those files, as before", async () => {
    for (const answer of [() => ({ edits: [], dropped: false }), () => { throw new Error("no such method"); }]) {
      const core = fakeCore({ "session.diff": () => ({ base: "main", target: "working tree", targets: [], files: FILES }), "session.turnChanges": answer });
      const header = document.createElement("div");
      document.body.append(header);
      const file = FILES.find((f) => (f.hunks?.length ?? 0) > 0)!.path;
      render(<TestLayer runtime={runtimeWith({ core: () => core })}><DiffEntry props={{ session: "code-1", header, openChanges: { files: [file], made: [{ call: "c1", path: file, added: 1, removed: 0 }], n: 1 } }} /></TestLayer>);
      await act(() => settle());
      expect(header.querySelector(".cl-diff-title")!.textContent).toContain("main");
      expect(within(header).queryByRole("button", { name: "This turn" })).toBeNull();
      expect([...document.querySelectorAll<HTMLElement>(".cl-diff-file[data-open]")].map((e) => e.dataset.path)).toEqual([file]);
      cleanup();
      header.remove();
    }
  });

  test("a refusal shows why; an empty list shows the core's notice and No changes", async () => {
    const refusing = fakeCore({ "session.diff": () => { throw new Error("no session code-1"); } });
    render(
      <TestLayer runtime={runtimeWith({ core: () => refusing })}>
        <DiffEntry props={{ session: "code-1" }} />
      </TestLayer>,
    );
    await act(() => settle());
    expect(screen.getByRole("status").textContent).toBe("The changes couldn't be read: no session code-1");
    cleanup();
    const empty = fakeCore({ "session.diff": () => ({ base: "", target: "working tree", targets: [], files: [], notice: "This folder isn't a git repository, so there are no changes to compare." }) });
    render(
      <TestLayer runtime={runtimeWith({ core: () => empty })}>
        <DiffEntry props={{ session: "code-1" }} />
      </TestLayer>,
    );
    await act(() => settle());
    expect(screen.getByText("This folder isn't a git repository, so there are no changes to compare.")).toBeTruthy();
    expect(screen.getByText("No changes")).toBeTruthy();
  });

  test("a plugin whose call the core refuses (no capability for the session's diff) shows why, and no list", async () => {
    const core = fakeCore({ "session.diff": () => { throw new Error("session.diff needs the conversation.read capability"); } });
    render(
      <TestLayer runtime={runtimeWith({ core: () => core })}>
        <DiffEntry props={{ session: "code-1" }} />
      </TestLayer>,
    );
    await act(() => settle());
    expect(screen.getByRole("status").textContent).toContain("needs the conversation.read capability");
  });

  test("a read that takes its time says so after a moment, and the changes take its place", async () => {
    let give: (v: unknown) => void = () => undefined;
    const core = fakeCore({ "session.diff": () => new Promise((r) => { give = r; }) });
    render(
      <TestLayer runtime={runtimeWith({ core: () => core })}>
        <DiffEntry props={{ session: "code-1" }} />
      </TestLayer>,
    );
    await act(() => settle());
    expect(screen.queryByText("Reading the changes")).toBeNull();
    expect(await screen.findByText("Reading the changes", undefined, { timeout: 2_000 })).toBeTruthy();
    await act(async () => { give({ base: "main", target: "", targets: [], files: [] }); await settle(); });
    expect(screen.queryByText("Reading the changes")).toBeNull();
    expect(screen.getByText("No changes")).toBeTruthy();
  });

  test("a read that ran out of time is asked for once more; after that it says so in plain words", async () => {
    let asked = 0;
    const core = fakeCore({ "session.diff": () => { asked++; throw new Error("session.diff took longer than 30000 ms"); } });
    render(
      <TestLayer runtime={runtimeWith({ core: () => core })}>
        <DiffEntry props={{ session: "code-1" }} />
      </TestLayer>,
    );
    await act(() => settle());
    expect(asked).toBe(2);
    expect(screen.getByRole("status").textContent).toBe("The changes couldn't be read: it took too long");
  });
});
