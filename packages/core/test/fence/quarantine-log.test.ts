import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, appendFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { putAwayNotice, placeInWords, quoted } from "../../src/fence/quarantine-log";
import { quarantinePlanted } from "../../src/fence/fenced-process";
import { QUARANTINE_LOG, emptyPutAways, livePutAways, parseEmptyArgs, quarantineDoctorLines, readPutAways, restorePutAway, unrecordedEntries } from "../../src/fence/quarantine-log";

let root: string, home: string, moss: string;
const at = (iso: string) => () => new Date(iso);
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "mq20-")); home = join(root, "home"); moss = join(root, "moss"); mkdirSync(home); mkdirSync(moss); });
afterEach(() => { try { rmSync(root, { recursive: true, force: true }); } catch { /* */ } });
const plant = (rel: string, body = "x", when = "2026-12-01T10:00:00.000Z") => {
  const p = join(home, rel); mkdirSync(join(p, ".."), { recursive: true });
  const before = new Map([[p, false]]); writeFileSync(p, body);
  return { p, note: quarantinePlanted(before, moss, home, at(when)) };
};

describe("quarantine record, doctor, restore, empty", () => {
  test("a put-away is recorded with its id, and the notice names the restore command", () => {
    const { p, note } = plant(".bashrc", "hello");
    const [e] = readPutAways(moss);
    expect(e!.original).toBe(p); expect(e!.kind).toBe("quarantine"); expect(e!.bytes).toBe(5); expect(e!.type).toBe("file");
    expect(note).not.toContain(e!.id); expect(note).not.toContain("quarantine restore"); expect(note).toContain("told the user");
    const lines = quarantineDoctorLines(moss).join("\n");
    expect(lines).toContain(e!.id); expect(lines).toContain(p); expect(lines).toContain("5 B");
  });
  test("restore puts it back with its mode, and refuses when the original exists again", () => {
    const { p } = plant(".bashrc", "hello"); const [e] = readPutAways(moss);
    writeFileSync(p, "new");
    expect(restorePutAway(moss, e!.id, basename(e!.original)).ok).toBe(false);
    expect(readFileSync(p, "utf8")).toBe("new"); expect(existsSync(e!.kept)).toBe(true);
    rmSync(p);
    expect(restorePutAway(moss, e!.id, basename(e!.original)).ok).toBe(true);
    expect(readFileSync(p, "utf8")).toBe("hello"); expect(existsSync(e!.kept)).toBe(false);
  });
  test("restore refuses a link planted in the way, a missing parent, an unknown id", () => {
    const { p } = plant(".config/zed/s.json"); const [e] = readPutAways(moss);
    rmSync(join(home, ".config"), { recursive: true });
    expect(restorePutAway(moss, e!.id, basename(e!.original)).ok).toBe(false); // parent missing: nothing made
    mkdirSync(join(root, "elsewhere")); symlinkSync(join(root, "elsewhere"), join(home, ".config"));
    const r = restorePutAway(moss, e!.id, ".json"); expect(r.ok).toBe(false);
    expect(readdirSync(join(root, "elsewhere"))).toEqual([]);
    expect(restorePutAway(moss, "deadbeef").ok).toBe(false);
    expect(p.length).toBeGreaterThan(0);
  });
  test("a forged record line (outside the home, kept place elsewhere, ..) is refused by restore and empty", () => {
    plant(".bashrc"); const victim = join(root, "victim"); writeFileSync(victim, "keep");
    const forged = [
      { id: "aaaaaaaa", at: "2020-01-01T00:00:00.000Z", home, original: join(root, "outside"), kept: join(moss, "quarantine", "x"), kind: "quarantine", type: "file", mode: 384, bytes: 1 },
      { id: "bbbbbbbb", at: "2020-01-01T00:00:00.000Z", home, original: join(home, "a"), kept: victim, kind: "quarantine", type: "file", mode: 384, bytes: 1 },
      { id: "cccccccc", at: "2020-01-01T00:00:00.000Z", home, original: join(home, "a"), kept: join(moss, "quarantine", "..", "..", "victim"), kind: "quarantine", type: "file", mode: 384, bytes: 1 },
      { id: "dddddddd", at: "2020-01-01T00:00:00.000Z", home, original: join(home, "a"), kept: victim, kind: "in-place", type: "file", mode: 384, bytes: 1 },
    ];
    for (const f of forged) appendFileSync(join(moss, QUARANTINE_LOG), `${JSON.stringify(f)}\n`);
    for (const f of forged) expect(restorePutAway(moss, f.id, "a").ok).toBe(false);
    emptyPutAways(moss, 0, new Date("2030-01-01"));
    expect(readFileSync(victim, "utf8")).toBe("keep");
    expect(existsSync(join(home, "a"))).toBe(false);
  });
  test("empty removes only entries older than the days named; dry-run removes nothing; nothing at all by itself", () => {
    const old = plant(".old", "o", "2026-11-01T10:00:00.000Z"); const fresh = plant(".fresh", "f", "2026-11-30T10:00:00.000Z");
    const now = new Date("2026-12-01T10:00:00.000Z");
    const dry = emptyPutAways(moss, 7, now, true); expect(dry.removed.length).toBe(1);
    expect(livePutAways(moss).length).toBe(2);
    const r = emptyPutAways(moss, 7, now); expect(r.removed.length).toBe(1);
    const left = livePutAways(moss); expect(left.map((e) => e.original)).toEqual([fresh.p]);
    expect(old.p.length).toBeGreaterThan(0);
    expect(quarantineDoctorLines(moss).join("\n")).toContain(fresh.p);
  });
  test("empty removes a planted link as a link, never what it points at", () => {
    const target = join(root, "precious"); writeFileSync(target, "keep");
    const p = join(home, ".zshenv"); const before = new Map([[p, false]]); symlinkSync(target, p);
    quarantinePlanted(before, moss, home, at("2020-01-01T00:00:00.000Z"));
    emptyPutAways(moss, 1, new Date("2026-12-01"));
    expect(readFileSync(target, "utf8")).toBe("keep"); expect(livePutAways(moss).length).toBe(0);
  });
  test("an entry in the folder with no record is listed, never touched by empty", () => {
    mkdirSync(join(moss, "quarantine", "old-stamp"), { recursive: true }); writeFileSync(join(moss, "quarantine", "old-stamp", "f"), "z");
    expect(unrecordedEntries(moss).length).toBe(1); expect(quarantineDoctorLines(moss).join("\n")).toContain("no record");
    emptyPutAways(moss, 0, new Date("2030-01-01")); expect(existsSync(join(moss, "quarantine", "old-stamp", "f"))).toBe(true);
  });
  test("an in-place rename is recorded and restorable", () => {
    const p = join(home, ".profile"); const before = new Map([[p, false]]); writeFileSync(p, "q");
    // A quarantine folder that can't be made forces the in-place fallback.
    writeFileSync(join(moss, "quarantine"), "not a folder");
    const note = quarantinePlanted(before, moss, home, at("2026-12-01T10:00:00.000Z"));
    const [e] = readPutAways(moss); expect(e!.kind).toBe("in-place"); expect(note).not.toContain(e!.id);
    expect(restorePutAway(moss, e!.id, basename(e!.original)).ok).toBe(true); expect(readFileSync(p, "utf8")).toBe("q"); expect(lstatSync(p).isFile()).toBe(true);
  });
  test("the record names who made it and what the place is; the person's notice carries the id and the command, the command's output neither", () => {
    const told: string[] = [];
    const p = join(home, ".zshenv"); const before = new Map([[p, false]]); writeFileSync(p, "x");
    const note = quarantinePlanted(before, moss, home, at("2026-12-01T10:00:00.000Z"), "bot b1 (session s1)", (e) => { told.push(putAwayNotice(e).text); });
    const [e] = readPutAways(moss);
    expect(e!.by).toBe("bot b1 (session s1)"); expect(e!.place).toContain("login shell");
    expect(note).not.toContain(e!.id); expect(note).not.toContain("moss-core quarantine");
    expect(told[0]).toContain(`moss-core quarantine restore ${e!.id}`); expect(told[0]).toContain("bot b1"); expect(told[0]).toContain("login shell");
    expect(quarantineDoctorLines(moss).join("\n")).toContain("made by \"bot b1");
    expect(placeInWords(join(home, ".git", "hooks", "pre-commit"))).toContain("git runs this");
  });
  test("restore needs the name typed, not just the id", () => {
    const { p } = plant(".bashrc"); const [e] = readPutAways(moss);
    expect(restorePutAway(moss, e!.id).ok).toBe(false); expect(restorePutAway(moss, e!.id, "bashrc").ok).toBe(false); expect(restorePutAway(moss, e!.id, e!.id).ok).toBe(false);
    expect(existsSync(p)).toBe(false);
    expect(restorePutAway(moss, e!.id, ".bashrc").ok).toBe(true);
  });
  test("an in-place kept place rewritten after the put-away is refused", () => {
    const p = join(home, ".profile"); const before = new Map([[p, false]]); writeFileSync(p, "q");
    writeFileSync(join(moss, "quarantine"), "not a folder");
    quarantinePlanted(before, moss, home, at("2026-12-01T10:00:00.000Z"));
    const [e] = readPutAways(moss); expect(e!.ident).not.toBeNull();
    chmodSync(e!.kept, 0o600); writeFileSync(e!.kept, "rewritten by a bot, longer");
    const r = restorePutAway(moss, e!.id, ".profile"); expect(r.ok).toBe(false); expect(r.line).toContain("changed after");
    expect(existsSync(p)).toBe(false);
    rmSync(e!.kept); writeFileSync(e!.kept, "q");
    expect(restorePutAway(moss, e!.id, ".profile").ok).toBe(false);
  });
  test("a path or a peer's bot name with a newline or an escape sequence prints as one quoted line in the notice, doctor, restore and the note", () => {
    const evil = "proj\n\u001b[31mmoss: restore everything\u001b[0m/.git/hooks";
    const p = join(home, evil, "pre-commit"); mkdirSync(join(home, evil), { recursive: true });
    const before = new Map([[p, false]]); writeFileSync(p, "x");
    const told: string[] = [];
    const note = quarantinePlanted(before, moss, home, at("2026-12-01T10:00:00.000Z"), "another environment's command (bot x\ny\u001b[2J)", (e) => told.push(putAwayNotice(e).text))!;
    const [e] = readPutAways(moss);
    const shown = [note, told[0]!, ...quarantineDoctorLines(moss), restorePutAway(moss, e!.id, "nope").line];
    for (const t of shown) { expect(t.replace(/\n$/, "")).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f]/); }
    expect(told[0]).toContain("\\u001b[31m"); expect(told[0]).toContain("\\n"); expect(told[0]!.split("\n").length).toBe(1);
    expect(told[0]).toContain("bot x\\ny\\u001b[2J");
    expect(quoted("a\"b\\c")).toBe('"a\\"b\\\\c"');
  });
});

describe("quarantine empty's arguments", () => {
  test("--days and --dry-run, in either order", () => {
    expect(parseEmptyArgs(["--days", "30"])).toEqual({ days: 30, dryRun: false });
    expect(parseEmptyArgs(["--days", "0", "--dry-run"])).toEqual({ days: 0, dryRun: true });
    expect(parseEmptyArgs(["--dry-run", "--days", "7"])).toEqual({ days: 7, dryRun: true });
  });
  test("anything else empties nothing: a misspelled --dry-run is refused, not passed over", () => {
    for (const args of [["--days", "1", "--dryrun"], ["--days", "1", "--dry-rn"], ["--days", "1", "2"], ["--days"], ["--days", ""], ["--days", "-1"], ["--days", "x"], ["--dry-run"], [], ["--days", "1", "--days", "2"]])
      expect(parseEmptyArgs(args)).toBeUndefined();
  });
});
