import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { peerScratchDir } from "../paths";
import { PEER_SCRATCH_MAX_AGE_MS, PeerScratchKeeper, removePeerScratch, sweepPeerScratch } from "../peer-scratch-keeper";

const homes: string[] = [];
const home = (): string => { const h = mkdtempSync(join(tmpdir(), "moss-peer-keeper-")); homes.push(h); return h; };
afterEach(() => { for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true }); });

const DAY = 24 * 60 * 60 * 1000;
const NOW = 1_800_000_000_000;
function put(h: string, device: string, name: string, ageMs: number, bytes = 10): string {
  const dir = peerScratchDir(h, device);
  mkdirSync(dir, { recursive: true });
  const p = join(dir, name);
  writeFileSync(p, "x".repeat(bytes));
  utimesSync(p, (NOW - ageMs) / 1000, (NOW - ageMs) / 1000);
  return p;
}

describe("what another computer's saved files leave behind", () => {
  test("a file older than three days goes, a newer one stays; one log line with the count", () => {
    const h = home();
    const old = put(h, "dev_a", "old.png", PEER_SCRATCH_MAX_AGE_MS + DAY);
    const fresh = put(h, "dev_a", "new.png", DAY);
    const logs: string[] = [];
    expect(sweepPeerScratch({ home: h, now: () => NOW, log: (l) => logs.push(l) })).toEqual({ files: 1, folders: 0 });
    expect(existsSync(old)).toBe(false);
    expect(existsSync(fresh)).toBe(true);
    expect(logs).toEqual(["[peer-scratch] swept another computers' saved files: 1 file(s) and 0 folder(s) removed"]);
  });

  test("past the size cap the oldest go first, per device; another device's folder is not counted in", () => {
    const h = home();
    const a = put(h, "dev_a", "a.bin", 3 * 60_000, 40);
    const b = put(h, "dev_a", "b.bin", 2 * 60_000, 40);
    const c = put(h, "dev_a", "c.bin", 60_000, 40);
    const other = put(h, "dev_b", "o.bin", 4 * 60_000, 60);
    sweepPeerScratch({ home: h, now: () => NOW, maxBytes: 100 });
    expect([a, b, c, other].map((p) => existsSync(p))).toEqual([false, true, true, true]);
  });

  test("an unpaired device's folder is removed, and no other", () => {
    const h = home();
    const mine = put(h, "dev_a", "a.png", 0);
    const theirs = put(h, "dev_b", "b.png", 0);
    expect(removePeerScratch(h, "dev_a")).toBe(true);
    expect(existsSync(mine)).toBe(false);
    expect(existsSync(peerScratchDir(h, "dev_a"))).toBe(false);
    expect(existsSync(theirs)).toBe(true);
    expect(removePeerScratch(h, "dev_a")).toBe(false);
  });

  test("the keeper sweeps at start (a folder of a device no longer paired goes), and removes the folder when the registry says revoked", () => {
    const h = home();
    const gone = put(h, "dev_gone", "g.png", 0);
    const kept = put(h, "dev_a", "a.png", 0);
    const kept2 = put(h, "dev_b", "b.png", 0);
    let on: ((c: { type: string; id?: string }) => void) | undefined;
    const keeper = new PeerScratchKeeper({ home: h, now: () => NOW });
    keeper.start({ list: () => [{ id: "dev_a" }, { id: "dev_b" }], watch: (fn) => { on = fn; return () => { on = undefined; }; } }, 3_600_000);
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

  test.skipIf(process.platform === "win32")("a link inside the folder is left alone (never followed) and said in the log; an old file beside it still goes", () => {
    const h = home();
    const outside = join(h, "outside.txt");
    writeFileSync(outside, "mine");
    utimesSync(outside, 1, 1);
    const dir = peerScratchDir(h, "dev_a");
    mkdirSync(dir, { recursive: true });
    symlinkSync(outside, join(dir, "link.png"));
    const old = put(h, "dev_a", "old.png", PEER_SCRATCH_MAX_AGE_MS + DAY);
    const logs: string[] = [];
    sweepPeerScratch({ home: h, now: () => NOW, log: (l) => logs.push(l) });
    expect(existsSync(join(dir, "link.png"))).toBe(true);
    expect(existsSync(outside)).toBe(true);
    expect(existsSync(old)).toBe(false);
    expect(logs.some((l) => l.includes("left alone (not regular files): 1 item(s)"))).toBe(true);
  });

  test.skipIf(process.platform === "win32")("a link in place of a device's folder is never followed, by the sweep or by the unpair", () => {
    const h = home();
    const target = join(h, "elsewhere");
    mkdirSync(target);
    const victim = join(target, "keep.txt");
    writeFileSync(victim, "mine");
    utimesSync(victim, 1, 1);
    const dir = peerScratchDir(h, "dev_a");
    mkdirSync(join(dir, ".."), { recursive: true });
    symlinkSync(target, dir);
    sweepPeerScratch({ home: h, now: () => NOW, paired: ["dev_a"] });
    expect(existsSync(victim)).toBe(true);
    removePeerScratch(h, "dev_a");
    expect(existsSync(victim)).toBe(true);
  });
});
