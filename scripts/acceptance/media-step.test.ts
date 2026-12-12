import { describe, expect, test } from "bun:test";
import { MEDIA_STEPS, recordedPaths, smallPng } from "./media-step";

describe("the media unit's helpers", () => {
  test("four rows, each named for the plugin", () => {
    expect(MEDIA_STEPS).toHaveLength(4);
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
});
