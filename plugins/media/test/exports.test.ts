import { describe, expect, test } from "bun:test";
import { exportKind, EXPORTS, exportNames, isMp4Family, MP4_REFUSAL, TRIED, wrongExtension } from "../shared/exports";

describe("the exports the Video panel offers", () => {
  test("only formats that produced a file on CI are offered: GIF is, H.264 is not", () => {
    const names = exportNames();
    expect(names).toContain("gif");
    expect(names).not.toContain("h264");
    for (const f of ["prores", "dnxhr", "apv", "mjpeg", "mxf-op1a", "mxf-opatom", "wav", "aiff", "aac", "mp3", "flac", "edl", "otio", "fcp7xml", "aaf"]) expect(names).toContain(f);
    for (const f of ["hevc", "av1", "png"]) expect(names).not.toContain(f);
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

  test("the MP4 family is refused in words a person understands", () => {
    for (const n of ["h264", "H.264", "mp4", "hevc", "H.265", "av1"]) expect(isMp4Family(n)).toBe(true);
    for (const n of ["gif", "prores", "mxf-op1a"]) expect(isMp4Family(n)).toBe(false);
    expect(MP4_REFUSAL).toStartWith("MP4 export isn't available in the panel yet; ProRes, DNxHR and the others are");
  });

  test("an audio or video format's path must end with its extension (AIFF is .aif, AAC is .m4a)", () => {
    expect(wrongExtension(exportKind("aiff")!, "a/b.aif")).toBeUndefined();
    expect(wrongExtension(exportKind("aac")!, "a/b.m4a")).toBeUndefined();
    expect(wrongExtension(exportKind("aac")!, "a/b.aac")).toContain(".m4a");
  });
});
