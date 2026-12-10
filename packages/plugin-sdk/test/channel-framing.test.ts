// The channel's frames (src/channel/framing.ts) put back together from a stream whose pieces fall anywhere: a header cut
// midway, a payload one byte at a time, several frames in one piece, no payload, empty pieces, and the ways a stream may end.
import { describe, expect, test } from "bun:test";
import { ByteReader, encodeFrame, readFrame, type Frame } from "../src/channel/framing";

const MAX = 1 << 20;
const concat = (parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};
/** A reader over the given pieces, in order. */
const readerOf = (pieces: Uint8Array[]) => {
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      for (const p of pieces) c.enqueue(p);
      c.close();
    },
  });
  return new ByteReader(stream.getReader());
};
const cut = (bytes: Uint8Array, at: number[]): Uint8Array[] => {
  const out: Uint8Array[] = [];
  let from = 0;
  for (const to of [...at, bytes.length]) {
    out.push(bytes.subarray(from, to));
    from = to;
  }
  return out;
};
const readAll = async (r: ByteReader): Promise<Frame[]> => {
  const out: Frame[] = [];
  for (;;) {
    const f = await readFrame(r, MAX);
    if (f === undefined) return out;
    out.push(f);
  }
};
const payload = Uint8Array.from({ length: 300 }, (_, i) => (i * 7 + 1) & 255);
const frameA = encodeFrame({ k: "m", m: { a: 1 } }, payload, MAX);
const frameB = encodeFrame({ k: "q", i: 5, m: "two" }, undefined, MAX);
const frameC = encodeFrame({ k: "r", i: 5, m: null }, new Uint8Array(0), MAX);

describe("channel frames", () => {
  test("a frame cut in the middle of its prefix, its header and its payload is put back whole", async () => {
    for (const at of [[3], [8], [10], [8 + 5], [frameA.length - 1], [2, 9, 40, 200]]) {
      const frames = await readAll(readerOf(cut(frameA, at)));
      expect(frames).toHaveLength(1);
      expect(frames[0]!.header).toMatchObject({ k: "m", m: { a: 1 }, b: true });
      expect(Buffer.compare(frames[0]!.bytes!, payload)).toBe(0);
    }
  });

  test("a payload fed one byte at a time arrives whole", async () => {
    const frames = await readAll(readerOf(Array.from(frameA, (b) => Uint8Array.of(b))));
    expect(frames).toHaveLength(1);
    expect(Buffer.compare(frames[0]!.bytes!, payload)).toBe(0);
  });

  test("several frames in one piece come out one by one, in order", async () => {
    const frames = await readAll(readerOf([concat([frameA, frameB, frameC])]));
    expect(frames.map((f) => f.header.k)).toEqual(["m", "q", "r"]);
    expect(frames[1]!.header).toMatchObject({ i: 5, m: "two" });
  });

  test("no bytes is undefined, an empty array is an empty array; empty pieces change nothing", async () => {
    const frames = await readAll(readerOf([new Uint8Array(0), frameB, new Uint8Array(0), new Uint8Array(0), frameC, new Uint8Array(0)]));
    expect(frames[0]!.bytes).toBeUndefined();
    expect(frames[1]!.bytes).toBeInstanceOf(Uint8Array);
    expect(frames[1]!.bytes!.length).toBe(0);
  });

  test("the stream ending between frames is an end; ending inside one, a frame past the limit and a header that isn't one are errors", async () => {
    expect(await readAll(readerOf([]))).toEqual([]);
    await expect(readAll(readerOf([frameA.subarray(0, 20)]))).rejects.toThrow("middle of a message");
    await expect(readAll(readerOf([frameA.subarray(0, 5)]))).rejects.toThrow("middle of a message");
    await expect(readFrame(readerOf([frameA]), 100)).rejects.toThrow("past the channel's 100 bytes");
    const raw = (text: string) => {
      const head = new TextEncoder().encode(text);
      const out = new Uint8Array(8 + head.length);
      new DataView(out.buffer).setUint32(0, head.length);
      out.set(head, 8);
      return out;
    };
    const junk = raw('{"k":"zz"}');
    await expect(readFrame(readerOf([raw("not json")]), MAX)).rejects.toThrow("isn't JSON");
    await expect(readFrame(readerOf([junk]), MAX)).rejects.toThrow("unknown kind");
  });

  test("a frame bigger than the limit is refused when it is made", () => {
    expect(() => encodeFrame({ k: "m" }, new Uint8Array(2000), 1000)).toThrow(RangeError);
  });
});
