// The speed question for the live folder (measured, never judged): where the holder's own time goes for a mount's write
// and read, on the system this runs on. `writeAt` and `read` are called as a live folder's request reaches them (a peer
// under a write grant, its level, base64 data, this computer's real fence) on a throwaway home, in pieces of 64 KiB,
// 128 KiB, 256 KiB and 1 MiB (8, 8, 4 and 2 calls), one after another as a program's copy sends them; the reads also
// again with up to four in flight, as a kernel's read-ahead sends them through the link. Printed per size: each call's
// time and each phase's (the holder's `phases` seam), and three floors on the same disk: one open with a datasync after
// each piece, an open, write, datasync and close for each piece, and one open with a single datasync at the end. Only the
// bytes are judged: what was written is on disk whole, and what is read back is what was written. Each size runs twice:
// with the fence as the engine builds it (`daemon-parts.ts`: its own canonical form and link walk) and with the tree tests'
// usual one (a canonical form given, so no link walk), since the fence's checks are a large share. It imports the core's
// darwin-only helper so the macOS job runs it too (scripts/platform-tests.ts), beside Linux's shards and the tree jobs.
import { afterAll, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, promises as fsp, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MossFence } from "../../src/fence/fence";
import { personReadRules } from "../../src/fence/person-reads";
import { LocalHolder, type HolderCall, type HolderPhases } from "../../src/tree/holder";
import { hostOs } from "../../src/tree/names";
import { BULK_PER_DEVICE } from "../../src/tree/service";
import { onDarwin } from "../helpers/darwin-only";

const KIB = 1024;
const MIB = 1024 * KIB;
/** Each piece size and the bytes written and read in it: a few calls each, so the row costs about 20 s on a Windows
 *  runner with the engine's fence (each call there about 0.45 s to write and 0.2 s to read, run 48554834100). */
const SIZES = [[64 * KIB, 512 * KIB], [128 * KIB, MIB], [256 * KIB, MIB], [MIB, 2 * MIB]] as const;

const roots: string[] = [];
afterAll(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

type FenceForm = "engine" | "test";

async function setup(form: FenceForm, readRules: string[] = []) {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), "moss-write-phases-")));
  roots.push(base);
  const home = join(base, "me");
  const mossHome = join(home, ".moss");
  mkdirSync(join(home, "work"), { recursive: true });
  mkdirSync(mossHome, { recursive: true });
  const fence = form === "engine"
    ? new MossFence({ home, mossHome })
    : new MossFence({ os: hostOs(), home, mossHome, temp: join(base, "tmp"), canonical: (p) => { try { return realpathSync.native(p); } catch { return p; } } });
  const seen: HolderPhases[] = [];
  const h = new LocalHolder({
    clock: { now: () => Date.now() }, name: () => "Studio", home, os: hostOs(), mossHome, botsRoot: join(mossHome, "bots"), fence,
    level: () => "automatic", fileIdKey: new Uint8Array(32).fill(7), phases: (p) => { seen.push(p); },
    ...(readRules.length === 0 ? {} : { personReads: () => personReadRules({ user: readRules, userHome: home, sdkHome: join(mossHome, "sdk") }) }),
  });
  // The write grant a live folder's command rides (`tree.grant`), on the folder's real path as the holder resolves it.
  const g = h.mountGrants.add({ device: "dev_a", session: "s_1", real: await fsp.realpath(join(home, "work")), folder: "home/Studio/work", level: "automatic" });
  const as = { kind: "peer", device: "dev_a", sessionId: "s_1" } as const;
  const change: HolderCall = { as, level: "automatic", grant: g.id };
  const read: HolderCall = { as };
  return { h, home, mossHome, seen, change, read, t: (...parts: string[]) => ["home/Studio", ...parts].join("/") };
}

const ms = (x: number) => x.toFixed(2);
function summary(xs: readonly number[]): string {
  if (xs.length === 0) return "none";
  const s = [...xs].sort((a, b) => a - b);
  const mean = s.reduce((a, b) => a + b, 0) / s.length;
  return `mean ${ms(mean)} p50 ${ms(s[Math.floor(s.length / 2)]!)} max ${ms(s[s.length - 1]!)}`;
}
/** Each phase's times over the calls, in the order the phases ran. */
function byPhase(calls: readonly HolderPhases[]): string {
  const at = new Map<string, number[]>();
  for (const c of calls) for (const [n, t] of c.phases) at.set(n, [...(at.get(n) ?? []), t]);
  return [...at].map(([n, xs]) => `${n} ${summary(xs)}`).join("; ");
}
const label = (piece: number) => (piece >= MIB ? `${piece / MIB} MiB` : `${piece / KIB} KiB`);
const system = onDarwin ? "macos" : process.platform;
const line = (form: FenceForm, piece: number, what: string) => console.log(`write-phases: ${system} ${form} fence ${label(piece)} pieces: ${what}`);

describe("a live folder's writes and reads on the holder, timed (printed, never judged)", () => {
  for (const form of ["engine", "test"] as const) for (const [piece, TOTAL] of SIZES) {
    test(`${form} fence, ${label(piece)} pieces, ${label(TOTAL)}: every byte written lands, every byte read back is the written one`, async () => {
      const { h, home, seen, change, read, t } = await setup(form);
      const data = randomBytes(TOTAL);
      const n = TOTAL / piece;

      // Through the holder, as a live folder's create and then its writes, one at a time.
      await h.create(t("work", "big.bin"), { ...change, exclusive: true });
      const wall: number[] = [];
      for (let i = 0; i < n; i++) {
        const b64 = data.subarray(i * piece, (i + 1) * piece).toString("base64");
        const t0 = performance.now();
        await h.writeAt(t("work", "big.bin"), i * piece, { encoding: "base64", data: b64 }, change);
        wall.push(performance.now() - t0);
      }
      expect(readFileSync(join(home, "work", "big.bin")).equals(data)).toBe(true);
      await new Promise((r) => setTimeout(r, 0));
      const writes = seen.filter((p) => p.op === "writeAt");
      expect(writes.length).toBe(n);
      line(form, piece, `writeAt ${n} calls in ${ms(wall.reduce((a, b) => a + b, 0))} ms (${((TOTAL / MIB) / (wall.reduce((a, b) => a + b, 0) / 1000)).toFixed(1)} MiB/s): each ${summary(wall)} ms`);
      line(form, piece, `writeAt phases (ms): ${byPhase(writes)}`);

      // Read back through the holder, as a live folder's `mount.read` asks.
      const rwall: number[] = [];
      const back: Buffer[] = [];
      for (let i = 0; i < n; i++) {
        const t0 = performance.now();
        const d = await h.read(t("work", "big.bin"), { ...read, encoding: "base64", offset: i * piece, length: piece });
        rwall.push(performance.now() - t0);
        back.push(Buffer.from(d.encoding === "base64" ? d.data : "", "base64"));
      }
      expect(Buffer.concat(back).equals(data)).toBe(true);
      const reads = seen.filter((p) => p.op === "read");
      expect(reads.length).toBe(n);
      line(form, piece, `read ${n} calls in ${ms(rwall.reduce((a, b) => a + b, 0))} ms: each ${summary(rwall)} ms`);
      line(form, piece, `read phases (ms): ${byPhase(reads)}`);

      // The same reads with up to four in flight, as a live folder's kernel read-ahead sends them (the link service lets
      // four bulk calls of one computer run at once, `BULK_PER_DEVICE`). Each phase is a wall-clock lap, so a lap that
      // awaits the disk also holds whatever another call ran on the engine's one thread meanwhile (its fence check is
      // synchronous): the sum of the calls' fence laps beside the wall time shows how much of it that was.
      const before = seen.length;
      const inFlight: (Buffer | undefined)[] = new Array(n);
      const t1 = performance.now();
      let next = 0;
      await Promise.all(Array.from({ length: Math.min(BULK_PER_DEVICE, n) }, async () => {
        for (let i = next++; i < n; i = next++) {
          const d = await h.read(t("work", "big.bin"), { ...read, encoding: "base64", offset: i * piece, length: piece });
          inFlight[i] = Buffer.from(d.encoding === "base64" ? d.data : "", "base64");
        }
      }));
      const overlapWall = performance.now() - t1;
      expect(Buffer.concat(inFlight.map((b) => b ?? Buffer.alloc(0))).equals(data)).toBe(true);
      const overlapped = seen.slice(before).filter((p) => p.op === "read");
      expect(overlapped.length).toBe(n);
      // One after another, no call ran beside another; four in flight, the first ones each ran beside the other three.
      expect([...writes, ...reads].map((c) => c.beside)).toEqual(new Array(2 * n).fill(0));
      expect(Math.max(...overlapped.map((c) => c.beside))).toBe(Math.min(BULK_PER_DEVICE, n) - 1);
      const fenceSum = overlapped.reduce((a, c) => a + c.phases.filter(([nm]) => nm === "fence").reduce((x, [, v]) => x + v, 0), 0);
      line(form, piece, `read ${Math.min(BULK_PER_DEVICE, n)} in flight: ${n} calls in ${ms(overlapWall)} ms; the calls' fence laps sum to ${ms(fenceSum)} ms; other calls beside each: ${summary(overlapped.map((c) => c.beside))}`);
      line(form, piece, `read ${Math.min(BULK_PER_DEVICE, n)} in flight phases (ms): ${byPhase(overlapped)}`);

      // The floors, on the same disk, the same pieces.
      const floor = join(home, "work", "floor.bin");
      await fsp.writeFile(floor, "");
      const kept: number[] = [];
      const fh = await fsp.open(floor, "r+");
      try {
        for (let i = 0; i < n; i++) {
          const t0 = performance.now();
          await fh.write(data, i * piece, piece, i * piece);
          await fh.datasync();
          kept.push(performance.now() - t0);
        }
      } finally {
        await fh.close();
      }
      expect(readFileSync(floor).equals(data)).toBe(true);
      const each: number[] = [];
      for (let i = 0; i < n; i++) {
        const t0 = performance.now();
        const f = await fsp.open(floor, "r+");
        try {
          await f.write(data, i * piece, piece, i * piece);
          await f.datasync();
        } finally {
          await f.close();
        }
        each.push(performance.now() - t0);
      }
      const t0 = performance.now();
      const once = await fsp.open(floor, "r+");
      try {
        for (let i = 0; i < n; i++) await once.write(data, i * piece, piece, i * piece);
        await once.datasync();
      } finally {
        await once.close();
      }
      const oneSync = performance.now() - t0;
      expect(readFileSync(floor).equals(data)).toBe(true);
      line(form, piece, `floors (ms): one open, write + datasync each ${summary(kept)}; open, write, datasync, close each ${summary(each)}; one open, all written, one datasync ${ms(oneSync)} in all`);
    }, 600_000);
  }
});

describe("a measured holder judges reads as an unmeasured one does", () => {
  test("a read under the person's read rule and a read of a fenced item are refused, an open file reads, and a refused call leaves nothing running beside the next", async () => {
    const { h, home, mossHome, seen, read, t } = await setup("engine", ["Read(~/notes/**)"]);
    mkdirSync(join(home, "notes"), { recursive: true });
    mkdirSync(join(mossHome, "credentials"), { recursive: true });
    writeFileSync(join(home, "notes", "diary.txt"), "ruled out");
    writeFileSync(join(mossHome, "credentials", "c.json"), "fenced");
    writeFileSync(join(home, "work", "open.txt"), "open");
    const refusal = (p: Promise<unknown>) => p.then(() => undefined, (e: unknown) => e as { code?: string; message?: string });
    const ruled = await refusal(h.read(t("notes", "diary.txt"), read));
    console.log(`write-phases: ${system} a read under the person's rule: ${ruled?.code}: ${ruled?.message?.slice(0, 120)}`);
    expect(ruled?.message).toContain("ruled out by a read rule the person set on Studio");
    const fenced = await refusal(h.read(t(".moss", "credentials", "c.json"), read));
    console.log(`write-phases: ${system} a read of a fenced item: ${fenced?.code}: ${fenced?.message?.slice(0, 120)}`);
    expect(fenced?.code).toBe("fenced");
    expect(seen.filter((p) => p.op === "read").length).toBe(0);
    expect(await h.read(t("work", "open.txt"), read)).toEqual({ encoding: "utf8", text: "open" });
    expect(seen.map((p) => [p.op, p.beside])).toEqual([["read", 0]]);
  });
});
