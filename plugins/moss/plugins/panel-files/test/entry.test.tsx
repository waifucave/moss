// The files on the runtime: the session's folder and nothing outside it, through the plugin API's `files`.
import { fakeApi, fakeFiles, settle, runtimeWith, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import type { FileStat, SessionView } from "@waifucave/moss-plugin-sdk";
import { afterEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { FilesEntry, inside } from "../client/entry";
import { LISTING, OPEN_FILE, ROOT } from "../gallery/fixtures";

afterEach(cleanup);

const CODE: SessionView = { id: "code-1", kind: "coding", computer: "Studio", root: ROOT, status: "idle", startedAt: 0, updatedAt: 0 };
const stat = (path: string, type: FileStat["type"]): FileStat => ({ path, type, size: 1, modifiedAt: 0, executable: false });

describe("the files entry", () => {
  test("a file which cannot be read replaces the previous file with an explanation and can be reopened", async () => {
    let away = true;
    const api = fakeApi({
      sessions: { list: async () => [CODE], watch: () => () => undefined, history: async () => ({ events: [], hasMore: false }), follow: () => () => undefined, get: async () => CODE },
      files: fakeFiles({ list: async () => LISTING[ROOT]!.map((e) => stat(e.path, e.type)), readText: async (p) => {
        if (p.endsWith("README.md")) return "old file";
        if (away) throw new Error("Offline");
        return "new file";
      } }),
    });
    render(<TestLayer runtime={runtimeWith({ api: () => api })}><FilesEntry props={{ session: CODE.id }} /></TestLayer>);
    await act(() => settle());
    for (const name of ["README.md", "package.json"]) {
      fireEvent.click(screen.getByRole("treeitem", { name }));
      await act(() => settle());
    }
    expect(document.body.textContent).not.toContain("old file");
    expect(screen.getByRole("status").textContent).toContain("couldn’t be read");
    away = false;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await act(() => settle());
    expect(document.body.textContent).toContain("new file");
  });

  test("a folder that can't be listed says so instead of loading for ever, and lists once it can", async () => {
    let away = true;
    const api = fakeApi({
      sessions: { list: async () => [CODE], watch: () => () => undefined, history: async () => ({ events: [], hasMore: false }), follow: () => () => undefined, get: async () => CODE },
      files: fakeFiles({ list: async (p) => { if (p !== ROOT && away) throw new Error("Permission denied"); return p === ROOT ? LISTING[ROOT]!.map((e) => stat(e.path, e.type)) : [stat(`${ROOT}/docs/moss-spec.md`, "file")]; } }),
    });
    render(<TestLayer runtime={runtimeWith({ api: () => api })}><FilesEntry props={{ session: CODE.id }} /></TestLayer>);
    await act(() => settle());
    const docs = () => screen.getByRole("treeitem", { name: "docs" });
    fireEvent.click(docs());
    await act(() => settle());
    expect(document.body.textContent).toContain("This folder couldn’t be read.");
    expect(document.body.textContent).not.toContain("Listing…");
    away = false;
    fireEvent.click(docs());
    fireEvent.click(docs());
    await act(() => settle());
    expect(screen.getByRole("treeitem", { name: "moss-spec.md" })).toBeTruthy();
    expect(document.body.textContent).not.toContain("couldn’t be read");
  });

  test("a search inside files that fails says it didn't run, not that nothing was found", async () => {
    const api = fakeApi({
      sessions: { list: async () => [CODE], watch: () => () => undefined, history: async () => ({ events: [], hasMore: false }), follow: () => () => undefined, get: async () => CODE },
      files: fakeFiles({ list: async () => LISTING[ROOT]!.map((e) => stat(e.path, e.type)), grep: async () => { throw new Error("Studio can't be reached"); } }),
    });
    render(<TestLayer runtime={runtimeWith({ api: () => api })}><FilesEntry props={{ session: CODE.id }} /></TestLayer>);
    await act(() => settle());
    const filter = screen.getByRole("searchbox", { name: "Filter files" });
    fireEvent.change(filter, { target: { value: "?spec" } });
    fireEvent.keyDown(filter, { key: "Enter" });
    await act(() => settle());
    expect(document.body.textContent).toContain("The search didn’t run.");
    expect(document.body.textContent).not.toContain("Nothing inside these files");
  });

  test("the last file selected wins over a slow read, and is read from disk again when the panel returns", async () => {
    const first = Promise.withResolvers<string>();
    let path = "", text = "second";
    const api = fakeApi({
      sessions: { list: async () => [CODE], watch: () => () => undefined, history: async () => ({ events: [], hasMore: false }), follow: () => () => undefined, get: async () => CODE },
      files: fakeFiles({ list: async () => LISTING[ROOT]!.map((e) => stat(e.path, e.type)), readText: async (p) => p.endsWith("README.md") ? first.promise : text }),
    });
    const draw = () => render(<TestLayer runtime={runtimeWith({ api: () => api })}>
      <FilesEntry props={{ session: CODE.id, onSelectedFile: (p) => { path = p; }, ...(path ? { openFile: { path, n: 0 } } : {}) }} />
    </TestLayer>);
    const view = draw();
    await act(() => settle());
    fireEvent.click(screen.getByRole("treeitem", { name: "README.md" }));
    fireEvent.click(screen.getByRole("treeitem", { name: "package.json" }));
    await act(() => settle());
    await act(async () => { first.resolve("first"); await settle(); });
    expect(path).toBe(`${ROOT}/package.json`);
    expect(screen.getByLabelText(`Contents of ${path}`).textContent).toContain("second");
    view.unmount();
    text = "edited elsewhere";
    draw(); await act(() => settle());
    expect(screen.getByLabelText(`Contents of ${path}`).textContent).toContain("edited elsewhere");
  });

  test("watches the folder: a change lists the folders it touched and reads the open file again; a resync lists all", async () => {
    const listed: string[] = [];
    let fire: ((e: { type: "changed"; paths: string[] } | { type: "resync" }) => void) | undefined;
    let stopped = false;
    const api = fakeApi({
      sessions: { list: async () => [], watch: () => () => undefined, history: async () => ({ events: [], hasMore: false }), follow: () => () => undefined,  get: async () => CODE },
      files: fakeFiles({
        list: async (path) => {
          listed.push(path);
          return (LISTING[path] ?? []).map((e) => stat(e.path, e.type));
        },
        readText: async () => "v2",
        grep: async () => ({ matches: [], truncated: false }),
        watch: async (_path, fn) => {
          fire = fn;
          return () => void (stopped = true);
        },
      }),
    });
    const { unmount } = render(
      <TestLayer runtime={runtimeWith({ api: () => api })}>
        <FilesEntry props={{ session: "code-1" }} />
      </TestLayer>,
    );
    await act(() => settle());
    fireEvent.click(screen.getByRole("treeitem", { name: "docs" }));
    fireEvent.click(screen.getByRole("treeitem", { name: "README.md" }));
    await act(() => settle());
    listed.length = 0;
    act(() => fire!({ type: "changed", paths: [`${ROOT}/docs/new.md`, `${ROOT}/README.md`, "home/Studio/elsewhere/x"] }));
    await act(() => settle());
    expect(listed.sort()).toEqual([ROOT, `${ROOT}/docs`].sort());
    expect(screen.getByLabelText(`Contents of ${ROOT}/README.md`).textContent).toContain("v2");
    listed.length = 0;
    act(() => fire!({ type: "resync" }));
    await act(() => settle());
    expect(listed.sort()).toEqual([ROOT, `${ROOT}/docs`].sort());
    unmount();
    expect(stopped).toBe(true);
  });

  test("`inside` keeps to the folder", () => {
    expect(inside("home/S/a", "home/S/a")).toBe(true);
    expect(inside("home/S/a", "home/S/a/b")).toBe(true);
    expect(inside("home/S/a", "home/S/ab")).toBe(false);
    expect(inside("home/S/a/", "home/S/a/b")).toBe(true);
  });

  test("lists the folder as it opens, reads a file, searches inside files, and never reaches outside", async () => {
    const listed: string[] = [];
    const read: string[] = [];
    const api = fakeApi({
      sessions: { list: async () => [], watch: () => () => undefined, history: async () => ({ events: [], hasMore: false }), follow: () => () => undefined,  get: async () => CODE },
      files: fakeFiles({
        list: async (path) => {
          listed.push(path);
          // A listing that strays outside the folder is cut back to it.
          return [...(LISTING[path] ?? []).map((e) => stat(e.path, e.type)), stat("home/Studio/secret.txt", "file")];
        },
        readText: async (path) => {
          read.push(path);
          return path === OPEN_FILE.path ? OPEN_FILE.text : "# README";
        },
        grep: async () => ({ matches: [{ path: `${ROOT}/docs/moss-spec.md`, line: 12, text: "  the panel host" }, { path: "home/Studio/other/x.md", line: 1, text: "outside" }], truncated: false }),
      }),
    });
    const header = document.createElement("div");
    document.body.append(header);
    render(
      <TestLayer runtime={runtimeWith({ api: () => api })}>
        <FilesEntry props={{ session: "code-1", header }} />
      </TestLayer>,
    );
    await act(() => settle());
    expect(within(header).getByLabelText("Files in moss, on Studio")).toBeTruthy();
    expect(listed).toEqual([ROOT]);
    expect(screen.queryByRole("treeitem", { name: "secret.txt" })).toBeNull();
    fireEvent.click(screen.getByRole("treeitem", { name: "docs" }));
    await act(() => settle());
    expect(listed).toEqual([ROOT, `${ROOT}/docs`]);
    fireEvent.click(screen.getByRole("treeitem", { name: "README.md" }));
    await act(() => settle());
    expect(read).toEqual([`${ROOT}/README.md`]);
    expect(screen.getByLabelText(`Contents of ${ROOT}/README.md`).textContent).toContain("# README");
    const filter = screen.getByRole("searchbox", { name: "Filter files" });
    fireEvent.change(filter, { target: { value: "?panel host" } });
    fireEvent.keyDown(filter, { key: "Enter" });
    await act(() => settle());
    const matches = screen.getByRole("list", { name: "Inside files: panel host" });
    expect(within(matches).getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual(["docs/moss-spec.md, line 12"]);
    fireEvent.click(within(matches).getByRole("button"));
    await act(() => settle());
    expect(read).toEqual([`${ROOT}/README.md`, `${ROOT}/docs/moss-spec.md`]);
    header.remove();
  });
});

describe("the files tab's title", () => {
  test("the open file's name; before one is open, the panel's own", async () => {
    const { Spot } = await import("@waifucave/moss-plugin-sdk/ui");
    const { catalogSpot } = await import("@waifucave/moss-plugin-sdk/ui/testing");
    const api = fakeApi({
      sessions: { list: async () => [], watch: () => () => undefined, history: async () => ({ events: [], hasMore: false }), follow: () => () => undefined, get: async () => CODE },
      files: fakeFiles({
        list: async (path) => (LISTING[path] ?? []).map((e) => stat(e.path, e.type)),
        readText: async () => "text",
        grep: async () => ({ matches: [], truncated: false }),
        watch: async () => () => undefined,
      }),
    });
    const titles: (string | null)[] = [];
    const runtime = runtimeWith({
      api: () => api,
      spot: catalogSpot,
      entries: [{ pluginId: "moss/panel-files", id: "panel", spot: "panel", key: "files", component: "FilesEntry", fields: { title: "Files" } }],
      component: (_p, name) => (name === "FilesEntry" ? (FilesEntry as never) : undefined),
    });
    render(
      <TestLayer runtime={runtime} spot="app.root">
        <Spot name="panel" spotKey="files" props={{ app: "files", session: "code-1", setTitle: (t: string | null) => titles.push(t) }} />
      </TestLayer>,
    );
    await act(() => settle());
    expect(titles.at(-1) ?? null).toBeNull();
    fireEvent.click(screen.getByRole("treeitem", { name: "README.md" }));
    await act(() => settle());
    expect(titles.at(-1)).toBe("README.md");
  });
});
