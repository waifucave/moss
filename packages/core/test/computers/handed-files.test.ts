// A host half's tool hands back a large file by path (an MCP `resource_link` with a `file:` address into its own temp
// folder): `handedFile` checks it where the plugin is known, `saveFiles` moves it where an embedded file would go, and a
// `file:` link never reaches the model as it is. Real files in a temp folder; the holder's write is a fake that makes the
// destination file the way the real one does.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { SAVED_FILE_EXT, handedFile, placeFile, saveFiles, saveHandedFiles, withoutFileLinks, type McpContent, type McpResult } from "../../src/computers/mcp";
import { FILE_EXT_BY_TYPE } from "@waifucave/moss-plugin-sdk";
import { writePeerFile } from "../../src/bots/peer-files";
import { NoRoomToCopy } from "../../src/computers/copy-room";
import { localMcpRunner } from "../../src/runtime-sdk/turn-loop/plugin-mcp";
import { JUDGED } from "../tree/here-support";

const root = mkdtempSync(join(tmpdir(), "handed-files-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let n = 0;
/** A plugin's temp folder with a file in it, and the folder the session's scratch is. */
function world() {
  const dir = join(root, `w${n++}`);
  const tmp = join(dir, "plugin-tmp");
  const scratch = join(dir, "scratch");
  mkdirSync(tmp, { recursive: true });
  mkdirSync(scratch, { recursive: true });
  const file = (name: string, text = "media bytes") => {
    const p = join(tmp, name);
    writeFileSync(p, text);
    return p;
  };
  return { dir, tmp, scratch, file };
}
const link = (path: string, extra: Record<string, unknown> = {}): McpContent => ({ type: "resource_link", uri: pathToFileURL(path).toString(), name: "clip", mimeType: "video/mp4", ...extra });
const textOf = (r: McpResult) => r.content.map((c) => (c as { text?: string }).text);
const as = { kind: "session", sessionId: "b_alpha", sessionKind: "bot", bot: "alpha" } as const;
/** A holder whose write makes the file where the tree path says, as the real one does (the fence is its own tests'). */
const holderFor = (scratch: string, writes: string[] = []) => ({
  write: async (path: string, _d: unknown, _c: unknown) => { writes.push(path); writeFileSync(join(scratch, path.split("/").pop()!), ""); },
  realPathOf: (p: string) => join(scratch, p.split("/").pop()!),
}) as never;

describe("a file handed back by path", () => {
  test("a file in the plugin's own temp folder is moved into the session's scratch and the result names its path", async () => {
    const w = world();
    const src = w.file("a.mp4");
    const checked = handedFile(link(src), w.tmp);
    expect(checked.type).toBe("resource_link");
    const writes: string[] = [];
    const r = await saveFiles(holderFor(w.scratch, writes), { content: [checked] }, () => "home/Studio/scratch", "call_1", as, JUDGED);
    expect(textOf(r)).toEqual(["Saved a file to home/Studio/scratch/call_1-0-clip.mp4"]);
    expect(writes).toEqual(["home/Studio/scratch/call_1-0-clip.mp4"]);
    expect(readFileSync(join(w.scratch, "call_1-0-clip.mp4"), "utf8")).toBe("media bytes");
    expect(existsSync(src)).toBe(false);
  });

  test("the same with a saveTo folder, and the name is the one an embedded file gets", async () => {
    const w = world();
    const checked = handedFile(link(w.file("b.bin"), { mimeType: "video/webm" }), w.tmp);
    const embedded = { type: "resource", resource: { uri: "file:///x/clip.webm", mimeType: "video/webm", blob: "AAAA" } };
    const r = await saveFiles(holderFor(w.scratch), { content: [checked, embedded] }, "home/Studio/designs", "call_2", as, JUDGED);
    expect(textOf(r)).toEqual(["Saved a file to home/Studio/designs/call_2-0-clip.webm", "Saved a file to home/Studio/designs/call_2-1-clip.webm"]);
  });

  test("a file outside its temp folder is not saved and the result says why", async () => {
    const w = world();
    const outside = join(w.dir, "outside.mp4");
    writeFileSync(outside, "secret");
    const item = handedFile(link(outside), w.tmp);
    expect(item).toEqual({ type: "text", text: "A file the tool returned wasn't saved: it isn't inside the plugin's own temp folder" });
    const r = await saveFiles(holderFor(w.scratch), { content: [item] }, "home/Studio/s", "call_3", as, JUDGED);
    expect(textOf(r)).toEqual(["A file the tool returned wasn't saved: it isn't inside the plugin's own temp folder"]);
    expect(readFileSync(outside, "utf8")).toBe("secret");
    // `..` out of the folder is the same as outside it; so is a name that only starts like it.
    expect((handedFile(link(`${w.tmp}/../outside.mp4`), w.tmp) as { text: string }).text).toContain("isn't inside");
    expect((handedFile(link(`${w.tmp}-other/x.mp4`), w.tmp) as { text: string }).text).toContain("isn't inside");
  });

  test.skipIf(process.platform === "win32")("a link on the way is refused: a link to a file, and a folder that is a link", async () => {
    const w = world();
    const target = join(w.dir, "target.mp4");
    writeFileSync(target, "x");
    symlinkSync(target, join(w.tmp, "l.mp4"));
    expect((handedFile(link(join(w.tmp, "l.mp4")), w.tmp) as { text: string }).text).toContain("a link is on the way");
    mkdirSync(join(w.dir, "real-folder"));
    writeFileSync(join(w.dir, "real-folder", "f.mp4"), "x");
    symlinkSync(join(w.dir, "real-folder"), join(w.tmp, "folder-link"));
    expect((handedFile(link(join(w.tmp, "folder-link", "f.mp4")), w.tmp) as { text: string }).text).toContain("a link is on the way");
    // A second name for a file (a hard link) is not taken either.
    linkSync(target, join(w.tmp, "h.mp4"));
    expect((handedFile(link(join(w.tmp, "h.mp4")), w.tmp) as { text: string }).text).toContain("more than one name");
    expect(existsSync(target)).toBe(true);
  });

  test("a folder is refused, and so is a file that isn't there", () => {
    const w = world();
    mkdirSync(join(w.tmp, "sub"));
    expect((handedFile(link(join(w.tmp, "sub")), w.tmp) as { text: string }).text).toContain("isn't a regular file");
    expect((handedFile(link(w.tmp), w.tmp) as { text: string }).text).toContain("temp folder itself");
    expect((handedFile(link(join(w.tmp, "nope.mp4")), w.tmp) as { text: string }).text).toContain("isn't there");
  });

  // A sparse file: the size is the file's, the disk holds almost none of it. The same disk, so a rename: no size limit.
  test.skipIf(process.platform === "win32")("a file over 2 GiB on the same disk is taken and moved by a rename", async () => {
    const w = world();
    const src = w.file("huge.mp4", "");
    truncateSync(src, 2 * 1024 ** 3 + 1);
    const checked = handedFile(link(src), w.tmp);
    expect(checked.type).toBe("resource_link");
    const r = await saveFiles(holderFor(w.scratch), { content: [checked] }, () => "home/Studio/scratch", "call_big", as, JUDGED);
    expect(textOf(r)).toEqual(["Saved a file to home/Studio/scratch/call_big-0-clip.mp4"]);
    expect(statSync(join(w.scratch, "call_big-0-clip.mp4")).size).toBe(2 * 1024 ** 3 + 1);
    expect(existsSync(src)).toBe(false);
  });

  test("a copy across disks that wouldn't fit is refused naming both sizes, and nothing is written or removed", async () => {
    const w = world();
    const src = w.file("cross.mp4", "x".repeat(5000));
    const dest = join(w.scratch, "cross-out.mp4");
    const exdev = async () => { throw Object.assign(new Error("cross-device"), { code: "EXDEV" }); };
    const err = await placeFile(src, dest, { rename: exdev as never, free: () => 1000 }).catch((e) => e);
    expect(err).toBeInstanceOf(NoRoomToCopy);
    expect(err.message).toBe("it is 4.9 KB and would have to be copied to another disk, which has 1000 bytes free");
    expect(existsSync(dest)).toBe(false);
    expect(existsSync(src)).toBe(true);
    // With room for it the copy is made and the source removed.
    await placeFile(src, dest, { rename: exdev as never, free: () => 1_000_000 });
    expect(readFileSync(dest, "utf8")).toBe("x".repeat(5000));
    expect(existsSync(src)).toBe(false);
  });

  test("a link from a process that isn't a plugin's own host half is refused", () => {
    expect((handedFile(link("/tmp/x.mp4"), undefined) as { text: string }).text).toContain("plugin's own host half");
    expect((handedFile({ type: "resource_link", uri: "file://other-host/x.mp4" }, "/tmp") as { text: string }).text).toContain("this environment's own files");
  });

  test("an https resource_link passes through unchanged", async () => {
    const w = world();
    const web: McpContent = { type: "resource_link", uri: "https://example.com/a.mp4", name: "a" };
    expect(handedFile(web, w.tmp)).toBe(web);
    expect((await saveFiles(holderFor(w.scratch), { content: [web] }, "home/Studio/s", "call_4", as, JUDGED)).content).toEqual([web]);
  });

  test("a raw file: link never reaches the model: one nothing checked is said not to be saved", async () => {
    const w = world();
    const raw = link(w.file("c.mp4"));
    const r = await saveFiles(holderFor(w.scratch), { content: [raw] }, "home/Studio/s", "call_5", as, JUDGED);
    expect(textOf(r)).toEqual(["A file the tool returned wasn't saved: this environment didn't take it from a plugin's own host half"]);
    expect(JSON.stringify(r)).not.toContain("file:");
    // An item that looks like a checked one (a copy of it) is no better than a raw link.
    const checked = handedFile(link(w.file("d.mp4")), w.tmp);
    const forged = JSON.parse(JSON.stringify(checked)) as McpContent;
    expect(textOf(await saveFiles(holderFor(w.scratch), { content: [forged] }, "home/Studio/s", "call_6", as, JUDGED))[0]).toContain("wasn't saved");
  });

  test("another environment's call: the file is moved into the peer's own folder", async () => {
    const w = world();
    const peer = join(w.dir, "peer-0123456789abcdef01234567");
    mkdirSync(peer);
    const checked = handedFile(link(w.file("e.mp4")), w.tmp);
    const r = await saveFiles({} as never, { content: [checked] }, "home/Studio/.moss/peer-files/peer-x", "call_7", { kind: "peer", device: "d1" } as never, undefined, false, (name, file) => writePeerFile(peer, name, file));
    expect(textOf(r)).toEqual(["Saved a file to home/Studio/.moss/peer-files/peer-x/call_7-0-clip.mp4"]);
    expect(readFileSync(join(peer, "call_7-0-clip.mp4"), "utf8")).toBe("media bytes");
    expect(existsSync(join(w.tmp, "e.mp4"))).toBe(false);
  });

  test("the no-router path moves it too, and with no folder says so; a raw link never goes through", async () => {
    const w = world();
    const checked = handedFile(link(w.file("f.mp4")), w.tmp);
    const r = await saveHandedFiles({ content: [checked] }, () => ({ real: w.scratch, tree: "home/Studio/scratch/" }), "call_8");
    expect(textOf(r)).toEqual(["Saved a file to home/Studio/scratch/call_8-0-clip.mp4"]);
    expect(readFileSync(join(w.scratch, "call_8-0-clip.mp4"), "utf8")).toBe("media bytes");
    const again = handedFile(link(w.file("g.mp4")), w.tmp);
    expect(textOf(await saveHandedFiles({ content: [again] }, undefined, "call_9"))[0]).toContain("no folder to save it in");
    // Through the runner the daemon builds when it has no node.
    const mcp = { fields: () => ({}), call: async () => ({ content: [handedFile(link(w.file("h.mp4")), w.tmp)] }) } as never;
    const out = await localMcpRunner(mcp, () => "Studio", { scratch: () => ({ real: w.scratch, tree: "home/Studio/scratch" }) }).run("s", "t", {}, { session: "b_alpha", as, callId: "call_10" });
    expect(textOf(out.result as McpResult)).toEqual(["Saved a file to home/Studio/scratch/call_10-0-clip.mp4"]);
    expect(readFileSync(join(w.scratch, "call_10-0-clip.mp4"), "utf8")).toBe("media bytes");
    const bare = await localMcpRunner({ fields: () => ({}), call: async () => ({ content: [link("/etc/hosts")] }) } as never, () => "Studio").run("s", "t", {}, { session: "b_alpha", as, callId: "call_11" });
    expect(JSON.stringify(bare.result)).not.toContain("file:");
  });

  test("another environment's answer has its file: links taken out; other links and items stay", () => {
    const web: McpContent = { type: "resource_link", uri: "https://example.com/a.mp4", name: "a" };
    const r = withoutFileLinks({ content: [{ type: "text", text: "ok" }, link("/Users/x/secret.mp4"), web] });
    expect(JSON.stringify(r)).not.toContain("file:");
    expect(r.content[2]).toBe(web);
    expect(textOf(r)[1]).toContain("wasn't saved");
    const plain: McpResult = { content: [{ type: "text", text: "ok" }] };
    expect(withoutFileLinks(plain)).toBe(plain);
  });

  test("a result's other items and a text item are left as they were", async () => {
    const w = world();
    const mixed: McpResult = { content: [{ type: "text", text: "done" }, handedFile(link(w.file("i.mp4")), w.tmp), { type: "image", data: "AAAA", mimeType: "image/png" }] };
    const r = await saveFiles(holderFor(w.scratch), mixed, "home/Studio/s", "call_12", as, JUDGED);
    expect(textOf(r)).toEqual(["done", "Saved a file to home/Studio/s/call_12-0-clip.mp4", "Saved an image to home/Studio/s/call_12-1.png"]);
  });

  test("a video/mp2t file is saved with .ts, and every type the web plugin names has its extension, from the one table", async () => {
    const w = world();
    const checked = handedFile(link(w.file("seg.bin"), { mimeType: "video/mp2t", name: "stream" }), w.tmp);
    const r = await saveFiles(holderFor(w.scratch), { content: [checked] }, "home/Studio/s", "call_20", as, JUDGED);
    expect(textOf(r)).toEqual(["Saved a file to home/Studio/s/call_20-0-stream.ts"]);
    for (const [type, ext] of [["video/x-matroska", ".mkv"], ["video/mpeg", ".mpg"], ["video/ogg", ".ogv"], ["image/avif", ".avif"], ["image/bmp", ".bmp"], ["image/tiff", ".tiff"], ["audio/webm", ".weba"]] as const) expect(SAVED_FILE_EXT[type]).toBe(ext);
    expect(Object.entries(FILE_EXT_BY_TYPE).every(([t, e]) => SAVED_FILE_EXT[t] === `.${e}`)).toBe(true);
  });

  test("a handed file refused by the judge is deleted", async () => {
    const w = world();
    const src = w.file("j.mp4");
    const checked = handedFile(link(src), w.tmp);
    const refusing = { judge: async () => { throw new Error("refused"); } };
    const judged = (await import("../../src/tree/here-judge")).mintHereJudge("x", refusing.judge);
    await expect(saveFiles(holderFor(w.scratch), { content: [checked] }, "home/Studio/s", "call_21", as, judged)).rejects.toThrow("refused");
    expect(existsSync(src)).toBe(false);
  });

  test("a handed file with no scratch folder is deleted", async () => {
    const w = world();
    const src = w.file("k.mp4");
    const r = await saveHandedFiles({ content: [handedFile(link(src), w.tmp)] }, undefined, "call_22");
    expect(textOf(r)[0]).toContain("no folder to save it in");
    expect(existsSync(src)).toBe(false);
  });

  test("a failed move deletes the source", async () => {
    const w = world();
    const src = w.file("m.mp4");
    const r = await saveHandedFiles({ content: [handedFile(link(src), w.tmp)] }, () => ({ real: join(w.dir, "no-such-folder") }), "call_23");
    expect(textOf(r)[0]).toContain("couldn't be moved");
    expect(existsSync(src)).toBe(false);
  });

  test("on Windows a path in another case or by a short name is still inside the temp folder; one outside it is not", () => {
    const w = world();
    const src = w.file("n.mp4");
    const alias = join(w.dir, "PLUGIN~1", "N~1.MP4");
    const realpath = (p: string) => (p === alias ? src : p);
    expect(handedFile(link(alias), w.tmp, { win32: true, realpath }).type).toBe("resource_link");
    const elsewhere = join(w.dir, "OTHER~1", "x.mp4");
    writeFileSync(join(w.dir, "outside.mp4"), "x");
    const toOutside = (p: string) => (p === elsewhere ? join(w.dir, "outside.mp4") : p);
    expect((handedFile(link(elsewhere), w.tmp, { win32: true, realpath: toOutside }) as { text: string }).text).toContain("isn't inside");
    // The folder's own name in another case matches on Windows only.
    const upper = join(w.dir, "PLUGIN-TMP", "n.mp4");
    expect(handedFile(link(upper), w.tmp, { win32: true, realpath: (p) => (p === upper ? src : p) }).type).toBe("resource_link");
  });

  test("on Windows a path outside the temp folder that does not exist is outside, not missing", () => {
    const w = world();
    const gone = (_p: string): string => { throw new Error("ENOENT"); };
    const r = (p: string) => (p === w.tmp ? w.tmp : gone(p));
    expect((handedFile(link(`${w.tmp}-other/x.mp4`), w.tmp, { win32: true, realpath: r }) as { text: string }).text).toContain("isn't inside");
    // Inside by name and missing is still missing.
    expect((handedFile(link(join(w.tmp, "nope.mp4")), w.tmp, { win32: true, realpath: r }) as { text: string }).text).toContain("isn't there");
  });
});
