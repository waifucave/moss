import { describe, expect, test } from "bun:test";
import { AVCC_TAG, AvccFramingError, AvccReader } from "../shared/avcc";
import { devicePoint } from "../shared/geometry";
import { bytes, chunk } from "./fake-tool";

describe("the AVCC reader", () => {
  test("it cuts bytes that arrive in any pieces into whole chunks, with their tags", () => {
    const all = new Uint8Array([...chunk(AVCC_TAG.config, bytes(1, 100, 0, 30)), ...chunk(AVCC_TAG.key, bytes(9, 9, 9)), ...chunk(AVCC_TAG.delta, bytes(7))]);
    const r = new AvccReader();
    const got = [];
    for (let i = 0; i < all.byteLength; i += 3) got.push(...r.push(all.slice(i, i + 3)));
    expect(got.map((c) => [c.tag, [...c.payload]])).toEqual([[1, [1, 100, 0, 30]], [2, [9, 9, 9]], [3, [7]]]);
  });

  test("a key frame of 220 KB spread over 32 KiB pieces arrives whole, and the delta behind it too", () => {
    const body = new Uint8Array(220_000).map((_, i) => i % 251);
    const all = new Uint8Array([...chunk(AVCC_TAG.key, body), ...chunk(AVCC_TAG.delta, bytes(4, 4))]);
    const r = new AvccReader();
    const got = [];
    for (let i = 0; i < all.byteLength; i += 32 * 1024) got.push(...r.push(all.slice(i, i + 32 * 1024)));
    expect(got.map((c) => c.tag)).toEqual([AVCC_TAG.key, AVCC_TAG.delta]);
    expect(got[0]!.payload.byteLength).toBe(220_000);
    expect(got[0]!.payload.every((b, i) => b === body[i])).toBe(true);
  });

  test("a chunk longer than a frame can be, or of no length, is a broken stream", () => {
    expect(() => new AvccReader().push(new Uint8Array([0xff, 0xff, 0xff, 0xff, 2]))).toThrow(AvccFramingError);
    expect(() => new AvccReader().push(new Uint8Array([0, 0, 0, 0, 2]))).toThrow(AvccFramingError);
  });
});

describe("the device point", () => {
  test("pixels of the picture are divided by the pixels a point has, and the device's size in points goes with it", () => {
    expect(devicePoint(603, 1311, 1206, 2622, 3)).toEqual({ x: 201, y: 437, width: 402, height: 874 });
    expect(devicePoint(0, 0, 1206, 2622, 3)).toEqual({ x: 0, y: 0, width: 402, height: 874 });
  });

  test("a point is whole and never past the device's edge", () => {
    expect(devicePoint(1205.9, 2621.2, 1206, 2622, 3)).toEqual({ x: 401, y: 873, width: 402, height: 874 });
    expect(devicePoint(5000, -4, 1206, 2622, 3)).toEqual({ x: 401, y: 0, width: 402, height: 874 });
  });
});
