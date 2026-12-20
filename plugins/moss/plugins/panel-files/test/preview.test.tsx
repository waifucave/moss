// A file with a known media type (a picture or a document) in the files panel goes to the `file.preview` spot, keyed by its media type: the part that fills it draws it
// (a stand-in with the acceptance fixture's own shape: it draws the file's name and media type), none says so, and no text read is made.
import { fakeApi, fakeFiles, settle, type TestEntry as UiEntry, runtimeWith, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import type { FileStat, SessionView } from "@waifucave/moss-plugin-sdk";
import { afterEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { FilesEntry } from "../client/entry";
import { previewTypeOf } from "../client/media";

afterEach(cleanup);

const ImagePreview = ({ props }: { props: { path: string; mediaType: string } }) => <div data-acceptance-preview="main">{props.path.split("/").at(-1)} ({props.mediaType})</div>;

const ROOT = "home/Studio/proj";
const CODE: SessionView = { id: "code-1", kind: "coding", computer: "Studio", root: ROOT, status: "idle", startedAt: 0, updatedAt: 0 };
const stat = (name: string): FileStat => ({ path: `${ROOT}/${name}`, type: "file", size: 1, modifiedAt: 0, executable: false });
const filler = (key: string): UiEntry => ({ pluginId: "acceptance-preview", id: `file.preview.${key}`, spot: "file.preview", key, component: "ImagePreview", source: "installed", enabledAt: 1 });
const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

function mount(fillers: UiEntry[]) {
  const reads: string[] = [];
  const api = fakeApi({
    sessions: { list: async () => [], watch: () => () => undefined, history: async () => ({ events: [], hasMore: false }), follow: () => () => undefined,  get: async () => CODE },
    files: fakeFiles({
      list: async () => [stat("logo.png"), stat("notes.txt"), stat("report.docx"), stat("sheet.xlsx"), stat("figure.GLB")],
      readText: async (path) => { reads.push(path); return "some notes"; },
      grep: async () => ({ matches: [], truncated: false }),
      watch: async () => () => undefined,
    }),
  });
  const runtime = runtimeWith({
    api: () => api,
    spot: (name) => (name === "file.preview" ? { shape: "keyed" } : undefined),
    entries: fillers,
    component: (pluginId, name) => (pluginId === "acceptance-preview" && name === "ImagePreview" ? (ImagePreview as never) : undefined),
  });
  render(<TestLayer runtime={runtime}><FilesEntry props={{ session: "code-1" }} /></TestLayer>);
  return reads;
}

describe("file.preview in the files panel", () => {
  test("the media type is read off a file's name only", () => {
    expect([previewTypeOf("a/b/logo.PNG"), previewTypeOf("x.svg"), previewTypeOf("notes.txt"), previewTypeOf("dir.png/readme"), previewTypeOf("Makefile")]).toEqual(["image/png", "image/svg+xml", undefined, undefined, undefined]);
  });

  test("the documents MOSS knows get their media types too", () => {
    expect([previewTypeOf("a.docx"), previewTypeOf("a.XLSX"), previewTypeOf("a.pptx"), previewTypeOf("a.odt"), previewTypeOf("a.ods"), previewTypeOf("a.odp"), previewTypeOf("a.doc"), previewTypeOf("a.xls"), previewTypeOf("a.ppt"), previewTypeOf("a.pdf")]).toEqual([
      DOCX, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      "application/vnd.oasis.opendocument.text", "application/vnd.oasis.opendocument.spreadsheet", "application/vnd.oasis.opendocument.presentation",
      "application/msword", "application/vnd.ms-excel", "application/vnd.ms-powerpoint", "application/pdf",
    ]);
  });

  test("the eight scene formats reach model previews, including a GLB without a text read", async () => {
    expect(["glb", "gltf", "vrm", "obj", "stl", "ply", "fbx", "usdz"].map((ext) => previewTypeOf(`a.${ext}`))).toEqual([
      "model/gltf-binary", "model/gltf+json", "model/vrm", "model/obj", "model/stl", "model/ply", "model/fbx", "model/vnd.usdz+zip",
    ]);
    const reads = mount([filler("model/*")]);
    await act(() => settle());
    fireEvent.click(screen.getByRole("treeitem", { name: "figure.GLB" }));
    await act(() => settle());
    expect(screen.getByLabelText(`Preview of ${ROOT}/figure.GLB`).textContent).toContain("figure.GLB (model/gltf-binary)");
    expect(reads).toEqual([]);
  });

  test("a .docx is drawn by the part that fills its type, given its path and media type, with no text read", async () => {
    const reads = mount([filler(DOCX)]);
    await act(() => settle());
    fireEvent.click(screen.getByRole("treeitem", { name: "report.docx" }));
    await act(() => settle());
    expect(screen.getByLabelText(`Preview of ${ROOT}/report.docx`).textContent).toContain(`report.docx (${DOCX})`);
    expect(reads).toEqual([]);
  });

  test("a .xlsx with no part filling its type shows the note and is not read as text", async () => {
    const reads = mount([filler("image/*")]);
    await act(() => settle());
    fireEvent.click(screen.getByRole("treeitem", { name: "sheet.xlsx" }));
    await act(() => settle());
    expect(screen.getByLabelText(`Preview of ${ROOT}/sheet.xlsx`).textContent).toContain("No preview for application/vnd.openxmlformats-officedocument.spreadsheetml.sheet here.");
    expect(reads).toEqual([]);
  });

  test("a picture shows through the part that fills the spot, with no text read", async () => {
    const reads = mount([filler("image/*")]);
    await act(() => settle());
    fireEvent.click(screen.getByRole("treeitem", { name: "logo.png" }));
    await act(() => settle());
    expect(screen.getByLabelText(`Preview of ${ROOT}/logo.png`).textContent).toContain("logo.png (image/png)");
    expect(reads).toEqual([]);
  });

  test("with no part filling it a note says so; a text file is still read as text", async () => {
    const reads = mount([]);
    await act(() => settle());
    fireEvent.click(screen.getByRole("treeitem", { name: "logo.png" }));
    await act(() => settle());
    expect(screen.getByLabelText(`Preview of ${ROOT}/logo.png`).textContent).toContain("No preview for image/png here.");
    fireEvent.click(screen.getByRole("treeitem", { name: "notes.txt" }));
    await act(() => settle());
    expect(screen.getByLabelText(`Contents of ${ROOT}/notes.txt`).textContent).toContain("some notes");
    expect(reads).toEqual([`${ROOT}/notes.txt`]);
  });
});
