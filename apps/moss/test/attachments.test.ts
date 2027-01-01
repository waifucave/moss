// What main keeps for the composer (main/attachments.ts): a chip removed or a composer gone gives its id back, the store never
// refuses (its oldest goes), a picture the request can't carry goes as a file with a plain line saying so,
// and pictures too large together still all go.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fitPictures, PICTURE_MAX_BYTES, PickedAttachments, smallerCopy, STORE_FILES_MAX, STORE_IMAGES_MAX } from "../src/main/attachments";
import { jpegTurn } from "@waifucave/moss-protocol/raster-picture";
import { PASTE_MAX_BYTES, readDrop } from "../src/main/dropped";
import { STAGE_IMAGE_B64_MAX_LENGTH, STAGE_IMAGE_MAX_BYTES } from "@waifucave/moss-protocol";

const dir = mkdtempSync(join(tmpdir(), "moss-attach-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const file = (name: string, body: string | Buffer = name.endsWith(".png") ? PNG : "x"): string => { const p = join(dir, name); writeFileSync(p, body); return p; };
/** A PNG of `bytes` bytes, by its first ones. */
const sized = (name: string, bytes: number): string => { const p = file(name, PNG); truncateSync(p, bytes); return p; };

describe("the store of picked attachments", () => {
  test("an oversized batch leaves the current draft intact and says how many to choose", async () => {
    const a = new PickedAttachments();
    const first = a.take(file("draft.txt"))!;
    const batch = Array<string>(30_000).fill(join(dir, "more.txt"));
    expect(await a.takeDrop(batch, async () => undefined, () => undefined)).toEqual({ why: "Nothing was attached. Choose up to 20 items at a time." });
    expect([...a.files.keys()]).toEqual([first.id]);
  });
  test("eight clipboard pictures are kept in order, and a ninth gets a reason", async () => {
    const files = Array.from({ length: 9 }, (_, i) => new File([new Uint8Array([i])], i + ".png", { type: "image/png" }));
    const parts = await readDrop(files.slice(0, 8), () => "");
    if (!Array.isArray(parts)) throw new Error(parts.why);
    const a = new PickedAttachments();
    const got = await a.takeDrop(parts, async () => undefined, () => "preview");
    if (!Array.isArray(got)) throw new Error(got.why);
    expect(got.map(t => t.name)).toEqual(files.slice(0, 8).map(f => f.name));
    expect(a.images.size).toBe(8);
    expect(await readDrop(files, () => "")).toEqual({ why: "Paste up to 8 pictures at a time." });
  });

  test("one paste reads a bounded weight of pictures: each is held whole on the way to main", async () => {
    let read = 0;
    const heavy = (n: number): File => {
      const file = new File([PNG], n + ".png", { type: "image/png" });
      Object.defineProperty(file, "size", { value: PASTE_MAX_BYTES });
      file.arrayBuffer = async () => { read++; return new Uint8Array(PNG).buffer; };
      return file;
    };
    expect(await readDrop([heavy(1), heavy(2)], () => "")).toHaveLength(2);
    read = 0;
    expect(await readDrop([heavy(1), heavy(2), heavy(3)], () => "")).toMatchObject({ why: "Try attaching fewer files at once." });
    expect(read).toBe(2);
  });

  test("a screenshot without a path keeps its bytes in main, beside a file with a path", async () => {
    const a = new PickedAttachments();
    const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    const shot = new File([bytes], "image.png", { type: "image/png" });
    const path = file("notes.txt");
    const items = await readDrop([shot, new File([], "notes.txt")], (f) => f === shot ? "" : path);
    if (!Array.isArray(items)) throw new Error(items.why);
    const got = await a.takeDrop(items, async () => undefined, () => "thumbnail");
    if (!Array.isArray(got)) throw new Error(got.why);
    expect(got).toEqual([{ name: "image.png", kind: "image", preview: "thumbnail", id: expect.any(String) }, { name: "notes.txt", kind: "file", id: expect.any(String) }]);
    expect(a.images.get(got[0]!.id)).toEqual({ name: "image.png", mediaType: "image/png", data: Buffer.from(bytes).toString("base64") });
    a.release(got.map((g) => g.id));
    expect(a.images.size + a.files.size).toBe(0);
  });

  test("a paste too large to read or stage, an empty picture and an unreadable kind each have a reason", async () => {
    const a = new PickedAttachments();
    const picture = (n: number) => new File([new Uint8Array(n)], "image.png", { type: "image/png" });
    for (const f of [picture(0), picture(PASTE_MAX_BYTES + 1), new File(["x"], "image.tiff", { type: "image/tiff" })]) {
      expect(await readDrop([f], () => "")).toMatchObject({ why: expect.stringMatching(/couldn't read|too large/) });
    }
    for (const n of [10, STAGE_IMAGE_MAX_BYTES + 1]) {
      const items = await readDrop([picture(n)], () => "");
      if (!Array.isArray(items)) throw new Error(items.why);
      expect(await a.takeDrop(items, async () => undefined, () => undefined)).toMatchObject({ why: expect.stringContaining(n === 10 ? "couldn't read" : "too large") });
    }
    expect(a.images.size).toBe(0);
  });

  test("a picture comes with a small one of it where one could be made; a file, and a picture nothing could be made of, with none", async () => {
    const a = new PickedAttachments();
    const small = async (path: string) => (path.endsWith("broken.png") ? Promise.reject(new Error("no")) : "data:image/png;base64,QUJD");
    expect(await a.takeShown(file("view.png"), small)).toMatchObject({ name: "view.png", kind: "image", preview: "data:image/png;base64,QUJD" });
    expect((await a.takeShown(file("notes.txt"), small))?.preview).toBeUndefined();
    expect(await a.takeShown(file("broken.png"), small)).toEqual({ id: expect.any(String), name: "broken.png", kind: "image" });
  });

  test("ten picked then removed: the eleventh attaches (a removed chip gives its id back)", () => {
    const a = new PickedAttachments();
    for (let round = 0; round < 3; round++) {
      const got = Array.from({ length: 10 }, (_, i) => a.take(file(`f${round}-${i}.txt`))!);
      expect(got.every((g) => g.kind === "file")).toBe(true);
      a.release(got.map((g) => g.id));
      expect(a.files.size).toBe(0);
    }
    const eleventh = a.take(file("eleventh.txt"));
    expect(eleventh?.kind).toBe("file");
    expect(a.files.size).toBe(1);
  });

  test("a composer gone (its ids released) clears what it held, pictures too; an id it never held is ignored", () => {
    const a = new PickedAttachments();
    const png = a.take(file("a.png"))!;
    const doc = a.take(file("a.txt"))!;
    expect([png.kind, doc.kind]).toEqual(["image", "file"]);
    a.release([png.id, doc.id, "not-an-id"]);
    expect([a.images.size, a.files.size]).toEqual([0, 0]);
  });

  test("as a floor it never refuses: past its bound the oldest goes", () => {
    const a = new PickedAttachments();
    const ids = Array.from({ length: STORE_FILES_MAX + 3 }, (_, i) => a.take(file(`g${i}.txt`))!.id);
    expect(a.files.size).toBe(STORE_FILES_MAX);
    expect(a.files.has(ids[0]!)).toBe(false);
    expect(a.files.has(ids[ids.length - 1]!)).toBe(true);
    const pics = Array.from({ length: STORE_IMAGES_MAX + 2 }, (_, i) => a.take(file(`p${i}.png`))!);
    expect(pics.every((p) => p.kind === "image")).toBe(true); // pictures stay pictures: they don't degrade to files
    expect(a.images.size).toBe(STORE_IMAGES_MAX);
  });

  test("a picture the request can't carry goes as a file, with one plain line saying so; one at the bound is a picture", () => {
    const a = new PickedAttachments();
    expect(PICTURE_MAX_BYTES).toBe(STAGE_IMAGE_MAX_BYTES);
    const big = sized("big.png", PICTURE_MAX_BYTES + 1);
    expect(a.take(big)).toMatchObject({ kind: "file", name: "big.png", note: "“big.png” is too large to go as a picture, so it goes as a file." });
    const edge = sized("edge.png", PICTURE_MAX_BYTES);
    expect(a.take(edge)?.kind).toBe("image");
  });

  test("photos that are too much together all still go: the largest that has a file goes as that file", () => {
    const a = new PickedAttachments();
    // Three ordinary phone photos: each fits one request, together they don't.
    const ids = [3, 4, 2].map((mb, i) => {
      return a.take(sized(`photo ${i}.png`, mb * 1024 * 1024))!.id;
    });
    const images = ids.map((id) => a.images.get(id)!);
    const sent = fitPictures(images, 10, () => undefined);
    expect(sent?.images.map((i) => i.name)).toEqual(["photo 0.png", "photo 2.png"]);
    expect(sent?.files).toEqual([{ name: "photo 1.png", path: join(dir, "photo 1.png") }]);
    // Pictures that fit are sent as they are.
    expect(fitPictures(images.slice(2), 10, () => undefined)).toEqual({ images: images.slice(2), files: [] });
  });

  test("pasted screenshots that are too much together, or one alone, are made smaller instead of refused", async () => {
    const a = new PickedAttachments();
    const shot = (n: number) => new File([new Uint8Array(n)], "image.png", { type: "image/png" });
    const small = () => Buffer.from([255, 216, 255, 1]);
    const items = await readDrop([shot(STAGE_IMAGE_MAX_BYTES + 1)], () => "");
    if (!Array.isArray(items)) throw new Error(items.why);
    const got = await a.takeDrop(items, async () => undefined, () => "preview", small);
    if (!Array.isArray(got)) throw new Error(got.why);
    expect(a.images.get(got[0]!.id)).toEqual({ name: "image.png", mediaType: "image/jpeg", data: small().toString("base64") });

    const pasted = [4, 4].map((mb) => ({ name: "image.png", mediaType: "image/png" as const, data: Buffer.alloc(mb * 1024 * 1024).toString("base64") }));
    const sent = fitPictures(pasted, 10, small);
    expect(sent?.files).toEqual([]);
    expect(sent?.images.map((i) => i.mediaType).sort()).toEqual(["image/jpeg", "image/png"]);
    // Four see-through window shots that stay PNGs and don't shrink: as JPEGs they fit, and none is refused.
    const shots = [1, 2, 3, 4].map((n) => ({ name: `window ${n}.png`, mediaType: "image/png" as const, data: Buffer.alloc(1.8 * 1024 * 1024, n).toString("base64") }));
    const flattened = fitPictures(shots, 10, (bytes, flat) => (flat ? small() : Buffer.concat([PNG, bytes.subarray(8)])));
    expect(flattened?.images.map((i) => i.mediaType).sort()).toEqual(["image/jpeg", "image/png", "image/png", "image/png"]);
    // The words travel in the same request: beside many of them, one more is made smaller.
    expect(fitPictures(sent!.images, 10, small, "x".repeat(STAGE_IMAGE_B64_MAX_LENGTH - 1024))?.images.map((i) => i.mediaType)).toEqual(["image/jpeg", "image/jpeg"]);
    // Nothing left to try: said, not sent.
    expect(fitPictures(pasted, 10, () => undefined)).toBeUndefined();
  });

  test("a picture made smaller keeps its see-through parts and says again how it lies", async () => {
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]), png = Buffer.from(PNG);
    const made = (seeThrough: boolean) => ({ seeThrough: () => seeThrough, png: () => png, jpeg: () => jpeg });
    expect(smallerCopy(png, made(true))).toBe(png);
    expect(smallerCopy(png, made(false))).toBe(jpeg);
    // Held upright: its tag says to turn it a quarter.
    const held = smallerCopy(jpeg, made(false));
    expect(held).toBe(jpeg);
    const turned = Buffer.from("ffd8ffe1002245786966" + "00004d4d002a000000080001" + "011200030000000100060000" + "00000000ffd9", "hex");
    const out = smallerCopy(turned, made(false));
    expect([jpegTurn(turned), jpegTurn(out), out.subarray(-2).toString("hex")]).toEqual([6, 6, "ffd9"]);
    // What comes out of a paste is named by its bytes.
    const a = new PickedAttachments();
    const big = Buffer.alloc(PICTURE_MAX_BYTES + 1); PNG.copy(big);
    const got = await a.takeDrop([{ name: "cut out.png", mediaType: "image/png", bytes: big }], async () => undefined, () => "preview", () => png);
    if (!Array.isArray(got)) throw new Error(got.why);
    expect(a.images.get(got[0]!.id)?.mediaType).toBe("image/png");
  });

  test("what a picture is comes from its bytes: a wrong ending or none is sent as what it is", () => {
    const a = new PickedAttachments();
    const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]);
    const webp = Buffer.from("RIFF\0\0\0\0WEBPVP8 ", "latin1");
    const heic = Buffer.from("\0\0\0\u0018ftypheic", "latin1");
    const put = (name: string, body: Buffer) => { const p = join(dir, name); writeFileSync(p, body); return p; };
    // Saved from a web page under the wrong ending, or with none.
    for (const [name, body, type] of [["cat.jpg", png, "image/png"], ["cat.png", webp, "image/webp"], ["cat", png, "image/png"]] as const) {
      const got = a.take(put(name, body))!;
      expect(a.images.get(got.id)).toMatchObject({ name, mediaType: type });
    }
    // Not a picture the request takes, whatever it is called: it goes as a file.
    for (const [name, body] of [["shot.png", heic], ["empty.png", Buffer.alloc(0)], ["notes.jpg", Buffer.from("hello there, plain words")]] as const) {
      expect(a.take(put(name, body))).toMatchObject({ kind: "file", name });
    }
    // A folder is no picture either.
    mkdirSync(join(dir, "album.png"));
    expect(a.take(join(dir, "album.png"))?.kind).toBe("file");
  });

  test("a path that isn't absolute is taken for nothing", () => {
    expect(new PickedAttachments().take("relative/a.txt")).toBeUndefined();
  });
});
