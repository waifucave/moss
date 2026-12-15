// The home's entries in a bot's sandbox draw, with and without a granted live folder (scratch/<bot>/home/<Peer>/…).
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MossFence } from "../src/fence/fence";
import { botSandboxSettings } from "../src/fence/sandbox-settings";

const temps: string[] = [];
afterAll(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });
const os = process.platform === "darwin" ? "macos" : "linux";

function world() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "bun-draw-")));
  temps.push(home);
  const moss = join(home, ".moss");
  for (const d of ["scratch/alpha", "bots/alpha/memory", "sessions", "run", ".bun/bin", ".bun/install/cache", "project", ".ssh", "scratch/alpha/home/Beta/project"]) mkdirSync(join(home, d.startsWith("scratch") || d.startsWith("bots") || d === "sessions" || d === "run" ? `.moss/${d}` : d), { recursive: true });
  writeFileSync(join(home, ".bun", "install", "cache", "pkg"), "x");
  const policy = new MossFence({ os, home, mossHome: moss, temp: join(home, "tmp"), canonical: (p) => p }).policy({ sessionId: "s1", memoryOf: "alpha" } as never);
  const granted = join(moss, "scratch", "alpha", "home", "Beta", "project");
  const draw = (grant: boolean) => botSandboxSettings(policy, { mossHome: moss, userHome: home, level: "automatic", os, ownFolders: [], pathFolders: [], ...(grant ? { grantedWrite: [granted] } : {}) }).filesystem!;
  return { home, moss, granted, draw };
}

/** What a draw says in the engine's log (`console.error`), while `fn` runs. */
function said<T>(fn: () => T): { out: T; lines: string[] } {
  const lines: string[] = [];
  const was = console.error;
  console.error = (...a: unknown[]) => { lines.push(a.join(" ")); };
  try { return { out: fn(), lines }; } finally { console.error = was; }
}
const names = (home: string, moss: string, a: string[]) => a.filter((x) => x.startsWith(`${home}/`) && !x.startsWith(moss)).map((x) => x.slice(home.length + 1)).sort();

describe("the home's entries in a bot's draw", () => {
  test("after a grant into a mount folder, the home entries drawn are unchanged", () => {
    const w = world();
    const without = w.draw(false).allowWrite!;
    const grant = w.draw(true).allowWrite!;
    expect(names(w.home, w.moss, grant)).toEqual(names(w.home, w.moss, without));
    expect(names(w.home, w.moss, grant)).toContain(".bun");
    expect(grant).toContain(w.granted);
  });

  test("a home entry a deny really covers is still left out, and the log says which deny", () => {
    const w = world();
    const { out, lines } = said(() => w.draw(true).allowWrite!);
    expect(names(w.home, w.moss, out)).not.toContain(".ssh");
    expect(lines.some((l) => l.includes(`${w.home}/.ssh (covered by `))).toBe(true);
  });

  test("a link among the home's entries is left out and named in the log, once per change", () => {
    const w = world();
    symlinkSync("/", join(w.home, "disk"));
    const first = said(() => w.draw(false));
    expect(names(w.home, w.moss, first.out.allowWrite!)).not.toContain("disk");
    expect(first.lines.filter((l) => l.includes("disk (a link, or its real path is elsewhere)"))).toHaveLength(1);
    const again = said(() => w.draw(true));
    expect(again.lines.filter((l) => l.includes("disk (a link"))).toHaveLength(0);
  });

  test("two homes drawn alternately log each listing once", () => {
    const a = world();
    const b = world();
    symlinkSync("/", join(a.home, "diskA"));
    symlinkSync("/", join(b.home, "diskB"));
    const lines = said(() => { for (let i = 0; i < 3; i++) { a.draw(false); b.draw(false); } }).lines;
    expect(lines.filter((l) => l.includes("diskA (a link"))).toHaveLength(1);
    expect(lines.filter((l) => l.includes("diskB (a link"))).toHaveLength(1);
    expect(lines.filter((l) => l.includes("covered by"))).toHaveLength(2);
  });
});
