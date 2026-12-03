// The engine's record of scratch entries (`mount/entry-records.ts`): the `home/` denies and the kept folders are drawn from
// it, one literal path per recorded entry, and never from a listing or a glob of folders a bot can fill.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MossFence } from "../../src/fence/fence";
import { mountHomeDenies, mountHomePatterns, setOtherMossHomes } from "../../src/fence/mount-homes";
import { botSandboxSettings } from "../../src/fence/sandbox-settings";
import { botPaths } from "../../src/bots/paths";
import { commandSandboxFor, withEntryHomes, type CommandSandboxDeps } from "../../src/mount/command-sandbox";
import { RECORDED_ENTRIES_MAX, RECORDED_LIVE_MAX, recordedNames, backfillEntryHomes, recordedHomeLiterals, recordedMemoryFolders, setEntryRecords } from "../../src/mount/entry-records";
import { makeEntryHome } from "../helpers/entry-home";

const temps: string[] = [];
afterEach(() => { setEntryRecords(undefined); setOtherMossHomes([]); for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmp = () => { const d = realpathSync(mkdtempSync(join(tmpdir(), "entry-records-"))); temps.push(d); return d; };
const POSIX = process.platform !== "win32";

/** A MOSS home with two bots and one botless session, each entry made as the engine makes them (with its `home/`). */
function world() {
  const root = tmp();
  const userHome = join(root, "person"), mossHome = join(root, "moss");
  mkdirSync(userHome, { recursive: true });
  for (const b of ["luna", "zed"]) { const p = botPaths(mossHome, b); mkdirSync(p.scratch, { recursive: true }); mkdirSync(p.memory, { recursive: true }); makeEntryHome(p.scratch); }
  const s1 = join(mossHome, "scratch", "_", "s_one");
  mkdirSync(s1, { recursive: true });
  makeEntryHome(s1);
  const bots = ["luna", "zed"], sessions = ["s_one"];
  setEntryRecords({ bots: () => bots, sessions: () => sessions }, { draw: true });
  return { root, userHome, mossHome, bots, sessions };
}

describe.skipIf(!POSIX)("the engine's records of scratch entries", () => {
  test("a literal per recorded entry whose home/ is there; nothing for an entry that isn't recorded, a record with no folder or no home/", () => {
    const w = world();
    mkdirSync(join(w.mossHome, "scratch", "squat", "home"), { recursive: true }); // a bot made this one: in no record
    w.bots.push("ghost"); // recorded, no folder
    mkdirSync(botPaths(w.mossHome, "pale").scratch, { recursive: true }); w.bots.push("pale"); // recorded, folder but no home/
    expect(recordedHomeLiterals(w.mossHome).sort()).toEqual([
      join(w.mossHome, "scratch", "_", "s_one", "home"), join(w.mossHome, "scratch", "luna", "home"), join(w.mossHome, "scratch", "zed", "home"),
    ].sort());
    expect(recordedMemoryFolders(w.mossHome).sort()).toEqual([botPaths(w.mossHome, "luna").memory, botPaths(w.mossHome, "zed").memory].sort());
  });
  test("a record that isn't a safe name is skipped, never joined into a path", () => {
    const w = world();
    w.bots.push("../../etc", "a/b/c");
    w.sessions.push("../x");
    expect(recordedHomeLiterals(w.mossHome).every((p) => p.startsWith(join(w.mossHome, "scratch") + "/"))).toBe(true);
    expect(recordedHomeLiterals(w.mossHome).some((p) => p.includes(".."))).toBe(false);
  });
  test("backfill: a recorded entry lacking home/ gets it (0700); an entry in no record, or one that is a link, gets nothing; one already there is left alone", () => {
    const w = world();
    const old = botPaths(w.mossHome, "old").scratch;
    mkdirSync(old, { recursive: true }); w.bots.push("old");
    const squat = join(w.mossHome, "scratch", "squat");
    mkdirSync(squat, { recursive: true });
    const real = join(w.root, "elsewhere"); mkdirSync(real);
    symlinkSync(real, join(w.mossHome, "scratch", "_", "s_link")); w.sessions.push("s_link");
    writeFileSync(join(w.mossHome, "scratch", "luna", "home", "keep"), "x");
    // Made on Linux alone (the engine's maker is handle-based there and makes nothing elsewhere).
    expect(backfillEntryHomes(w.mossHome)).toBe(process.platform === "linux" ? 1 : 0);
    if (process.platform === "linux") expect(lstatSync(join(old, "home")).mode & 0o777).toBe(0o700);
    else expect(existsSync(join(old, "home"))).toBe(false);
    expect(existsSync(join(squat, "home"))).toBe(false);
    expect(existsSync(join(real, "home"))).toBe(false);
    expect(existsSync(join(w.mossHome, "scratch", "luna", "home", "keep"))).toBe(true);
    expect(backfillEntryHomes(w.mossHome)).toBe(0);
  });
  test("the records are bounded: past the most the engine holds, the newest (the provider's first) are kept, and the cost of a draw stays small", () => {
    const w = world();
    const many = Array.from({ length: RECORDED_ENTRIES_MAX + RECORDED_LIVE_MAX + 300 }, (_, i) => `s_${String(i).padStart(6, "0")}`);
    setEntryRecords({ bots: () => w.bots, sessions: () => many }, { draw: true });
    expect(recordedNames().sessions.length).toBe(RECORDED_ENTRIES_MAX + RECORDED_LIVE_MAX);
    expect(recordedNames().sessions[0]).toBe("s_000000");
    expect(recordedNames().sessions).not.toContain(many[RECORDED_ENTRIES_MAX + RECORDED_LIVE_MAX]!);
    for (const id of many.slice(0, 5)) makeEntryHome(join(w.mossHome, "scratch", "_", id));
    const t0 = performance.now();
    const literals = recordedHomeLiterals(w.mossHome);
    console.log(`entry-records: ${many.length} sessions recorded, ${recordedNames().sessions.length} read; ${literals.length} literal(s) drawn in ${(performance.now() - t0).toFixed(1)} ms`);
    expect(literals.length).toBeLessThanOrEqual(RECORDED_ENTRIES_MAX + RECORDED_LIVE_MAX + 3);
  });
  test("Linux with the records drawn: this home's denies are the literals (the other homes keep their patterns); not drawn, the patterns as before", () => {
    const w = world();
    setOtherMossHomes([join(w.root, "other-moss")]);
    const d = mountHomeDenies(w.mossHome, "linux");
    for (const l of recordedHomeLiterals(w.mossHome)) expect(d).toContain(l);
    for (const p of mountHomePatterns(w.mossHome, "linux")) expect(d).not.toContain(p);
    for (const p of mountHomePatterns(join(w.root, "other-moss"), "linux")) expect(d).toContain(p);
    setEntryRecords({ bots: () => w.bots, sessions: () => w.sessions }, { draw: false });
    for (const p of mountHomePatterns(w.mossHome, "linux")) expect(mountHomeDenies(w.mossHome, "linux")).toContain(p);
    for (const p of mountHomePatterns(w.mossHome, "macos")) expect(mountHomeDenies(w.mossHome, "macos")).toContain(p);
  });

  const caller = (bot: string) => ({ kind: "session", sessionId: `b_${bot}`, sessionKind: "bot", bot }) as const;
  const draw = (w: ReturnType<typeof world>, bot: string) => {
    const fence = new MossFence({ home: w.userHome, mossHome: w.mossHome, temp: join(w.root, "fence-temp"), bots: ["luna", "zed"], os: "linux" });
    const p = botPaths(w.mossHome, bot);
    return botSandboxSettings(fence.forCaller(caller(bot) as never).policy(), { mossHome: fence.mossHome, userHome: w.userHome, level: "accept-edits", ownFolders: [p.scratch, p.root], os: "linux", fromRecords: true });
  };

  test("a recorded entry's home/ is write-denied for every bot; a bot that fills scratch/, scratch/_/ and bots/ with entries changes nothing in another session's settings", () => {
    const w = world();
    const t00 = Date.now();
    const before = draw(w, "luna");
    const base = Date.now() - t00;
    const count = (s: typeof before) => (s.filesystem?.denyWrite ?? []).length;
    const deny = before.filesystem?.denyWrite ?? [];
    for (const l of recordedHomeLiterals(w.mossHome)) expect(deny).toContain(l);
    // No glob over the folders a bot can fill (the runtime would walk them); the hold-by-name globs under a root are the runtime's own.
    for (const p of mountHomePatterns(w.mossHome, "linux")) expect(deny).not.toContain(p);
    expect(deny.filter((d) => d.startsWith(w.mossHome)).some((d) => /\/scratch\/(_\/)?\*\/home$/.test(d) || /\/bots\/\*\/memory$/.test(d))).toBe(false);
    // One bot fills the three folders (a few hundred thousand entries in all on CI, fewer on a laptop).
    const n = process.env["CI"] ? 100_000 : 20_000;
    const t0 = Date.now();
    try {
    for (const dir of [join(w.mossHome, "scratch"), join(w.mossHome, "scratch", "_"), join(w.mossHome, "bots")]) for (let i = 0; i < n; i++) mkdirSync(join(dir, `junk${i}`));
    const made = Date.now() - t0;
    const t1 = Date.now();
    const after = draw(w, "zed");
    const took = Date.now() - t1;
    const zedBefore = draw({ ...w, mossHome: w.mossHome }, "zed");
    console.log(`entry-records: ${n} entries in each of 3 folders (made in ${made} ms); another session's settings drawn in ${took} ms (${base} ms with none); deny count ${count(before)} before, ${count(after)} after; allowWrite ${(before.filesystem?.allowWrite ?? []).length} before, ${(after.filesystem?.allowWrite ?? []).length} after`);
    expect(count(after)).toBe(count(zedBefore));
    expect(after.filesystem?.allowWrite?.length).toBeLessThan(100);
    expect(took).toBeLessThan(5_000);
    // The same bot's own settings: the junk is in no list.
    expect(JSON.stringify(draw(w, "luna").filesystem)).not.toContain("junk");
    } finally {
      // Removed here, inside the row's own budget: hundreds of thousands of folders take longer than an afterEach hook is given (its default 5 s: the CI run's hook timed out on it).
      for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
    }
  }, 600_000);

  test("an entry made after the turn's draw is held in the next command's answer", async () => {
    const w = world();
    const base = () => draw(w, "luna");
    const late = botPaths(w.mossHome, "late").scratch;
    const deps: CommandSandboxDeps = {
      os: "linux", mounts: { prepare: async () => [], attach: () => {}, commandFailed: () => {}, tell: () => {} } as never,
      requests: () => async () => ({}), writable: () => true,
      entryHomes: () => recordedHomeLiterals(w.mossHome),
    };
    const c = commandSandboxFor(deps, { id: "b_luna", scratch: botPaths(w.mossHome, "luna").scratch }, () => structuredClone(base()));
    const first = await c.sandboxFor({ command: "true", cwd: w.mossHome, background: false, attempt: 0, toolUseId: "t1" });
    expect(((first.filesystem as { denyWrite?: string[] }).denyWrite ?? []).includes(join(late, "home"))).toBe(false);
    // The engine makes a new bot's entry (with its home/) and records it; the draw above is not redone.
    mkdirSync(late, { recursive: true }); makeEntryHome(late); w.bots.push("late");
    const second = await c.sandboxFor({ command: "true", cwd: w.mossHome, background: false, attempt: 0, toolUseId: "t2" });
    expect((second.filesystem as { denyWrite?: string[] }).denyWrite).toContain(join(late, "home"));
    expect((second as { allowUnsandboxedCommands?: boolean }).allowUnsandboxedCommands).toBe(false);
    c.end("done");
  });
  test("withEntryHomes adds and never removes: the answer's own denies stay, none added leaves it as it is", () => {
    const s = { enabled: true, filesystem: { denyWrite: ["/a"], allowWrite: ["/w"] } };
    expect(withEntryHomes(s, [])).toBe(s);
    expect(withEntryHomes(s, ["/h", "/a"]).filesystem?.denyWrite).toEqual(["/a", "/h"]);
    expect(withEntryHomes(s, ["/h"]).filesystem?.allowWrite).toEqual(["/w"]);
  });
});
