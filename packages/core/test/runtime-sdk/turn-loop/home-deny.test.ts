// The MOSS home's read denial for a runner's Bash (`homeDenyRead`): the home denied whole and the kept folders allowed in
// it (agent runtime 0.0.94's allowRead, the deepest rule wins), plus the names that matter.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CONFIG_COPY_FILES, homeDenyRead, homeNamedDenials, homeWriteExcept } from "../../../src/runtime-sdk/turn-loop/home-deny";
import { RUN_FOLDER_CONFIG_FILES } from "../../../src/runtime-sdk/mode-options";
import { deniedBy, deniedWithAllows } from "../../helpers/sandbox-glob";

const temps: string[] = [];
afterAll(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });
const temp = (prefix: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  temps.push(d);
  return d;
};

describe("homeDenyRead", () => {
  test("one deny, the kept folders allowed in it, an `only` folder denied inside a kept one with its names allowed, extra denies", () => {
    const h = temp("moss-home-deny-");
    for (const d of ["sessions", "outputs/s_1", "outputs/s_2", "sdk/projects/-p/memory", "sdk/projects/-q", "bots/a/memory", "sdk/skills/a"]) mkdirSync(join(h, d), { recursive: true });
    const r = homeDenyRead({
      home: h, platform: "linux",
      keep: [join(h, "sdk"), join(h, "outputs", "s_1")],
      only: [{ parent: join(h, "sdk", "projects"), names: ["-p"] }],
      deny: [`${h}/sdk/x.json`],
    });
    expect(r.denyRead).toContain(h);
    expect(r.allowRead).toEqual([join(h, "sdk"), join(h, "outputs", "s_1"), join(h, "sdk", "projects", "-p")]);
    // Literal paths only: no glob for the runtime to turn into a Seatbelt regex, and no entry per sibling.
    expect(r.denyRead.filter((e) => /[*?[]/.test(e.slice(h.length)))).toEqual([]);
    expect(r.denyRead.filter((e) => e.startsWith(join(h, "outputs")))).toEqual([]);
    const denied = (p: string) => deniedWithAllows(r.denyRead, r.allowRead, join(h, p), "linux");
    for (const p of ["sdk/skills/a", "sdk/projects/-p/memory/M.md", "outputs/s_1/r.md"]) expect([p, denied(p)]).toEqual([p, false]);
    for (const p of ["sessions/x", "secrets.enc", "secrets.key.cred", "run/core.sock", "outputs/s_2", "sdk/projects/-q/t.jsonl", "sdk/x.json", "bots/a/memory"]) {
      expect([p, denied(p)]).toEqual([p, true]);
    }
    // Made after the list was built: denied by the same list (a running command can't read it either).
    for (const d of ["outputs/s_9", "sdk/projects/-later", "later"]) mkdirSync(join(h, d), { recursive: true });
    for (const p of ["outputs/s_9/r.md", "sdk/projects/-later/t.jsonl", "later/x"]) expect([p, denied(p)]).toEqual([p, true]);
  });

  test("the home kept whole: no home deny and no allow; a name inside a kept folder isn't denied (as before), the extras are", () => {
    const h = temp("moss-home-whole-");
    const r = homeDenyRead({ home: h, platform: "linux", keep: [h], deny: [`${h}/x.json`] });
    expect(r.denyRead).not.toContain(h);
    expect(r.allowRead).toEqual([]);
    expect(deniedWithAllows(r.denyRead, r.allowRead, join(h, "secrets.enc"), "linux")).toBe(false);
    expect(deniedWithAllows(r.denyRead, r.allowRead, join(h, "x.json"), "linux")).toBe(true);
    expect(deniedWithAllows(r.denyRead, r.allowRead, join(h, "work", "x"), "linux")).toBe(false);
  });

  test("the names that matter are the fenced set's on this OS, and the secret store's files on every OS", () => {
    const h = temp("moss-home-named-");
    for (const p of [...homeNamedDenials(h, "macos"), ...homeNamedDenials(h, "linux")]) expect(p.startsWith(`${h}/`)).toBe(true);
    for (const os of ["macos", "linux"] as const) {
      for (const n of ["sessions", "sessions-runtime", "run", "credentials", "secrets.enc", "secrets.key", "secrets.key.cred"]) expect(homeNamedDenials(h, os)).toContain(join(h, n));
    }
  });

  test("the config copies' names are the run folders' (one list)", () => {
    expect([...RUN_FOLDER_CONFIG_FILES]).toEqual([...CONFIG_COPY_FILES]);
  });
});

describe("homeWriteExcept: the MOSS home out of a shell whose write root holds it, but the way to its own places", () => {
  test("every entry denied but the way to the kept places; another key, its transcripts, the fenced set (there or not) denied; a link left alone", () => {
    const h = temp("moss-write-except-");
    for (const d of ["levels", "plugins-state/oks", "sdk/projects/-mine/memory", "sdk/projects/-other/memory", "sdk/agent-memory", "sdk/file-history", "outputs/s_1", "outputs/s_2", "bots/b/memory", "credentials", "devices"]) mkdirSync(join(h, d), { recursive: true });
    writeFileSync(join(h, "sdk", "projects", "-mine", "s.jsonl"), "x");
    writeFileSync(join(h, "trust.json"), "{}");
    symlinkSync(tmpdir(), join(h, "a-link"));
    const keep = [join(h, "outputs", "s_1"), join(h, "sdk", "projects", "-mine", "memory")];
    const list = homeWriteExcept(h, keep, "linux");
    const denied = (p: string) => deniedBy(list, join(h, p), "linux");
    for (const p of ["levels/x", "plugins-state/oks/x", "trust.json", "sdk/projects/-other/memory/M.md", "sdk/projects/-mine/s.jsonl", "sdk/agent-memory/x", "sdk/file-history/x", "outputs/s_2/r.md", "bots/b/memory/M.md", "credentials/x", "devices/x"]) {
      expect([p, denied(p)]).toEqual([p, true]);
    }
    for (const p of ["outputs/s_1/r.md", "sdk/projects/-mine/memory/MEMORY.md"]) expect([p, denied(p)]).toEqual([p, false]);
    expect(list).not.toContain(join(h, "a-link"));
    // A folder on the way past the bound is denied whole (what it keeps then isn't the shell's).
    expect(homeWriteExcept(h, keep, "linux", 1)).toContain(join(h, "sdk", "projects"));
  });
});
