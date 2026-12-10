// How many times one holder call builds the fence's fenced set (`MossFence.fencedSet`) and resolves a path on the disk
// (its `canonical`), today: a mount's writeAt and read, a remove, a move and a listing of 300 entries, each as a peer
// under a write grant on a throwaway home. Printed, never judged: the speed lane reads it before and after its change.
// The fence is the engine's (`daemon-parts.ts`) with a counting canonical form; since a fence given its own canonical
// walks no links unless told, it is given the engine's link walk (`linksOnTheWay`) too. Only what each call does to the
// files is checked. It imports the core's darwin-only helper so the macOS job runs it too (scripts/platform-tests.ts).
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Caller } from "@waifucave/moss-protocol";
import type { FencedPath } from "../../src/contracts/fence";
import { canonicalPath, linksOnTheWay } from "../../src/fence/canonical";
import { MossFence } from "../../src/fence/fence";
import { LocalHolder, type HolderCall } from "../../src/tree/holder";
import { hostOs } from "../../src/tree/names";
import { onDarwin } from "../helpers/darwin-only";

const temps: string[] = [];
afterAll(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });

/** The engine's fence, counting its fenced-set builds (every one: the holder's and the fence's own) and its path walks. */
class CountingFence extends MossFence {
  builds = 0;
  override fencedSet(): readonly FencedPath[] {
    this.builds++;
    return super.fencedSet();
  }
}

test("fence builds per holder call, today (printed, never judged)", async () => {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), "fc1-builds-")));
  temps.push(base);
  const home = join(base, "u");
  const mossHome = join(home, ".moss");
  mkdirSync(join(home, "work", "many"), { recursive: true });
  mkdirSync(join(mossHome, "bots", "luna", "memory"), { recursive: true });
  for (let i = 0; i < 300; i++) writeFileSync(join(home, "work", "many", `f${String(i).padStart(3, "0")}`), `file ${i}\n`);
  writeFileSync(join(home, "work", "a.txt"), "alpha");
  writeFileSync(join(home, "work", "gone.txt"), "gone");
  let canonicals = 0;
  const fence = new CountingFence({
    home, mossHome, bots: ["luna"], temp: join(base, "t"), instructionsOf: (bot) => [bot],
    canonical: (p) => { canonicals++; return canonicalPath(p); },
    linksOf: (p) => linksOnTheWay(p),
  });
  const h = new LocalHolder({
    clock: { now: () => 1_800_000_000_000 }, name: () => "Studio", home, os: hostOs(), mossHome, botsRoot: join(mossHome, "bots"), fence,
    level: () => "automatic", fileIdKey: new Uint8Array(32).fill(7),
  });
  const g = h.mountGrants.add({ device: "dev_a", session: "s_a", real: realpathSync.native(join(home, "work")), folder: "home/Studio/work", level: "automatic" });
  const as: Caller = { kind: "peer", device: "dev_a", sessionId: "s_a" };
  const change: HolderCall = { as, level: "automatic", grant: g.id };
  const read: HolderCall = { as };
  const system = onDarwin ? "macos" : process.platform;

  const count = async (what: string, fn: () => Promise<unknown>) => {
    const b0 = fence.builds, c0 = canonicals;
    const t0 = performance.now();
    await fn();
    console.log(`FC1-BUILDS ${system} ${what}: builds=${fence.builds - b0} canonicals=${canonicals - c0} ms=${(performance.now() - t0).toFixed(1)}`);
  };
  await count("writeAt work/a.txt", () => h.writeAt("home/Studio/work/a.txt", 0, { encoding: "utf8", text: "AL" }, change));
  await count("read work/a.txt", () => h.read("home/Studio/work/a.txt", { ...read, encoding: "base64" }));
  await count("remove work/gone.txt", () => h.remove("home/Studio/work/gone.txt", change));
  await count("move work/a.txt to work/b.txt", () => h.move("home/Studio/work/a.txt", "home/Studio/work/b.txt", change));
  let listed = 0;
  await count("list work/many (300 entries)", async () => { listed = (await h.list("home/Studio/work/many", read)).length; });

  expect(readFileSync(join(home, "work", "b.txt"), "utf8")).toBe("ALpha");
  expect(existsSync(join(home, "work", "a.txt"))).toBe(false);
  expect(existsSync(join(home, "work", "gone.txt"))).toBe(false);
  expect(listed).toBe(300);
}, 600_000);
