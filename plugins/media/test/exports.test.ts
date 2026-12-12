import { describe, expect, test } from "bun:test";
import { exportKind, EXPORTS, exportNames, TRIED, wrongExtension } from "../shared/exports";

describe("the exports the Video panel offers", () => {
  test("only formats that produced a file on CI are offered: GIF is, H.264 is not", () => {
    const names = exportNames();
    expect(names).toContain("gif");
    expect(names).not.toContain("h264");
    expect(names).not.toContain("mp4");
    expect(EXPORTS.every((e) => e.proven)).toBe(true);
  });

  test("each export writes one file: no image sequence", () => {
    for (const e of EXPORTS) {
      expect(e.sequence).toBe(false);
      expect(e.ext).toMatch(/^[a-z0-9]+$/);
    }
  });

  test("a format is found by its id or its label, in any case; H.264 is refused with the reason", () => {
    expect(exportKind("GIF")?.id).toBe("gif");
    expect(exportKind("h264")).toBeUndefined();
    expect(exportKind("")).toBeUndefined();
  });

  test("the formats tried and not (yet) offered are named apart, and H.264 is among them", () => {
    expect(TRIED.map((t) => t.id)).toContain("h264");
    for (const t of TRIED) expect(exportNames()).not.toContain(t.id);
  });

  test("a path must end with the format's own extension", () => {
    expect(wrongExtension(exportKind("gif")!, "home/mac/work/cut.gif")).toBeUndefined();
    expect(wrongExtension(exportKind("gif")!, "home/mac/work/cut.GIF")).toBeUndefined();
    expect(wrongExtension(exportKind("gif")!, "home/mac/work/cut.mp4")).toBe("a GIF export is written to a .gif file; cut.mp4 isn't one");
    expect(wrongExtension(exportKind("gif")!, "home/mac/work/cut")).toBe("a GIF export is written to a .gif file; cut isn't one");
  });
});
