import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { savedFileName } from "../../computers/mcp";
import { peerFilesDir } from "../paths";
import { PEER_FILES_MAX_AGE_MS, PeerFilesKeeper, ensurePeerFolder, removePeerFiles, sweepPeerFiles, writePeerFile } from "../peer-files";

const homes: string[] = [];
const home = (): string => { const h = mkdtempSync(join(tmpdir(), "moss-peer-files-")); homes.push(h); return h; };
afterEach(() => { for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true }); });

const DAY = 24 * 60 * 60 * 1000;
const NOW = 1_800_000_000_000;
function put(h: string, device: string, name: string, ageMs: number, bytes = 10): string {
  const dir = peerFilesDir(h, device);
  mkdirSync(dir, { recursive: true });
  const p = join(dir, name);
  writeFileSync(p, "x".repeat(bytes));
  utimesSync(p, (NOW - ageMs) / 1000, (NOW - ageMs) / 1000);
  return p;
}
/** A folder of the person's own with an old file, the thing no sweep may ever touch through a link. */
function victim(h: string): { dir: string; file: string } {
  const dir = join(h, "Documents");
  mkdirSync(dir);
  const file = join(dir, "taxes.txt");
  writeFileSync(file, "mine");
  utimesSync(file, 1, 1);
  return { dir, file };
}
const posix = process.platform !== "win32";

describe("what another environment's saved files leave behind, kept by the engine alone", () => {
  test("a file older than three days goes, a newer one stays; one log line with the count", () => {
    const h = home();
    const old = put(h, "dev_a", "old.png", PEER_FILES_MAX_AGE_MS + DAY);
    const fresh = put(h, "dev_a", "new.png", DAY);
    const logs: string[] = [];
    expect(sweepPeerFiles({ home: h, now: () => NOW, log: (l) => logs.push(l) })).toEqual({ files: 1, folders: 0 });
    expect(existsSync(old)).toBe(false);
    expect(existsSync(fresh)).toBe(true);
    expect(logs).toEqual(["[peer-files] swept another environments' saved files: 1 file(s) and 0 folder(s) removed"]);
  });

  test("past the size cap the oldest go first, per device; another device's folder is not counted in", () => {
    const h = home();
    const a = put(h, "dev_a", "a.bin", 3 * 60_000, 40);
    const b = put(h, "dev_a", "b.bin", 2 * 60_000, 40);
    const c = put(h, "dev_a", "c.bin", 60_000, 40);
    const other = put(h, "dev_b", "o.bin", 4 * 60_000, 60);
    sweepPeerFiles({ home: h, now: () => NOW, maxBytes: 100 });
    expect([a, b, c, other].map((p) => existsSync(p))).toEqual([false, true, true, true]);
  });

  test("an unpaired device's folder is removed entry by entry, and no other", () => {
    const h = home();
    const mine = put(h, "dev_a", "a.png", 0);
    const theirs = put(h, "dev_b", "b.png", 0);
    expect(removePeerFiles(h, "dev_a")).toBe(true);
    expect(existsSync(mine)).toBe(false);
    expect(existsSync(peerFilesDir(h, "dev_a"))).toBe(false);
    expect(existsSync(theirs)).toBe(true);
    expect(removePeerFiles(h, "dev_a")).toBe(false);
  });

  test("the keeper sweeps at start (a folder of a device no longer paired goes, this device's own id is not a peer), and removes the folder when the registry says revoked", () => {
    const h = home();
    const gone = put(h, "dev_gone", "g.png", 0);
    const kept = put(h, "dev_a", "a.png", 0);
    const kept2 = put(h, "dev_b", "b.png", 0);
    let on: ((c: { type: string; id?: string }) => void) | undefined;
    const keeper = new PeerFilesKeeper({ home: h, now: () => NOW });
    keeper.start({ list: () => [{ id: "self" }, { id: "dev_a" }, { id: "dev_b" }], self: () => ({ id: "self" }), watch: (fn) => { on = fn; return () => { on = undefined; }; } }, 3_600_000);
    expect(existsSync(gone)).toBe(false);
    expect(existsSync(kept)).toBe(true);
    on!({ type: "changed" });
    expect(existsSync(kept2)).toBe(true);
    on!({ type: "revoked", id: "dev_b" });
    expect(existsSync(kept2)).toBe(false);
    expect(existsSync(kept)).toBe(true);
    keeper.stop();
    expect(on).toBeUndefined();
  });

  test("an empty or not-yet-loaded registry removes NOTHING: no folder goes for being unpaired, and one line says so", () => {
    const h = home();
    const mine = put(h, "dev_a", "a.png", 0);
    const logs: string[] = [];
    for (const keeper of [new PeerFilesKeeper({ home: h, now: () => NOW, log: (l) => logs.push(l) })]) {
      keeper.start({ list: () => [{ id: "self" }], self: () => ({ id: "self" }), watch: () => () => {} }, 3_600_000);
      keeper.stop();
    }
    sweepPeerFiles({ home: h, now: () => NOW, paired: [] });
    expect(existsSync(mine)).toBe(true);
    expect(logs).toEqual(["[peer-files] no other paired device is listed, so no saved folder was removed for being unpaired"]);
  });

  test("a bot-made peer-<hex> folder in scratch/_/ is ignored entirely: the keeper works only under peer-files/", () => {
    const h = home();
    const decoy = join(h, "scratch", "_", `peer-${"a".repeat(24)}`);
    mkdirSync(decoy, { recursive: true });
    const f = join(decoy, "old.png");
    writeFileSync(f, "x");
    utimesSync(f, 1, 1);
    put(h, "dev_a", "a.png", 0);
    sweepPeerFiles({ home: h, now: () => NOW, paired: ["dev_a"] });
    expect(existsSync(f)).toBe(true);
    expect(existsSync(decoy)).toBe(true);
  });

  test.skipIf(!posix)("a link inside the folder is left alone (never followed) and said in the log; an old file beside it still goes", () => {
    const h = home();
    const v = victim(h);
    const dir = peerFilesDir(h, "dev_a");
    mkdirSync(dir, { recursive: true });
    symlinkSync(v.file, join(dir, "link.png"));
    symlinkSync(v.dir, join(dir, "sub"));
    const old = put(h, "dev_a", "old.png", PEER_FILES_MAX_AGE_MS + DAY);
    const logs: string[] = [];
    sweepPeerFiles({ home: h, now: () => NOW, log: (l) => logs.push(l) });
    expect(existsSync(join(dir, "link.png"))).toBe(true);
    expect(existsSync(v.file)).toBe(true);
    expect(existsSync(old)).toBe(false);
    expect(logs.some((l) => l.includes("left alone (not regular files): 2 item(s)"))).toBe(true);
  });

  test.skipIf(!posix)("a link swapped in at the device's folder is never followed: not by the sweep, the unpair or a save", () => {
    const h = home();
    const v = victim(h);
    mkdirSync(join(h, "peer-files"), { recursive: true });
    symlinkSync(v.dir, peerFilesDir(h, "dev_a"));
    sweepPeerFiles({ home: h, now: () => NOW, paired: ["dev_b"] });
    expect(existsSync(v.file)).toBe(true);
    expect(removePeerFiles(h, "dev_a")).toBe(false);
    expect(existsSync(v.file)).toBe(true);
    expect(() => ensurePeerFolder(h, "dev_a")).toThrow("not a plain folder");
  });

  test.skipIf(!posix)("a link swapped in at a subfolder of an unpaired device's folder is not followed when it is emptied", () => {
    const h = home();
    const v = victim(h);
    const dir = peerFilesDir(h, "dev_a");
    mkdirSync(join(dir, "sub0"), { recursive: true });
    symlinkSync(v.dir, join(dir, "sub"));
    put(h, "dev_a", "a.png", 0);
    expect(removePeerFiles(h, "dev_a")).toBe(false);
    expect(existsSync(v.file)).toBe(true);
    expect(existsSync(join(dir, "a.png"))).toBe(false);
    sweepPeerFiles({ home: h, now: () => NOW, paired: ["dev_b"] });
    expect(existsSync(v.file)).toBe(true);
  });

  test.skipIf(!posix)("a save never overwrites a name and never writes through a link at its name", () => {
    const h = home();
    const v = victim(h);
    const dir = ensurePeerFolder(h, "dev_a");
    writePeerFile(dir, "call_1-0.png", { base64: true, data: "AAAA" });
    expect(readFileSync(join(dir, "call_1-0.png")).length).toBe(3);
    expect(() => writePeerFile(dir, "call_1-0.png", { base64: false, data: "other" })).toThrow();
    symlinkSync(v.file, join(dir, "call_2-0.png"));
    expect(() => writePeerFile(dir, "call_2-0.png", { base64: false, data: "overwritten" })).toThrow();
    expect(readFileSync(v.file, "utf8")).toBe("mine");
    expect(() => writePeerFile(dir, "../escape.png", { base64: false, data: "x" })).toThrow("not a name");
  });

  test("a connector's file keeps its name in any language and its own kind, and the name is still one plain name", () => {
    const of = (uri: string, mimeType?: string) => savedFileName("call_1", 0, { type: "resource", resource: { uri, mimeType, blob: "AAAA" } } as never);
    const sheet = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
    expect(of("https://example.com/%E8%A6%8B%E7%A9%8D%E6%9B%B8.xlsx", sheet)).toBe("call_1-0-見積書.xlsx");
    // Written the Mac's way, in two parts, it is one letter here.
    expect(of("https://example.com/U%CC%88bersicht.zip", "application/zip")).toBe("call_1-0-Übersicht.zip");
    expect(of("https://example.com/no-kind-named")).toBe("call_1-0-no-kind-named.bin");
    const hostile = of("https://example.com/..%2F..%2F.%E2%80%AEfdp%00%20a.pdf", "application/pdf");
    expect(hostile).toMatch(/^call_1-0-[\p{L}\p{M}\p{N}_-]+\.pdf$/u);
    // Long in any script, it is still a name a disk takes (255 bytes), and the other computer's folder takes it.
    const long = of(`https://example.com/${encodeURIComponent("長".repeat(200))}.pdf`, "application/pdf");
    expect(Buffer.byteLength(long)).toBeLessThanOrEqual(160);
    // A letter of two units at the cut goes whole or not at all.
    const halved = of(`https://example.com/${encodeURIComponent("a".repeat(59) + "\u{20BB7}b")}.pdf`, "application/pdf");
    expect(halved).toBe(`call_1-0-${"a".repeat(59)}\u{20BB7}.pdf`);
    const h = home();
    const dir = ensurePeerFolder(h, "dev_a");
    for (const name of [long, halved, hostile, "call_1-0-見積書.xlsx"]) writePeerFile(dir, name, { base64: true, data: "AAAA" });
    for (const name of ["../escape.png", ".hidden", "a/b.png", "a\\b.png", ""]) expect(() => writePeerFile(dir, name, { base64: false, data: "x" })).toThrow("not a name");
  });

  test.skipIf(!posix)("a file handed back by path is moved in under its name, never over an existing name or through a link, and its old name goes", () => {
    const h = home();
    const v = victim(h);
    const dir = ensurePeerFolder(h, "dev_a");
    const from = join(h, "handed.mp4");
    writeFileSync(from, "media");
    writePeerFile(dir, "call_1-0-clip.mp4", { base64: false, data: "", from });
    expect(readFileSync(join(dir, "call_1-0-clip.mp4"), "utf8")).toBe("media");
    expect(existsSync(from)).toBe(false);
    const again = join(h, "again.mp4");
    writeFileSync(again, "second");
    expect(() => writePeerFile(dir, "call_1-0-clip.mp4", { base64: false, data: "", from: again })).toThrow();
    symlinkSync(v.file, join(dir, "call_2-0-clip.mp4"));
    expect(() => writePeerFile(dir, "call_2-0-clip.mp4", { base64: false, data: "", from: again })).toThrow();
    expect(readFileSync(v.file, "utf8")).toBe("mine");
    expect(existsSync(again)).toBe(true);
  });
});
