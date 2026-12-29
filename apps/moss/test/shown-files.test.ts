// The files MOSS's window shows, as main has them (main/shown-files.ts): which file is meant, and what the system is given when one is dragged out.
import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { canShow, DragsOut, fileNameOf, FilePreviews, lookAt, SHOWN_TEXT, type FileName } from "../src/main/shown-files";
import { MADE_PAGE_CSP, MADE_PAGE_MAX } from "../../desktop/src/main/ui/app-page";

const dir = mkdtempSync(join(tmpdir(), "moss-shown-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
writeFileSync(join(dir, "Packing list.md"), "Tickets");
const list = { bot: "luna", name: "Packing list.md", kind: "file", path: "notes/Packing list.md" }, sent = { bot: "luna", name: "a.pdf", kind: "file", seq: 7, n: 1 };
const drags = (over: Partial<ConstructorParameters<typeof DragsOut<string>>[0]> = {}) =>
  new DragsOut<string>({ place: async (_b: string, f: FileName) => ("path" in f ? join(dir, basename(f.path)) : undefined), icon: async () => "icon", copies: true, temp: () => dir, ...over });

test("a file is meant by its place in a reply or by its path in the bot's folder; anything else is none", () => {
  expect(fileNameOf(list)).toEqual({ bot: "luna", name: "Packing list.md", file: { path: "notes/Packing list.md" } });
  expect(fileNameOf(sent)).toEqual({ bot: "luna", name: "a.pdf", file: { seq: 7, n: 1 } });
  expect(fileNameOf({ bot: "luna", name: "a.pdf", kind: "file", library: "k.file_1" })).toEqual({ bot: "luna", name: "a.pdf", file: { library: "k.file_1" } });
  for (const none of [undefined, {}, { bot: "luna", name: "x" }, { ...sent, n: 0 }, { ...sent, seq: 1.5 }, { ...list, path: "" }]) expect(fileNameOf(none)).toBeUndefined();
});

test("dragged out of a Mac's window it is a copy under its own name; the file itself stays, and the copies go when MOSS quits", async () => {
  const d = drags();
  expect(d.start(list)).toBeUndefined();
  expect(await d.ready(list)).toBe(true);
  const out = d.start(list)!;
  expect([basename(out.file), out.icon, out.file === join(dir, "Packing list.md")]).toEqual(["Packing list.md", "icon", false]);
  expect(readFileSync(out.file, "utf8")).toBe("Tickets");
  // The next press leaves a copy that was dragged where it is: whoever took it may still be reading.
  await d.ready(list);
  expect(existsSync(out.file)).toBe(true);
  d.end();
  expect(readdirSync(dir)).toEqual(["Packing list.md"]);
});

test("where the system only copies, it is given the file itself", async () => {
  const d = drags({ copies: false });
  await d.ready(list);
  expect(d.start(list)).toEqual({ file: join(dir, "Packing list.md"), icon: "icon" });
});

test("one that isn't here, or another than the one pressed, isn't handed to the system", async () => {
  const d = drags({ copies: false });
  expect(await d.ready(sent)).toBe(false);
  expect(d.start(sent)).toBeUndefined();
  await d.ready(list);
  expect(d.start(sent)).toBeUndefined();
});

test("a file's page shows a text as it is, of a document what the system draws of it, and of anything else nothing: it isn't even got", async () => {
  const drawn: string[] = [], draw = async (p: string) => { drawn.push(basename(p)); return "data:image/png;base64,AA"; };
  writeFileSync(join(dir, "Trip plan.pdf"), "%PDF"); writeFileSync(join(dir, "Photos.zip"), "PK");
  expect(await lookAt(join(dir, "Packing list.md"), draw)).toEqual({ text: "Tickets" });
  expect(await lookAt(join(dir, "Trip plan.pdf"), draw)).toEqual({ picture: "data:image/png;base64,AA" });
  expect(await lookAt(join(dir, "Photos.zip"), draw)).toEqual({});
  expect([drawn, ["a.md", "a.pdf", "a.zip", "a.mp4", "a", "a.HTM", "a.wav", "a.gif"].map(canShow)]).toEqual([["Trip plan.pdf"], [true, true, false, true, false, true, true, true]]);
});

test("a tab serves a whole page with Code's file policy and size limit until it closes", async () => {
  const views = new FilePreviews(), path = join(dir, "Weekend.html"), html = "<h1>Saturday</h1>";
  writeFileSync(path, html);
  const { page, text } = await views.show(path, async () => undefined);
  expect(text).toBe(html);
  const response = views.pages.serve(page!);
  expect(await response.text()).toBe(html);
  expect(response.headers.get("content-security-policy")).toBe(MADE_PAGE_CSP + "; frame-ancestors moss-app:");
  views.drop(page!);
  expect(views.pages.has(page!)).toBe(false);
  // One too large to be shown as a page is there as its source, as far as a text's page goes.
  writeFileSync(path, Buffer.alloc(MADE_PAGE_MAX + 1, "a"));
  expect(await views.show(path, async () => undefined)).toEqual({ text: "a".repeat(SHOWN_TEXT) });
});

test("a film, a sound and an original GIF are served by range for the life of the tab", async () => {
  const views = new FilePreviews();
  for (const [name, type] of [["Clip.webm", "video/webm"], ["Note.wav", "audio/wav"], ["Loop.GIF", "image/gif"]] as const) {
    const path = join(dir, name);
    writeFileSync(path, "abcdefgh");
    const { media } = await views.show(path, async () => undefined);
    expect(media?.mediaType).toBe(type);
    const request = new Request(media!.url, { headers: { Range: "bytes=2-5" } });
    const response = views.serve(request, {})!;
    expect([response.status, response.headers.get("Content-Type"), await response.text()]).toEqual([206, type, "cdef"]);
    views.drop(media!.url);
    expect(views.serve(request, {})?.status).toBe(403);
  }
});

test("a text's page reads whatever wrote it: a Japanese Excel's CSV and its Unicode text", async () => {
  const dir = mkdtempSync(join(tmpdir(), "moss-shown-encoding-"));
  try {
    // "品名,数量" in Shift_JIS, and in UTF-16 with its first two bytes.
    writeFileSync(join(dir, "stock.csv"), new Uint8Array([0x95, 0x69, 0x96, 0xbc, 0x2c, 0x90, 0x94, 0x97, 0xca]));
    writeFileSync(join(dir, "stock.txt"), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("品名,数量", "utf16le")]));
    for (const name of ["stock.csv", "stock.txt"]) expect(await lookAt(join(dir, name), async () => undefined)).toEqual({ text: "品名,数量" });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
