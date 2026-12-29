import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { measureBundledTree } from "../../bundled-plugins-dir";
import { stageBundledPluginsAsync, stagedBundledDir } from "../bundled-stage";

// The bundled plugins' staging on a disk that is late: on Windows the one write of a 99 MB program stood for 22 s while something else
// read the disk, the log said nothing, and a start that would have ended read as one that never does.
const homes: string[] = [];
/** More than two of the pieces a large file is copied in (`FILE_PIECE`). */
const LARGE = 17 * 1024 * 1024;
afterEach(() => { for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true }); });

function home(): string {
  const h = realpathSync(mkdtempSync(join(tmpdir(), "moss-late-stage-")));
  homes.push(h);
  for (const id of ["good", "other"]) {
    mkdirSync(join(h, "plugins", id, "data"), { recursive: true });
    writeFileSync(join(h, "plugins", id, "moss.json"), JSON.stringify({ id }));
    for (let i = 0; i < 3; i++) writeFileSync(join(h, "plugins", id, "data", `f${i}.txt`), `${id} ${i}`);
  }
  return h;
}

interface Came { ended: "never ended" | { staged?: string[]; refused?: string[]; digests?: number; error?: string }; ms: number; holds: number; largest: number; lines: string[]; copy: Record<string, string>; source: Record<string, string>; copyLater: Record<string, string>; run: string[] }
async function held(h: string, args: string[], env: Record<string, string> = {}): Promise<Came> {
  const p = Bun.spawn([process.execPath, join(import.meta.dir, "held-stage.ts"), h, ...args], { env: { ...process.env, ...env }, stdout: "pipe", stderr: "pipe" });
  const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  try { return JSON.parse(out) as Came; } catch { throw new Error(`held-stage gave no answer: ${out}${err}`); }
}

describe("a staging whose disk is late", () => {
  test("a write that takes long is named with its file while it is under way, and when it is back; the copy is the whole one", async () => {
    const r = await held(home(), ["write", "1500"]);
    expect(r.holds).toBe(1);
    expect(r.ended).toEqual({ staged: ["good", "other"], refused: [], digests: 8 });
    expect(r.lines[0]).toMatch(/^the staging: still waiting after 0\.\d s: write good\/data\/f1\.txt \(6 bytes\)$/);
    expect(r.lines.at(-1)).toMatch(/^the staging: came back after 1\.\d s: write good\/data\/f1\.txt \(6 bytes\)$/);
    expect(r.copy).toEqual(r.source);
  }, 30_000);

  for (const [what, name] of [["write", "write good/data/f1.txt (6 bytes)"], ["read", "open good/data/f1.txt"], ["recheck", "open good/data/f1.txt"]] as const) {
    test(`a ${what} that never comes back: the staging begins again beside it and ends with the whole copy, and the log says which step it was`, async () => {
      const r = await held(home(), [what, "never", "600"]);
      expect(r.holds).toBeGreaterThanOrEqual(1);
      expect(r.ended).toEqual({ staged: ["good", "other"], refused: [], digests: 8 });
      expect(r.lines.find((l) => l.startsWith("the staging begins again"))).toMatch(new RegExp(`this step hasn't come back for \\d+ s: ${name.replace(/[().]/g, "\\$&")}$`));
      expect(r.copy).toEqual(r.source);
      // The step came back once the copy was in use: the copy is as it was, and the first try's own folder is gone.
      expect(r.copyLater).toEqual(r.copy);
      expect(r.run).toEqual(["bundled-plugins"]);
    }, 30_000);
  }

  test("the second try checks as the first does: a plugin with a changed byte is refused, none of it copied", async () => {
    const r = await held(home(), ["write", "never", "600"], { CHANGED: "1" });
    expect(r.ended).toMatchObject({ staged: ["good"], refused: ["other/data/f0.txt: its contents aren't the manifest's (SHA-256 differs)"] });
    expect(Object.keys(r.copy).filter((f) => f.startsWith("other/"))).toEqual([]);
  }, 30_000);

  test("the engine stops while a write is late: the staging ends as stopped, and nothing is left", async () => {
    const r = await held(home(), ["write", "1500"], { STOP_AT: "400" });
    expect(r.ended).toEqual({ error: "stopped" });
    expect(r.run).toEqual([]);
  }, 30_000);
});

describe("a staging whose disk answers", () => {
  test("says nothing about its steps, and removes the unfinished copy an engine before it left", async () => {
    const h = home(), out = stagedBundledDir(h), left = `${out}.tmp-1`;
    mkdirSync(join(left, "good"), { recursive: true });
    writeFileSync(join(left, "good", "moss.json"), "{}");
    const lines: string[] = [];
    const manifest = measureBundledTree(join(h, "plugins"));
    await stageBundledPluginsAsync({ root: join(h, "plugins"), manifest, out, log: (l) => lines.push(l) });
    expect(lines).toEqual([]);
    for (let i = 0; i < 100 && readdirSync(join(h, "run")).length > 1; i++) await Bun.sleep(20);
    expect(readdirSync(join(h, "run"))).toEqual(["bundled-plugins"]);
  });

  test("a large file is never written in one call: on Windows such a call waits for the disk, 20 s and more where something else reads it", async () => {
    const h = home();
    writeFileSync(join(h, "plugins", "good", "tool.bin"), new Uint8Array(LARGE).fill(7));
    const r = await held(h, ["nothing", "0"]);
    expect(r.ended).toEqual({ staged: ["good", "other"], refused: [], digests: 9 });
    expect(r.copy).toEqual(r.source);
    expect(r.largest).toBe(8 * 1024 * 1024);
  }, 30_000);

  test("a file larger than a piece is copied whole, with its mode", async () => {
    const h = home(), out = stagedBundledDir(h), big = join(h, "plugins", "good", "tool.bin");
    const bytes = new Uint8Array(LARGE);
    for (let i = 0; i < bytes.length; i += 997) bytes[i] = i % 251;
    writeFileSync(big, bytes, { mode: 0o755 });
    const r = await stageBundledPluginsAsync({ root: join(h, "plugins"), manifest: measureBundledTree(join(h, "plugins")), out });
    expect(r.staged).toEqual(["good", "other"]);
    expect(Buffer.compare(readFileSync(join(out, "good", "tool.bin")), bytes)).toBe(0);
    if (process.platform !== "win32") expect(statSync(join(out, "good", "tool.bin")).mode & 0o777).toBe(0o700);
  });
});
