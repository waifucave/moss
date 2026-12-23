// `file.open` in the files panel: a plugin that opens an extension is offered as "Open in <its panel's title>". A binary file with
// exactly one such entry shows it where a preview would be (no dead end), several are listed, a text file shows them above its
// lines, and a plugin whose own preview of the file already carries the button is not offered twice.
import { fakeApi, fakeFiles, settle, type TestEntry as UiEntry, runtimeWith, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import type { FileStat, SessionView } from "@waifucave/moss-plugin-sdk";
import { afterEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { FilesEntry } from "../client/entry";
import { extensionOf } from "../client/FilesPanel";

afterEach(cleanup);

const ROOT = "home/Studio/proj";
const CODE: SessionView = { id: "code-1", kind: "coding", computer: "Studio", root: ROOT, status: "idle", startedAt: 0, updatedAt: 0 };
const stat = (name: string): FileStat => ({ path: `${ROOT}/${name}`, type: "file", size: 1, modifiedAt: 0, executable: false });
const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

const pressed: { pluginId: string; path: string; extension: string }[] = [];
const OpenIn = (pluginId: string, title: string) => ({ props }: { props: { path: string; extension: string } }) => (
  <button type="button" onClick={() => pressed.push({ pluginId, path: props.path, extension: props.extension })}>Open in {title}</button>
);
const opener = (pluginId: string, ext: string, title: string): UiEntry => ({ pluginId, id: `open-${ext}`, spot: "file.open", component: "Open", fields: { title, extensions: [ext, "other"] }, source: "installed", enabledAt: 1 });
const previewer = (pluginId: string, key: string): UiEntry => ({ pluginId, id: `preview-${key}`, spot: "file.preview", key, component: "Open", source: "installed", enabledAt: 1 });
const TITLES: Record<string, string> = { vector: "Vectors", paint: "Paint", office: "Documents" };

function mount(entries: UiEntry[], openFile?: { path: string; n: number }) {
  const api = fakeApi({
    sessions: { list: async () => [], watch: () => () => undefined, history: async () => ({ events: [], hasMore: false }), follow: () => () => undefined, get: async () => CODE },
    files: fakeFiles({
      list: async () => [stat("art.ai"), stat("notes.txt"), stat("plain.zzz"), stat("report.docx")],
      readText: async (path) => { if (path.endsWith(".ai")) throw new Error("not_text"); return "some notes"; },
      grep: async () => ({ matches: [], truncated: false }),
      watch: async () => () => undefined,
    }),
  });
  const runtime = runtimeWith({
    api: () => api,
    spot: (name) => (name === "file.open" || name === "file.preview" ? { shape: name === "file.open" ? "list" : "keyed" } : undefined),
    entries,
    component: (pluginId, name) => (name === "Open" ? (OpenIn(pluginId, TITLES[pluginId] ?? pluginId) as never) : undefined),
  });
  render(<TestLayer runtime={runtime}><FilesEntry props={{ session: "code-1", ...(openFile ? { openFile } : {}) }} /></TestLayer>);
}

const pick = async (name: string) => {
  await act(() => settle());
  fireEvent.click(screen.getByRole("treeitem", { name }));
  await act(() => settle());
};

test("a file asked for from the changes shows as the panel opens; one outside the session's folder doesn't", async () => {
  mount([], { path: `${ROOT}/notes.txt`, n: 1 });
  await act(() => settle());
  expect(screen.getByLabelText(`Contents of ${ROOT}/notes.txt`).textContent).toContain("some notes");
  cleanup();
  mount([], { path: "home/Studio/other/notes.txt", n: 1 });
  await act(() => settle());
  expect(screen.queryByLabelText(/^Contents of/)).toBeNull();
});

describe("file.open in the files panel", () => {
  test("the extension is the lower-case part after the last dot", () => {
    expect([extensionOf("a/b/Logo.AI"), extensionOf("a.tar.gz"), extensionOf(".env"), extensionOf("Makefile"), extensionOf("dir.ai/readme")]).toEqual(["ai", "gz", "", "", ""]);
  });

  test("a binary file with exactly one entry shows it as the way in, where the preview would be, and no text", async () => {
    mount([opener("vector", "ai", "Vectors")]);
    await pick("art.ai");
    expect(screen.getByRole("group", { name: `Open ${ROOT}/art.ai with` })).toBeTruthy();
    expect(screen.queryByLabelText(`Contents of ${ROOT}/art.ai`)).toBeNull();
    pressed.length = 0;
    fireEvent.click(screen.getByRole("button", { name: "Open in Vectors" }));
    expect(pressed).toEqual([{ pluginId: "vector", path: `${ROOT}/art.ai`, extension: "ai" }]);
  });

  test("several entries are all listed", async () => {
    mount([opener("vector", "ai", "Vectors"), opener("paint", "ai", "Paint")]);
    await pick("art.ai");
    expect(screen.getAllByRole("button").map((b) => b.textContent).sort()).toEqual(["Open in Paint", "Open in Vectors"]);
  });

  test("an entry for another extension is not offered, and a file the read refuses with no entry opens nothing, as before", async () => {
    mount([opener("vector", "eps", "Vectors")]);
    await pick("art.ai");
    expect(screen.queryByRole("button", { name: "Open in Vectors" })).toBeNull();
    expect(screen.queryByLabelText(`Contents of ${ROOT}/art.ai`)).toBeNull();
  });

  test("a text file keeps its lines and gets the entry above them", async () => {
    mount([opener("vector", "txt", "Vectors")]);
    await pick("notes.txt");
    expect(screen.getByRole("button", { name: "Open in Vectors" })).toBeTruthy();
    expect(screen.getByLabelText(`Contents of ${ROOT}/notes.txt`).textContent).toContain("some notes");
  });

  test("a file with a preview offers another plugin's entry, not one from the plugin whose own preview already draws it", async () => {
    mount([previewer("office", DOCX), opener("office", "docx", "Documents"), opener("paint", "docx", "Paint")]);
    await pick("report.docx");
    // The office part's own preview draws its one button; its file.open entry adds no second; the other plugin's is listed.
    expect(screen.getAllByRole("button").map((b) => b.textContent).sort()).toEqual(["Open in Documents", "Open in Paint"]);
  });
});
