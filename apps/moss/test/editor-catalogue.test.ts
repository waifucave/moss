import { expect, test } from "bun:test";
import { editors, editorOf } from "../src/shared/editors";

test("the bots' Library offers the same seven new file kinds as Code", () => {
  expect(editors.flatMap(e => e.fields.makes ?? []).sort()).toEqual(["datapage", "docx", "figcraft", "pptx", "svg", "whiteboard", "xlsx"]);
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
