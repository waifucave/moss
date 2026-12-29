import { describe, expect, test } from "bun:test";
import { MEDIA_STEPS, SAVE_GUARD_SENTENCE, compareEcproj, footageItems, compareProjects, describeDiff, jsonDiff, sniffKey, recordedPaths, smallPng, sniff } from "./media-step";

describe("the media unit's helpers", () => {
  test("eleven rows, each named for the plugin: Video's, Motion's and the save key in both", () => {
    expect(MEDIA_STEPS).toHaveLength(11);
    expect(MEDIA_STEPS.slice(5).every((s) => /Motion/.test(s))).toBe(true);
    for (const s of MEDIA_STEPS) expect(s).toStartWith("media: ");
  });

  test("a small PNG has the signature, its size and a closing chunk", () => {
    const b = smallPng([1, 2, 3], 8, 4);
    expect([...b.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const v = new DataView(b.buffer);
    expect([v.getUint32(16), v.getUint32(20)]).toEqual([8, 4]);
    expect(new TextDecoder().decode(b.subarray(b.length - 8, b.length - 4))).toBe("IEND");
  });

  test("the paths a project text records are read from its path strings", () => {
    const t = '{"project":{"items":{"1":{"path":"clip.png"},"2":{"path":"../up.png"}},"saved_media_paths":{"1":"/files/clip.png"}}}';
    expect(recordedPaths(t).sort()).toEqual(["../up.png", "/files/clip.png", "clip.png"]);
    expect(recordedPaths("nope")).toEqual([]);
  });

  test("a file's beginning says whether it is what the export says it is", () => {
    const enc = (t: string) => new TextEncoder().encode(t);
    expect(sniff("gif", enc("GIF89a..."))).toBe("ok");
    expect(sniff("edl", enc("TITLE: x\n"))).toBe("ok");
    expect(sniff("otio", enc('{"OTIO_SCHEMA":"Timeline.1"}'))).toBe("ok");
    expect(sniff("otio", enc("{}"))).toBe("JSON with no OTIO_SCHEMA");
    expect(sniff("fcp7xml", enc('<?xml version="1.0"?><xmeml version="4">'))).toBe("ok");
    expect(sniff("aaf", new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0]))).toBe("ok");
    expect(sniff("aaf", enc("nope"))).toContain("found");
    expect(sniff("gif", enc("<html"))).toContain("found");
  });

  test("a difference between two project texts is placed and described", () => {
    const d = describeDiff('{"a":1,"project":{"x":1}}', '{"a":1,"project":{"x":2,"y":3}}');
    expect(d).toContain("first_difference_at=22");
    expect(d).toContain("only_after=[project.y]");
  });

  test("the paths at which two JSON values differ, both values, and a count past the limit", () => {
    expect(jsonDiff({ a: 1, b: { c: [1, 2] } }, { a: 1, b: { c: [1, 3] }, d: 4 })).toEqual(["b.c[1]: 2 -> 3", "d: (absent) -> 4"]);
    const many = jsonDiff({}, Object.fromEntries(Array.from({ length: 45 }, (_, i) => [`k${i}`, i])));
    expect(many).toHaveLength(41);
    expect(many.at(-1)).toBe("5 more");
  });

  test("more magic: PNG, MOV and MXF", () => {
    expect(sniff("png", new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBe("ok");
    expect(sniff("mov", new Uint8Array([0, 0, 0, 20, 0x66, 0x74, 0x79, 0x70, 0x71, 0x74, 0x20, 0x20]))).toBe("ok");
    expect(sniff("mxf", new Uint8Array([0x06, 0x0e, 0x2b, 0x34]))).toBe("ok");
    expect(sniff("mov", new Uint8Array([1, 2, 3]))).toContain("found");
  });

  const P = (extra: Record<string, unknown> = {}, name = "Untitled", next = 6) => JSON.stringify({ format: "filmcraft.project", project: { name, next_id: next, root: { name, children: [] }, items: { "1": { path: "Clip.png" } }, ...extra } });

  test("a save with no change: the name, the root name and the id counter alone may move", () => {
    const r = compareProjects(P(), P({}, "Edit", 7));
    expect(r.differences).toEqual([]);
    expect(r.ignored).toEqual(['project.name: "Untitled" -> "Edit"', 'project.root.name: "Untitled" -> "Edit"', "project.next_id: 6 -> 7"]);
    expect(r.afterNames).toEqual(["Edit", "Edit"]);
  });

  test("a clip, a time or a setting that changed is a difference, named", () => {
    expect(compareProjects(P({ clips: 1 }), P({ clips: 2 }, "Edit", 7)).differences).toEqual(["project.clips: 1 -> 2"]);
    expect(compareProjects(P({ settings: { fps: 25 } }), P({ settings: { fps: 30 } })).differences).toEqual(["project.settings.fps: 25 -> 30"]);
    expect(compareProjects(P(), P({ items: { "1": { path: "/files/Clip.png" } } })).differences).toEqual(["project.items.1.path: \"Clip.png\" -> \"/files/Clip.png\""]);
  });

  test("the sniffs of the audio formats and the shared containers", () => {
    const enc = (t: string) => new TextEncoder().encode(t);
    expect(sniff("wav", enc("RIFF\0\0\0\0WAVEfmt "))).toBe("ok");
    expect(sniff("aiff", enc("FORM\0\0\0\0AIFFCOMM"))).toBe("ok");
    expect(sniff("aiff", enc("FORM\0\0\0\0AIFCCOMM"))).toBe("ok");
    expect(sniff("m4a", new Uint8Array([0, 0, 0, 36, 0x66, 0x74, 0x79, 0x70]))).toBe("ok");
    expect(sniff("mp3", enc("ID3\x04"))).toBe("ok");
    expect(sniff("mp3", new Uint8Array([0xff, 0xfb, 0xe4, 0x44]))).toBe("ok");
    expect(sniff("mp3", enc("RIFF"))).toContain("found");
    expect(sniff("flac", enc("fLaC\0\0\0\x22"))).toBe("ok");
    expect(sniff("flac", enc("OggS"))).toContain("found");
    expect([sniffKey("prores", "mov"), sniffKey("mxf-op1a", "mxf"), sniffKey("aac", "m4a"), sniffKey("wav", "wav"), sniffKey("aiff", "aif")]).toEqual(["mov", "mxf", "m4a", "wav", "aiff"]);
  });

  test("the heads CI printed for the audio exports pass their sniffs (raw bytes: a size field is not text)", () => {
    const hex = (h: string) => new Uint8Array(h.split(" ").map((x) => parseInt(x, 16)));
    expect(sniff("wav", hex("52 49 46 46 e4 a9 0e 00 57 41 56 45 66 6d 74 20"))).toBe("ok");
    expect(sniff("aiff", hex("46 4f 52 4d 00 0e a9 ee 41 49 46 46 43 4f 4d 4d"))).toBe("ok");
    expect(sniff("m4a", hex("00 00 00 24 66 74 79 70 69 73 6f 6d 00 00 02 00"))).toBe("ok");
    expect(sniff("mp3", hex("ff fb e4 44 00 00 00 00 00 69 00 00 00 00 00 00"))).toBe("ok");
    expect(sniff("flac", hex("66 4c 61 43 00 00 00 22 10 00 10 00 00 00 0e 00"))).toBe("ok");
    expect(sniff("mov", hex("00 00 00 14 66 74 79 70 71 74 20 20 00 00 02 00"))).toBe("ok");
    expect(sniff("mxf", hex("06 0e 2b 34 02 05 01 01 0d 01 02 01 01 02 04 00"))).toBe("ok");
    expect(sniff("gif", hex("47 49 46 38 39 61 40 00 30 00 80 00 00 00 00 00"))).toBe("ok");
    expect(sniff("wav", hex("52 49 46 58 e4 a9 0e 00 57 41 56 45"))).toContain("found");
  });

  test("a .mov or .mp4 is an ftyp box at offset 4 with a brand at 8, nothing that merely contains moov or mdat", () => {
    const enc = (t: string) => new TextEncoder().encode(t);
    expect(sniff("mov", new Uint8Array([0, 0, 0, 20, 0x66, 0x74, 0x79, 0x70, 0x71, 0x74, 0x20, 0x20]))).toBe("ok");
    expect(sniff("mov", enc("\0\0\0\x18moov....mdat"))).toContain("found");
    expect(sniff("mov", enc("xxxxwidexxxxmoov"))).toContain("found");
    expect(sniff("mov", new Uint8Array([0, 0, 0, 20, 0x66, 0x74, 0x79, 0x70]))).toContain("found");
  });

  test("a webm render is a Matroska header: 1A 45 DF A3", () => {
    expect(sniff("webm", new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x9f]))).toBe("ok");
    expect(sniff("webm", new TextEncoder().encode("GIF89a"))).toContain("found");
  });

  const E = (items: Record<string, unknown>, extra: Record<string, unknown> = {}) => JSON.stringify({ savedBy: "0.26.0", activeComp: 1, openComps: [1], schema: 2, items, next_id: 5, ...extra });
  const COMP = { id: 1, name: "Comp", kind: { type: "Comp" } };
  const FOOT = (missing: boolean) => ({ id: 2, name: "Clip.png", kind: { type: "Footage", path: "Clip.png", missing } });

  test("a Motion project saved with no change: the same bytes are the same project, and nothing is set aside", () => {
    const t = E({ "1": COMP });
    expect(compareEcproj(t, t)).toEqual({ equalBytes: true, differences: [], ignored: [] });
  });

  test("only the footage \"missing\" flags and the open composition tabs are set aside, and named when they differ", () => {
    const r = compareEcproj(E({ "1": COMP, "2": FOOT(false) }), E({ "1": COMP, "2": FOOT(true) }, { activeComp: 3, openComps: [3] }));
    expect(r.equalBytes).toBe(false);
    expect(r.differences).toEqual([]);
    expect(r.ignored.sort()).toEqual(["activeComp: 1 -> 3", "items.2.kind.missing: false -> true", "openComps: [1] -> [3]"]);
  });

  test("an item, a name or a setting that changed is a difference, named", () => {
    const r = compareEcproj(E({ "1": COMP }), E({ "1": { ...COMP, name: "Renamed" }, "2": FOOT(false) }, { next_id: 6 }));
    expect(r.differences).toEqual(["items.1.name: \"Comp\" -> \"Renamed\"", "items.2: (absent) -> {\"id\":2,\"name\":\"Clip.png\",\"kind\":{\"type\":\"Footage\",\"path\":\"Clip.png\"}}", "next_id: 5 -> 6"]);
  });

  test("the save guard's sentence is the one the row looks for, and a project's footage is read from its item list", () => {
    expect(SAVE_GUARD_SENTENCE).toBe("This project records footage, and Motion can't relink footage, so it is never saved over its own file; use Save as to write a copy at another path.");
    const t = JSON.stringify({ items: { "1": { name: "Comp", kind: { type: "Comp" } }, "2": { name: "Clip.png", kind: { type: "Footage", missing: true } } } });
    expect(footageItems(t)).toEqual([{ name: "Clip.png", missing: true }]);
    expect(footageItems("{}")).toEqual([]);
  });
});
