// The scroll bars row's own reading (scroll-bars-step.ts): what a page's measures make of it, where a frame sits in the window, and what a
// picture's thumb and track are. The row itself runs on the real apps in the `setup` unit.
import { describe, expect, test } from "bun:test";
import { deflateSync } from "node:zlib";
import { MAIN_PAGE_URL } from "./cdp";
import { type Bar, type DocRead, frameOffsets, judge, offsetOf, publicUrl, sampleBar, sampleProblems } from "./scroll-bars-step";

const bar = (kind: Bar["kind"], px: number, what = "div.cl-conv__viewport"): Bar => ({ what, kind, px, axis: "y", x: 0, y: 0, w: 100, h: 300, bl: 0, br: 0, bt: 0, bb: 0, show: 300, hold: 900 });
const doc = (o: Partial<DocRead>): DocRead => ({ url: "moss-plugin://moss/?mount=secret", marked: true, frames: [], bars: [], idle: 0, idleThin: 0, idleOwn: 0, idleOther: [], pseudoOnThin: [], ...o });

describe("the scroll bars row's reading", () => {
  test("Linux: every document marked, every bar thin, hidden or its own; a system bar fails naming its element, never the frame's token", () => {
    const ok = judge("MOSS Code", [doc({ bars: [bar("thin", 10), bar("none", 0), bar("own", 8, "div.island")], pseudoOnThin: ["10px"] })], "linux");
    expect(ok.problems).toEqual([]);
    expect(ok.bars).toEqual({ thin: 1, none: 1, own: 1, wrong: 0 });
    const bad = judge("MOSS Code", [doc({ bars: [bar("thin", 10), bar("wrong", 15, "div.cl-sidebar__list")] }), doc({ url: MAIN_PAGE_URL, marked: false })], "linux");
    expect(bad.problems.join("\n")).toContain("moss-plugin://moss/ div.cl-sidebar__list draws a 15 px vertical bar");
    expect(bad.problems.join("\n")).toContain(`${MAIN_PAGE_URL} has no thin bars' mark`);
    expect(bad.problems.join("\n")).not.toContain("secret");
  });

  test("nothing measured proves nothing; a page that may scroll later is judged only where the page's read of a bar's style matched a measured bar", () => {
    expect(judge("MOSS", [doc({})], "linux").problems.join("")).toContain("nothing proved");
    expect(judge("MOSS", [doc({})], "linux", false).problems).toEqual([]);
    const later = { idle: 2, idleThin: 1, idleOther: [{ what: "textarea", read: "15px" }] };
    expect(judge("MOSS", [doc({ bars: [bar("thin", 10)], pseudoOnThin: ["10px"], ...later })], "win32").problems.join("")).toContain("textarea may scroll and reads a 15px bar");
    // The read gave the element's own width, not the bar's: it can't be trusted, and is not judged.
    const untrusted = judge("MOSS", [doc({ bars: [bar("thin", 10)], pseudoOnThin: ["640px"], ...later })], "win32");
    expect(untrusted.pseudoTrusted).toBe(false);
    expect(untrusted.problems).toEqual([]);
  });

  test("macOS: the only finding is a page that carries the mark", () => {
    expect(judge("MOSS", [doc({ marked: false, bars: [bar("wrong", 15)] })], "darwin").problems).toEqual([]);
    expect(judge("MOSS", [doc({ marked: true })], "darwin").problems.join("")).toContain("on macOS");
  });

  test("a frame's place in the window: its iframe's box in its parent, matched by address, down any depth", () => {
    const reads = [
      doc({ url: MAIN_PAGE_URL, frames: [{ src: "moss-plugin://moss/?mount=a", x: 0, y: 0 }] }),
      doc({ url: "moss-plugin://moss/?mount=a", frames: [{ src: "moss-plugin://moss/?mount=b", x: 260, y: 45 }] }),
      doc({ url: "moss-plugin://moss/?mount=b", frames: [{ src: "moss-sealed://card/c/own?token=t", x: 20, y: 300 }] }),
      doc({ url: "moss-plugin://island/?mount=z" }),
    ];
    const at = frameOffsets(reads, MAIN_PAGE_URL);
    expect(at.get("moss-plugin://moss/?mount=b")).toEqual({ x: 260, y: 45 });
    expect(at.get("moss-sealed://card/c/own?token=t")).toEqual({ x: 280, y: 345 });
    expect(at.has("moss-plugin://island/?mount=z")).toBe(false);
    // A frame whose own address differs from its iframe's src in its query: found by its address alone, when one frame has it.
    expect(offsetOf(at, "moss-plugin://moss/?mount=b#x")).toBeUndefined();
    expect(offsetOf(at, "moss-sealed://card/c/own?token=other")).toEqual({ x: 280, y: 345 });
    expect(frameOffsets([doc({ url: MAIN_PAGE_URL, frames: [{ src: "moss-plugin://moss/?mount=a", x: 5, y: 6 }] }), doc({ url: "moss-plugin://moss/?mount=a&v=2", frames: [{ src: "moss-plugin://sidebar/?mount=s", x: 1, y: 1 }] })], MAIN_PAGE_URL).get("moss-plugin://sidebar/?mount=s")).toEqual({ x: 6, y: 7 });
    expect(publicUrl("moss-sealed://card/c/own?token=t")).toBe("moss-sealed://card/c/own");
  });

  test("a picture's thumb and track at the bar's middle column, and what a light or dark sample must be", () => {
    // 40 x 100 px, white; the bar's column (x 30 to 40) holds a grey thumb from y 40 to 60.
    const png = pngOf(40, 100, (x, y) => (x >= 32 && x < 38 && y >= 40 && y < 60 ? [0xC5, 0xC5, 0xC5] : [0xFF, 0xFF, 0xFF]));
    const s = sampleBar(png, { x: 0, y: 0, w: 40, h: 100, br: 0, bt: 0, bb: 0 })!;
    expect(s.track).toBe("#FFFFFF");
    expect(s.thumb).toBe("#C5C5C5");
    expect(s.run).toBe(20);
    expect(s.mid).toEqual({ x: 35, y: 50 });
    expect(sampleProblems("light", s)).toEqual([]);
    expect(sampleProblems("dark", s).join("")).toContain("kept the light colours");
    const blue = sampleBar(pngOf(40, 100, (x, y) => (x >= 32 && x < 38 && y >= 40 && y < 60 ? [0x40, 0x80, 0xFF] : [0xFF, 0xFF, 0xFF])), { x: 0, y: 0, w: 40, h: 100, br: 0, bt: 0, bb: 0 })!;
    expect(sampleProblems("light", blue).join("")).toContain("not a neutral grey");
    // A long thumb is the most common colour in the middle column.
    for (const scheme of ["light", "dark"] as const) {
      const track = scheme === "light" ? 255 : 30;
      const thumb = scheme === "light" ? 193 : 85;
      const long = pngOf(40, 100, (x, y) => Array(3).fill(x >= 32 && x < 38 && y >= 10 && y < 75 ? thumb : track));
      const sample = sampleBar(long, { x: 0, y: 0, w: 40, h: 100, br: 0, bt: 0, bb: 0 })!;
      expect(sample.run).toBe(65);
      expect(sample.trackRgb).toEqual([track, track, track]);
      expect(sampleProblems(scheme, sample)).toEqual([]);
    }
    // MOSS's message box is glass: over a bubble its track has the bubble's tint, and a grey thumb over it shows some of it (as run 51666766678 read it). A
    // thumb with a colour of its own is still none.
    const over = (track: number[], thumb: number[]) => ({ track: "", thumb: "#thumb", run: 67, mid: { x: 0, y: 0 }, trackRgb: track, thumbRgb: thumb });
    expect(sampleProblems("light", over([0xFF, 0xD7, 0xCB], [0xC1, 0xA3, 0x9A]))).toEqual([]);
    expect(sampleProblems("dark", over([0x4F, 0x1D, 0x16], [0x79, 0x54, 0x4F]))).toEqual([]);
    expect(sampleProblems("light", over([0xFF, 0xD7, 0xCB], [0x40, 0x80, 0xC0])).join("")).toContain("not a neutral grey");
    expect(sampleProblems("light", over([0xFF, 0xD7, 0xCB], [0xC1, 0x60, 0x50])).join("")).toContain("not a neutral grey");
    // No thumb drawn: nothing to sample.
    expect(sampleBar(pngOf(40, 100, () => [0xFF, 0xFF, 0xFF]), { x: 0, y: 0, w: 40, h: 100, br: 0, bt: 0, bb: 0 })).toBeUndefined();
  });
});

/** A small RGB PNG (no filter on any row; the reader checks no CRC). */
function pngOf(w: number, h: number, px: (x: number, y: number) => number[]): Buffer {
  const raw = Buffer.alloc(h * (w * 3 + 1));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const c = px(x, y); raw.set(c, y * (w * 3 + 1) + 1 + x * 3); }
  const chunk = (kind: string, data: Buffer) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); return Buffer.concat([len, Buffer.from(kind, "latin1"), data, Buffer.alloc(4)]); };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
