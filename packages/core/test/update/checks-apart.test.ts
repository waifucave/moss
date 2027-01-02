// The checks of an update's staged files as the engine runs them (update/engine-copy.ts): `codesign` and the new engine's `--version` are waited for
// with the engine's loop turning, one after the other, with the answers and refusals of the blocking checks the command line makes, and nothing is put in
// place before the last one has answered. Temp homes and stand-in files only.
import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { engineSidecars } from "../../src/bundled-identities";
import { engineBinaryPath, locateEngineIn, placeEngine, placeEngineAsync, readEngineMarker, verifyBundleEngine, verifyBundleEngineAsync, verifyStagedEngineAsync, verifyStagedSidecarAsync, type CopyPolicy, type RunsLater } from "../../src/update/engine-copy";
import { defaultPlace } from "../../src/update/release-service";
import { writeSidecars } from "./fixtures/sidecars";

const root = mkdtempSync(join(tmpdir(), "moss-checks-apart-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let n = 0;
function bundle(release: string, platform: NodeJS.Platform, engine = `#!/bin/sh\necho "moss ${release}"\n`): string {
  const dir = join(root, `app${n++}`), src = locateEngineIn(dir, platform)!;
  mkdirSync(join(src.tree, "x"), { recursive: true });
  mkdirSync(dirname(src.binary), { recursive: true });
  writeFileSync(src.binary, engine);
  chmodSync(src.binary, 0o755);
  writeSidecars(dirname(src.binary), release);
  writeFileSync(join(src.tree, "x", "a.txt"), release);
  return dir;
}
const homeOf = (): string => { const h = join(root, `home${n++}`); mkdirSync(join(h, "bin"), { recursive: true }); return h; };
const mac = (later: RunsLater): CopyPolicy => ({ platform: "darwin", profile: "dist", developerId: true, records: () => [], later });
const said = (p: Promise<unknown>): Promise<string> => p.then(() => "accepted", (e: Error) => e.message);
const sync = (fn: () => void): string => { try { fn(); return "accepted"; } catch (e) { return (e as Error).message; } };
const name = (path: string): string => path.split(/[\\/]/).at(-1)!;
/** What is asked, in its order, each answer after `ms`. */
function programs(answer: (what: string) => { code: number | null; stdout?: string } | undefined = () => undefined, ms = 2): { later: RunsLater; asked: string[]; most: () => number } {
  const asked: string[] = [];
  let now = 0, most = 0;
  return { asked, most: () => most, later: async (command, args) => {
    const what = name(command) === "codesign" ? `signature of ${name(args.at(-1)!)}` : `${args.join(" ")} of ${name(command)}`;
    asked.push(what);
    most = Math.max(most, ++now);
    await Bun.sleep(ms);
    now--;
    const a = answer(what) ?? { code: 0, stdout: "moss 1.1.0\n" };
    return { code: a.code, stdout: a.stdout ?? "" };
  } };
}
/** The files the stand-in bundle has beside its engine (the screen helper's app is optional, and not in it). */
const FILES = engineSidecars("darwin").filter((s) => s.folder !== true).map((s) => s.file);

describe("an update's checks, waited for", () => {
  test("every file is asked once, in the order of the blocking checks, one at a time, and the loop turns meanwhile", async () => {
    const blocking: string[] = [];
    const own: CopyPolicy = { platform: "darwin", profile: "dist", developerId: true, records: () => [], check: (p) => { blocking.push(`signature of ${name(p)}`); return true; }, versionOf: (p) => { blocking.push(`--version of ${name(p)}`); return "moss 1.1.0"; } };
    verifyBundleEngine(homeOf(), bundle("1.1.0", "darwin"), "1.1.0", own);
    const p = programs();
    let turns = 0, on = true;
    const tick = (): void => { turns++; if (on) setImmediate(tick); };
    setImmediate(tick);
    const home = homeOf();
    await verifyBundleEngineAsync(home, bundle("1.1.0", "darwin"), "1.1.0", mac(p.later));
    on = false;
    expect(p.asked).toEqual(["signature of moss-core", "--version of moss-core", ...FILES.map((f) => `signature of ${f}`)]);
    expect([p.asked, p.most()]).toEqual([blocking, 1]);
    expect(turns).toBeGreaterThan(p.asked.length);
    expect(readdirSync(join(home, "bin"))).toEqual([]);
  });

  test("each refusal says what the blocking check says: a signature, a file beside the engine, another release, no answer", async () => {
    const rows: [string, (what: string) => { code: number | null; stdout?: string } | undefined, Partial<CopyPolicy>][] = [
      ["the engine's signature", (w) => (w === "signature of moss-core" ? { code: 3 } : undefined), { check: (p) => !p.endsWith("moss-core") }],
      ["a codesign that gives no answer", (w) => (w === "signature of moss-core" ? { code: null } : undefined), { check: (p) => !p.endsWith("moss-core") }],
      ["a file beside it", (w) => (w === "signature of moss-link" ? { code: 1 } : undefined), { check: (p) => !p.endsWith("moss-link") }],
      ["another release", (w) => (w.startsWith("--version") ? { code: 0, stdout: "moss 1.0.9\n" } : undefined), { versionOf: () => "moss 1.0.9" }],
      ["an engine that fails", (w) => (w.startsWith("--version") ? { code: 1, stdout: "moss 1.1.0\n" } : undefined), { versionOf: () => undefined }],
    ];
    for (const [what, answer, blocking] of rows) {
      const home = homeOf(), dir = bundle("1.1.0", "darwin");
      const waited = await said(verifyBundleEngineAsync(home, dir, "1.1.0", mac(programs(answer).later)));
      const before = sync(() => verifyBundleEngine(homeOf(), dir, "1.1.0", { platform: "darwin", profile: "dist", developerId: true, records: () => [], check: () => true, versionOf: () => "moss 1.1.0", ...blocking }));
      expect([what, waited]).toEqual([what, before]);
      expect(waited).toMatch(/signature isn't MOSS's|not release 1\.1\.0/);
      expect(readdirSync(join(home, "bin"))).toEqual([]);
    }
    const cannot: RunsLater = async () => { throw Object.assign(new Error("no such program"), { code: "ENOENT" }); };
    expect(await said(verifyBundleEngineAsync(homeOf(), bundle("1.1.0", "darwin"), "1.1.0", mac(cannot)))).toBe("the engine copy's code signature isn't MOSS's");
  });

  test("the set in use stays as it is until the last check has answered, and after one that refuses", async () => {
    const home = homeOf();
    const src = (dir: string) => ({ ...locateEngineIn(dir, "darwin")!, root: dir });
    const old = bundle("1.0.0", "darwin");
    placeEngine(home, src(old), { release: "1.0.0", from: old }, "darwin");
    const inUse = (): string => `${readEngineMarker(home)?.release} ${readFileSync(engineBinaryPath(home, "darwin"), "utf8").includes("1.0.0") ? "old" : "new"} ${existsSync(`${engineBinaryPath(home, "darwin")}.old`) ? "moved" : "still"}`;
    const next = bundle("1.1.0", "darwin"), seen: string[] = [];
    const refuses = programs((w) => { seen.push(inUse()); return w === `signature of ${FILES.at(-1)}.new` ? { code: 1 } : undefined; });
    expect(await said(defaultPlace(home, mac(refuses.later))({ release: "1.1.0", from: next }))).toBe(`${FILES.at(-1)}'s code signature isn't MOSS's`);
    expect(inUse()).toBe("1.0.0 old still");
    const passes = programs(() => { seen.push(inUse()); return undefined; });
    await defaultPlace(home, mac(passes.later))({ release: "1.1.0", from: next });
    expect(passes.asked).toEqual(["signature of moss-core.new", "--version of moss-core.new", ...FILES.map((f) => `signature of ${f}.new`)]);
    expect(new Set(seen)).toEqual(new Set(["1.0.0 old still"]));
    expect(inUse()).toBe("1.1.0 new moved");
  });

  test("what runs from the set in use is stopped only once every check has answered", async () => {
    const home = homeOf(), dir = bundle("1.1.0", "darwin"), p = programs(), policy = mac(p.later);
    let askedBefore = -1;
    await placeEngineAsync(home, { ...locateEngineIn(dir, "darwin")!, root: dir }, { release: "1.1.0", from: dir }, "darwin", (s) => verifyStagedEngineAsync(s, "1.1.0", policy), (s, f) => verifyStagedSidecarAsync(s, f, policy), async () => { askedBefore = p.asked.length; });
    expect(askedBefore).toBe(2 + FILES.length);
  });

  test("a check that has no answer yet never lets the command line's own install place a file", () => {
    const home = homeOf(), dir = bundle("1.1.0", "darwin");
    expect(() => placeEngine(home, { ...locateEngineIn(dir, "darwin")!, root: dir }, { release: "1.1.0", from: dir }, "darwin", async () => {})).toThrow("has no answer yet");
    expect(existsSync(engineBinaryPath(home, "darwin"))).toBe(false);
  });

  test.skipIf(process.platform === "win32")("a real program's own word, with the loop turning: the right release is taken, another one and a silent one are refused", async () => {
    const linux: CopyPolicy = { platform: "linux", profile: "dist", developerId: false, records: () => [] };
    let turns = 0, on = true;
    const tick = (): void => { turns++; if (on) setTimeout(tick, 5); };
    setTimeout(tick, 5);
    await verifyBundleEngineAsync(homeOf(), bundle("1.1.0", "linux", `#!/bin/sh\nsleep 0.3\necho "moss 1.1.0"\n`), "1.1.0", linux);
    on = false;
    expect(turns).toBeGreaterThan(10);
    expect(await said(verifyBundleEngineAsync(homeOf(), bundle("1.0.9", "linux"), "1.1.0", linux))).toBe('the engine copy says "moss 1.0.9", not release 1.1.0');
    expect(await said(verifyBundleEngineAsync(homeOf(), bundle("1.1.0", "linux", "#!/bin/sh\nexit 1\n"), "1.1.0", linux))).toBe("the engine copy says nothing, not release 1.1.0");
    expect(await said(verifyBundleEngineAsync(homeOf(), bundle("1.1.0", "linux", "no program"), "1.1.0", linux))).toBe("the engine copy says nothing, not release 1.1.0");
  });

  // This row's engine is a copy of the Bun it runs on, which says its version and no more.
  test.skipIf(process.platform !== "win32")("on Windows a real program answers from beside the main thread, and its word decides", async () => {
    const dir = bundle("1.1.0", "win32");
    writeFileSync(locateEngineIn(dir, "win32")!.binary, readFileSync(process.execPath));
    const win: CopyPolicy = { platform: "win32", profile: "dist", developerId: false, records: () => [] };
    expect(await said(verifyBundleEngineAsync(homeOf(), dir, "1.1.0", win))).toBe(`the engine copy says "${Bun.version}", not release 1.1.0`);
    expect(await said(verifyBundleEngineAsync(homeOf(), bundle("1.1.0", "win32", "no program"), "1.1.0", win))).toBe("the engine copy says nothing, not release 1.1.0");
  }, 60_000);
});
