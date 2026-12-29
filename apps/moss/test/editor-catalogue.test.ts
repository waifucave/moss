import { expect, test } from "bun:test";
import { editorCatalogue, findEditor, snapshotMedia } from "../src/shared/editors";
import { sample, offers } from "./editor-sample";
const { editors, viewers } = sample;
const editorOf = (name: string) => findEditor(editors, name);

test("an installed editor and viewer declare their own components and extensions", () => {
  const ui = [{ spot: "file.edit", id: "make", title: "Map", component: "Draw", extensions: ["atlas"], makes: "atlas" },
    { spot: "file.view", id: "look", component: "Map", extensions: ["atlas"] }];
  const catalog = editorCatalogue([{ pluginId: "maps", ui, capabilities: ["files"] }, { pluginId: "empty", ui: [], capabilities: ["files"] }]);
  expect(catalog.editors.map(e => e.ref)).toEqual(["maps#make"]);
  expect(findEditor(catalog.editors, "World.atlas")?.component).toBe("Draw");
  expect(catalog.viewers.map(e => e.ref)).toEqual(["maps#look"]);
  expect(editorCatalogue([{ pluginId: "reader", ui, capabilities: [] }])).toEqual({ editors: [], viewers: [] });
});

test("the bots' Library offers the same seven new file kinds as Code", () => {
  expect(editors.flatMap(e => e.fields.makes ?? []).sort()).toEqual(["datapage", "docx", "figcraft", "pptx", "svg", "whiteboard", "xlsx"]);
});
test("document viewers resolve to editor tabs without replacing inline picture and video players", () => {
  const names = viewers.flatMap(v => v.fields.extensions);
  for (const ext of ["docx", "xlsx", "pptx", "pdf", "figcraft", "psd", "whiteboard", "datapage"]) {
    expect(names).toContain(ext);
    expect(editorOf("Example." + ext)).toBeDefined();
  }
  expect(names).not.toContain("png");
  expect(names).not.toContain("webm");
});
test("each file goes to a single bundled editor, including imports and project files", () => {
  for (const [file, component] of Object.entries({
    "Plan.DOCX": "DocumentsEdit", "Budget.xlsx": "SheetsEdit", "Review.pptx": "SlidesEdit",
    "Layout.figcraft": "DesignEdit", "Layer.psd": "PhotoEdit", "Lake.jpg": "PhotoEdit",
    "Drawing.svg": "VectorEdit", "Notes.pdf": "PdfEdit", "Trip.mp4": "VideoEdit", "Project.fcproj": "VideoEdit",
    "Animation.ecproj": "MotionEdit", "Ideas.whiteboard": "WhiteboardEdit", "Sales.datapage": "DataEdit", "Raw.csv": "DataEdit",
  })) expect(editorOf(file)?.component).toBe(component);
  for (const name of ["readme.md", "diagram.svg.txt", "index.html", "file"]) expect(editorOf(name)).toBeUndefined();
});

for (const [ext, component] of Object.entries({ png: "PhotoView", jpg: "PhotoView", gif: "PhotoView", webp: "PhotoView", tif: "PhotoView", bmp: "PhotoView", svg: "VectorView", csv: "DataView", json: "DataView" })) {
  test("a kept ." + ext + " opens with its editor's read-only viewer", () => {
    const kept = editorCatalogue(offers, "en", true);
    const editor = findEditor(kept.editors, "Kept." + ext)!;
    expect(kept.viewers.find(v => v.plugin === editor.plugin && v.fields.extensions.includes(ext))?.component).toBe(component);
    expect(snapshotMedia(ext)).toBeUndefined();
  });
}

test("only known media use the native player", () => {
  expect(snapshotMedia("atlas")).toBeUndefined();
  expect(snapshotMedia("webm")).toBe("video");
  expect(snapshotMedia("wav")).toBe("audio");
});
