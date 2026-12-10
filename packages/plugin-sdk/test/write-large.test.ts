// `writeLarge`: begin, pieces, end through the files API's pieced write, against the test kit's fake of it.
import { describe, expect, test } from "bun:test";
import { writeLarge, WRITE_LARGE_PIECE } from "../src/index";
import { writeLarge as uiWriteLarge } from "../src/ui/index";
import { fakeFiles, fakePiecedWrites } from "../src/ui/testing";

const bytes = (n: number) => Uint8Array.from({ length: n }, (_, i) => (i * 31 + 7) & 0xff);

describe("writeLarge", () => {
  test("a buffer bigger than a piece lands whole, in pieces of the default size, from both entry points", async () => {
    expect(uiWriteLarge).toBe(writeLarge);
    const fake = fakePiecedWrites();
    const files = fakeFiles({ ...fake });
    const data = bytes(WRITE_LARGE_PIECE * 3 + 123);
    expect(await writeLarge({ files }, "home/Studio/big.pptx", data)).toEqual({ size: data.length });
    console.log(`writeLarge buffer: ${fake.calls.writePiece} pieces, on disk ${fake.disk.get("home/Studio/big.pptx")?.length} bytes, equal ${Buffer.from(fake.disk.get("home/Studio/big.pptx")!).equals(Buffer.from(data))}`);
    expect(fake.calls).toEqual({ writeBegin: 1, writePiece: 4, writeEnd: 1 });
    expect(fake.disk.get("home/Studio/big.pptx")).toEqual(data);
    expect(fake.open.size).toBe(0);
  });

  test("an async stream of odd-sized chunks is gathered into pieces of pieceSize", async () => {
    const fake = fakePiecedWrites();
    const data = bytes(10_000);
    async function* stream() {
      for (let at = 0; at < data.length; at += 777) yield data.subarray(at, Math.min(at + 777, data.length));
    }
    const sizes: number[] = [];
    const files = { ...fake, writePiece: (h: string, d: Uint8Array, o: number) => (sizes.push(d.length), fake.writePiece(h, d, o)) };
    expect(await writeLarge(files, "grant:11111111-1111-4111-8111-111111111111", stream(), { pieceSize: 4096 })).toEqual({ size: 10_000 });
    expect(sizes).toEqual([4096, 4096, 1808]);
    expect(fake.disk.get("grant:11111111-1111-4111-8111-111111111111")).toEqual(data);
  });

  test("an error mid-way ends the write without commit: the disk keeps the old file and the error is the caller's", async () => {
    const disk = new Map([["home/Studio/talk.pptx", new TextEncoder().encode("OLD")]]);
    const fake = fakePiecedWrites(disk, (call, n) => call === "writePiece" && n === 2);
    const err = await writeLarge(fake, "home/Studio/talk.pptx", bytes(10_000), { pieceSize: 4096 }).then(() => undefined, (e: Error) => e.message);
    console.log(`writeLarge failure: error ${JSON.stringify(err)}, ends ${fake.calls.writeEnd}, disk ${new TextDecoder().decode(disk.get("home/Studio/talk.pptx"))}, open ${fake.open.size}`);
    expect(err).toBe("the fake disk failed writePiece #2");
    expect(fake.calls.writeEnd).toBe(1);
    expect(new TextDecoder().decode(disk.get("home/Studio/talk.pptx"))).toBe("OLD");
    expect(fake.open.size).toBe(0);
  });

  test("a files API with no pieced write says so", async () => {
    await expect(writeLarge(fakeFiles({}), "home/Studio/x", bytes(1))).rejects.toThrow(/no pieced write|fake files API/);
  });
});
