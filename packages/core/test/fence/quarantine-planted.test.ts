// mq-18: a held name that exists after a command and didn't before it is moved to `<MOSS home>/quarantine/<time>/<path relative to the home>`, never beside the original, by a
// rename of the name itself (a planted link is moved, not followed), with a notice.
import { describe, expect, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { identitiesOf, quarantinePlanted } from "../../src/fence/fenced-process";
import { heldChangeNotice, type HeldChange } from "../../src/fence/quarantine-log";

const world = () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "moss-quarantine-")));
  const moss = join(home, ".moss");
  mkdirSync(moss, { recursive: true });
  return { home, moss };
};
const fixed = () => new Date("2026-12-01T10:00:00.000Z");

describe("the end-of-command check on held names", () => {
  test("a held name that appeared is moved under the quarantine by its path relative to the home, with a notice; one that was there before stays", () => {
    const { home, moss } = world();
    mkdirSync(join(home, ".julia", "config"), { recursive: true });
    writeFileSync(join(home, ".julia", "config", "startup.jl"), "PLANTED");
    writeFileSync(join(home, ".zshenv"), "mine");
    const note = quarantinePlanted(new Map([[join(home, ".julia", "config", "startup.jl"), false], [join(home, ".zshenv"), true], [join(home, ".gone"), false]]), moss, home, fixed);
    const q = join(moss, "quarantine", "2026-12-01T10-00-00-000Z");
    expect(existsSync(join(home, ".julia", "config", "startup.jl"))).toBe(false);
    expect(existsSync(join(q, ".julia", "config", "startup.jl"))).toBe(true);
    expect(readFileSync(join(home, ".zshenv"), "utf8")).toBe("mine");
    expect(note).toContain(".julia/config/startup.jl");
    expect(note).toContain(q);
    expect(note).toContain("told the user");
    expect(statSync(join(q, ".julia", "config", "startup.jl")).mode & 0o777).toBe(0); // locked down
  });
  test("a planted folder moves whole; a planted link moves as the link, and what it points at keeps its mode", () => {
    const { home, moss } = world();
    mkdirSync(join(home, ".config", "zed"), { recursive: true });
    writeFileSync(join(home, ".config", "zed", "settings.json"), "x");
    const target = join(home, "elsewhere");
    writeFileSync(target, "keep");
    symlinkSync(target, join(home, ".planted-link"));
    quarantinePlanted(new Map([[join(home, ".config", "zed"), false], [join(home, ".planted-link"), false]]), moss, home, fixed);
    const q = join(moss, "quarantine", "2026-12-01T10-00-00-000Z");
    expect(lstatSync(join(q, ".config", "zed")).isDirectory()).toBe(true); // locked down (mode 0), so not listed
    expect(lstatSync(join(q, ".planted-link")).isSymbolicLink()).toBe(true);
    expect(existsSync(join(home, ".planted-link"))).toBe(false);
    expect(statSync(target).mode & 0o777).not.toBe(0); // not followed: its target was never chmod'ed
    expect(readFileSync(target, "utf8")).toBe("keep");
  });
  test("a unix socket bound at a held name (bind() is not trapped on Linux) is moved aside as itself", async () => {
    const { home, moss } = world();
    const server = createServer();
    await new Promise<void>((ok) => server.listen(join(home, ".zshenv"), ok));
    await new Promise<void>((ok) => server.close(() => ok()));
    // `close` unlinks the socket in node; bind again by hand with a plain socket file stand-in: a listener left open keeps the name
    const keep = createServer();
    await new Promise<void>((ok) => keep.listen(join(home, ".zshenv"), ok));
    try {
      expect(lstatSync(join(home, ".zshenv")).isSocket()).toBe(true);
      const note = quarantinePlanted(new Map([[join(home, ".zshenv"), false]]), moss, home, fixed);
      expect(note).toContain(".zshenv");
      expect(existsSync(join(home, ".zshenv"))).toBe(false);
      expect(lstatSync(join(moss, "quarantine", "2026-12-01T10-00-00-000Z", ".zshenv")).isSocket()).toBe(true);
    } finally { await new Promise<void>((ok) => keep.close(() => ok())); }
  });
  test("when the move fails (another file system), the name is renamed IN PLACE to an inert name and the notice says so", () => {
    const { home } = world();
    writeFileSync(join(home, ".bash_profile"), "PLANTED");
    const notAFolder = join(home, "blocker"); writeFileSync(notAFolder, "x"); // the quarantine path can't be made under a file
    const note = quarantinePlanted(new Map([[join(home, ".bash_profile"), false]]), notAFolder, home, fixed);
    expect(existsSync(join(home, ".bash_profile"))).toBe(false);
    expect(existsSync(join(home, ".bash_profile.moss-quarantined-2026-12-01T10-00-00-000Z"))).toBe(true);
    expect(note).toContain("in place");
    expect(note).toContain(".bash_profile.moss-quarantined-");
  });
  test("nothing appeared: no notice", () => {
    const { home, moss } = world();
    expect(quarantinePlanted(new Map([[join(home, ".nothing"), false]]), moss, home, fixed)).toBeNull();
  });

  test("a name gone because the folder above it was moved aside is told with where it is now", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-qid-")));
    try {
      const home = join(root, "home"), moss = join(home, ".moss");
      mkdirSync(moss, { recursive: true });
      mkdirSync(join(home, ".cfg"));
      const hook = join(home, ".cfg", "hook");
      writeFileSync(hook, "was");
      const before = new Map<string, boolean>([[hook, true]]);
      const ids = identitiesOf(before);
      renameSync(join(home, ".cfg"), join(home, "aside"));
      const told: HeldChange[] = [];
      quarantinePlanted(before, moss, home, () => new Date(), "a command", undefined, ids, (e) => told.push(e));
      expect(told).toHaveLength(1);
      expect(told[0]!.movedTo).toBe(join(home, "aside", "hook"));
      expect(heldChangeNotice(told[0]!).text).toContain("is now at");
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe("a name that was there and is not the same file afterwards", () => {
  test("a replaced existing name is told (never moved), one moved out of its place is told, an unchanged one and a still-missing one are silent", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-qid-")));
    try {
      const home = join(root, "home"), moss = join(home, ".moss");
      mkdirSync(moss, { recursive: true });
      const same = join(home, ".same"), replaced = join(home, ".replaced"), gone = join(home, ".gone"), never = join(home, ".never");
      for (const f of [same, replaced, gone]) writeFileSync(f, "was");
      const before = new Map<string, boolean>([[same, true], [replaced, true], [gone, true], [never, false]]);
      const ids = identitiesOf(before);
      writeFileSync(`${replaced}.new`, "other");
      renameSync(`${replaced}.new`, replaced); // another inode at the same name
      renameSync(gone, join(home, ".gone-aside"));
      const told: HeldChange[] = [];
      const note = quarantinePlanted(before, moss, home, () => new Date("2026-12-01T10:00:00.000Z"), "bot b1 (session s1)", undefined, ids, (e) => told.push(e));
      expect(note).toContain(replaced);
      expect(note).toContain("different file");
      expect(note).toContain(gone);
      expect(note).toContain("not put back");
      expect(note).not.toContain(same);
      expect(readFileSync(replaced, "utf8")).toBe("other"); // told, not moved
      // The person is told, once each, with the command's own words: a replaced name and a name moved out of its place.
      expect(told.map((e) => [e.kind, e.original, e.by])).toEqual([["replaced", replaced, "bot b1 (session s1)"], ["gone", gone, "bot b1 (session s1)"]]);
      const notices = told.map((e) => heldChangeNotice(e));
      expect(notices.map((n) => n.kind)).toEqual(["held-replaced", "held-gone"]);
      expect(notices[0]!.text).toContain("may be your own edit");
      expect(notices[1]!.text).toContain("did not put it back");
      expect(notices.every((n) => !n.text.includes("quarantine restore"))).toBe(true);
      expect(quarantinePlanted(before, moss, home, () => new Date(), "a command")).toBeNull(); // without identities: as before
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});
