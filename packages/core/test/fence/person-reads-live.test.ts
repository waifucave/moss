// The person's read rules as the daemon reads them now (fence/person-reads-live.ts) and the call-side check
// (`personReadFileRefusal`): an edit reaches the next open, a file that doesn't parse keeps the last good rules, what
// can't be held is said once, and a file tool's call at a ruled-out place is refused in plain words.
import { afterAll, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { forgetToldReadRules, livePersonReads, READ_RULES_UNREADABLE_KIND, watchPersonReads } from "../../src/fence/person-reads-live";
import { personReadFileRefusal, personReadRules } from "../../src/fence/person-reads";
import { harnessPrompt, HARNESS_TAG_NAMES, readRulesBlock } from "../../src/runtime-sdk/turn-loop/prompt";
import { sdkHomeFor } from "../../src/agent/paths";

const temps: string[] = [];
afterAll(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });
beforeEach(() => forgetToldReadRules());

function homes() {
  const userHome = realpathSync(mkdtempSync(join(tmpdir(), "br-live-")));
  temps.push(userHome);
  const mossHome = join(userHome, ".moss");
  mkdirSync(sdkHomeFor(mossHome), { recursive: true });
  const write = (text: string) => writeFileSync(join(sdkHomeFor(mossHome), "settings.json"), text);
  return { userHome, mossHome, write };
}

test("an edit of the settings file reaches the next read; a file that no longer parses keeps the last good rules", () => {
  const { userHome, mossHome, write } = homes();
  const read = livePersonReads({ mossHome, userHome });
  expect(read().held).toEqual([]);
  write(JSON.stringify({ permissions: { deny: ["Read(~/.ssh/**)", "Bash(rm:*)"] } }));
  const first = read();
  expect(first.held.map((h) => h.rule)).toEqual(["Read(~/.ssh/**)"]);
  write(JSON.stringify({ permissions: { deny: ["Read(~/.ssh/**)", "Read(~/notes/**)"] } }));
  const second = read();
  expect(second.signature).not.toBe(first.signature);
  write("{ not json");
  // Kept: never "no rules" because the file broke (the same last-good copy every live read of the settings gives).
  expect(read().signature).toBe(second.signature);
  // The same list reads as the same object, so a turn with no change reopens nothing.
  write(JSON.stringify({ permissions: { deny: ["Read(~/.ssh/**)", "Read(~/notes/**)"] } }));
  expect(read().signature).toBe(second.signature);
});

test("what can't be held is said once per rule, not at every open", () => {
  const { userHome, mossHome, write } = homes();
  write(JSON.stringify({ permissions: { deny: ["Read", "Read(../up/**)", "Read(~/ok/**)"] } }));
  const told: { kind: string; text: string }[] = [];
  const read = livePersonReads({ mossHome, userHome, os: "macos", tell: (n) => told.push(n) });
  read(); read(); read();
  expect(told).toHaveLength(2);
  expect(told.every((n) => /^[a-z][a-z0-9._-]*$/.test(n.kind))).toBe(true);
  expect(told.map((n) => n.text).join("\n")).toContain("Read(../up/**)");
  expect(new Set(told.map((n) => n.kind)).size).toBe(2);
});

test("the managed policy's rules join the user's", () => {
  const { userHome, mossHome, write } = homes();
  write(JSON.stringify({ permissions: { deny: ["Read(~/a/**)"] } }));
  const read = livePersonReads({ mossHome, userHome, managed: () => ["Read(~/b/**)"] });
  expect(read().held.map((h) => h.rule)).toEqual(["Read(~/a/**)", "Read(~/b/**)"]);
});

test("a file tool's call at a ruled-out place is refused in plain words: its path, a link to it, `..`, a folder's file; a search from above and an open file are not", () => {
  const { userHome } = homes();
  const cwd = join(userHome, "scratch");
  mkdirSync(join(userHome, "notes"), { recursive: true });
  mkdirSync(join(userHome, "open"), { recursive: true });
  mkdirSync(cwd, { recursive: true });
  writeFileSync(join(userHome, "notes", "d.txt"), "x");
  writeFileSync(join(userHome, "open", "b.txt"), "y");
  symlinkSync(join(userHome, "notes"), join(cwd, "linknotes"));
  const rules = personReadRules({ user: ["Read(~/notes/**)", "Read(**/.env)"], userHome, sdkHome: join(userHome, "sdk"), os: "macos" });
  const refuse = (name: string, input: unknown) => personReadFileRefusal(name, input, rules, { cwd, userHome, os: "macos" });
  expect(refuse("Read", { file_path: join(userHome, "notes", "d.txt") })).toContain("is ruled out by a read rule the person set (Read(~/notes/**))");
  expect(refuse("Read", { file_path: join(cwd, "linknotes", "d.txt") })).toContain("ruled out by a read rule");
  expect(refuse("Read", { file_path: join(userHome, "open", "..", "notes", "d.txt") })).toContain("ruled out by a read rule");
  expect(refuse("Read", { file_path: "~/notes/d.txt" })).toContain("ruled out by a read rule");
  expect(refuse("Read", { file_path: "../notes/d.txt" })).toContain("ruled out by a read rule");
  expect(refuse("Grep", { pattern: "x", path: join(userHome, "notes") })).toContain("ruled out by a read rule");
  expect(refuse("Glob", { pattern: "notes/*.txt", path: userHome })).toContain("ruled out by a read rule");
  // Letters of another case are the same place on APFS.
  expect(refuse("Read", { file_path: join(userHome, "NOTES", "D.TXT") })).toContain("ruled out by a read rule");
  // A search from above is the runtime's to filter (it leaves the ruled-out hits out); an open file reads.
  expect(refuse("Grep", { pattern: "x", path: userHome })).toBeUndefined();
  expect(refuse("Read", { file_path: join(userHome, "open", "b.txt") })).toBeUndefined();
  // The editing tools read the file they change (and the runtime refuses them on a ruled-out path): refused there, free elsewhere.
  expect(refuse("Write", { file_path: join(userHome, "notes", "d.txt") })).toContain("ruled out by a read rule");
  expect(refuse("Edit", { file_path: join(userHome, "notes", "diary.txt"), old_string: "a", new_string: "b" })).toContain("ruled out by a read rule");
  expect(refuse("Write", { file_path: join(userHome, "open", "new.txt") })).toBeUndefined();
  // Not a file tool.
  expect(refuse("Bash", { command: "cat x" })).toBeUndefined();
  // A pattern rule is judged here too (the runtime's own regex), in any letter case on APFS, so a rewritten tree path or another case is no way round it.
  expect(refuse("Read", { file_path: join(cwd, ".env") })).toContain("ruled out by a read rule the person set (Read(**/.env))");
  expect(refuse("Read", { file_path: join(cwd, ".ENV") })).toContain("ruled out by a read rule");
  expect(refuse("Read", { file_path: join(cwd, ".env.example") })).toBeUndefined();
});

test("the prompt says the person has read rules in one sentence and lists none of them; only when there are some", () => {
  const block = readRulesBlock();
  expect(block).toContain("<read-rules>");
  expect(block).toContain("The user has read rules");
  expect(block.split("\n")).toHaveLength(3);
  expect(HARNESS_TAG_NAMES).toContain("read-rules");
  const base = { bot: { id: "luna", name: "Luna", instructions: "x" }, kind: "bot" as const, computer: "Studio" };
  const held = harnessPrompt({ ...base, readRulesHeld: true });
  expect(held).toContain("The user has read rules that hold for you");
  expect(held).not.toContain("Read(~");
  expect(harnessPrompt(base)).not.toContain("<read-rules>");
});
test("a settings file that can't be read and has no good copy: the person is told at once in plain words naming the file, the rules are said as not followed, and nothing else is refused", () => {
  for (const [what, text] of [["not JSON", "{ nope"], ["empty", ""], ["a list", "[]"], ["a deny that is no list", JSON.stringify({ permissions: { deny: "Read(~/x)" } })]] as const) {
    forgetToldReadRules();
    const { userHome, mossHome, write } = homes();
    write(text);
    const told: { kind: string; text: string; where?: { file?: string } }[] = [];
    const lines: string[] = [];
    const read = livePersonReads({ mossHome, userHome, tell: (n) => told.push(n), log: (l) => lines.push(l) });
    const rules = read();
    read(); read();
    expect([what, rules.unreadable]).toEqual([what, join(sdkHomeFor(mossHome), "settings.json")]);
    expect(rules.held).toEqual([]);
    expect(rules.managedSettings).toBeUndefined();
    // Told once now (the daemon's start), naming the file, in the engine's notice words.
    const notice = told.filter((n) => n.kind === READ_RULES_UNREADABLE_KIND);
    expect(notice).toHaveLength(1);
    expect(notice[0]!.text).toContain("Your read rules could not be read");
    expect(notice[0]!.text).toContain("so bots are not following them until the file is fixed");
    expect(notice[0]!.text).toContain(join(sdkHomeFor(mossHome), "settings.json"));
    expect(notice[0]!.where?.file).toBe(join(sdkHomeFor(mossHome), "settings.json"));
    expect(lines.some((l) => l.includes("NOT followed"))).toBe(true);
    // A new start (a new process) says it again.
    forgetToldReadRules();
    livePersonReads({ mossHome, userHome, tell: (n) => told.push(n), log: () => {} })();
    expect(told.filter((n) => n.kind === READ_RULES_UNREADABLE_KIND)).toHaveLength(2);
    // Fixed: followed again, from the next open.
    write(JSON.stringify({ permissions: { deny: ["Read(~/x/**)"] } }));
    const fixed = read();
    expect(fixed.unreadable).toBeUndefined();
    expect(fixed.held).toHaveLength(1);
    expect(fixed.signature).not.toBe(rules.signature);
  }
});

test("a file that breaks AFTER a good read keeps the good rules in force and tells nothing of it (the rules still hold)", () => {
  const { userHome, mossHome, write } = homes();
  write(JSON.stringify({ permissions: { deny: ["Read(~/x/**)"] } }));
  const told: { kind: string }[] = [];
  const read = livePersonReads({ mossHome, userHome, tell: (n) => told.push(n), log: () => {} });
  const good = read();
  write("{");
  const kept = read();
  expect(kept.unreadable).toBeUndefined();
  expect(kept.signature).toBe(good.signature);
  expect(told.some((n) => n.kind === READ_RULES_UNREADABLE_KIND)).toBe(false);
});

test("the prompt of a bot says the rules are not followed when they could not be read, and lists none", () => {
  const block = readRulesBlock(true);
  expect(block).toContain("could not be read, so they are not being followed");
  const base = { bot: { id: "luna", name: "Luna", instructions: "x" }, kind: "bot" as const, computer: "Studio" };
  expect(harnessPrompt({ ...base, readRulesUnreadable: true })).toContain("not being followed right now");
});

test("a file of five thousand rules the system can't hold is at most eleven notices, not five thousand", () => {
  const { userHome, mossHome, write } = homes();
  write(JSON.stringify({ permissions: { deny: Array.from({ length: 5_000 }, (_, i) => `Read(../up${i}/**)`) } }));
  const told: { kind: string; text: string }[] = [];
  const read = livePersonReads({ mossHome, userHome, tell: (n) => told.push(n), log: () => {} });
  read(); read();
  expect(told.length).toBeLessThanOrEqual(11);
  expect(told.at(-1)!.text).toContain("991 more of your read rules");
});

test("on Windows the person is told once, in the engine's notices, that plugins are not fenced and which pattern holds only inside a command's folders; nothing says the shell is not held", () => {
  const { userHome, mossHome, write } = homes();
  write(JSON.stringify({ permissions: { deny: ["Read(~/a/**)", "Read(**/.env)"] } }));
  const told: { kind: string; text: string }[] = [];
  const read = livePersonReads({ mossHome, userHome, os: "windows", tell: (n) => told.push(n), log: () => {} });
  read(); read();
  expect(told.some((n) => /shell on Windows is not held|not held to them for bots yet/.test(n.text))).toBe(false);
  expect(told.map((n) => n.text).some((t) => t.includes("only inside the folders they can write"))).toBe(true);
  expect(told.some((n) => n.text.startsWith("Your read rules don't hold for the programs plugins start"))).toBe(true);
  expect(told).toHaveLength(2);
  expect(told.every((n) => /^read-rule\.held-in-part\./.test(n.kind))).toBe(true);
});

test("the reader is called for every file a search looks at: the settings are read once while the file is unchanged, and again when it changes", async () => {
  const { userHome, mossHome, write } = homes();
  write(JSON.stringify({ permissions: { deny: ["Read(~/notes/**)"] } }));
  // A file written a moment ago is read each time (a rewrite in the same tick could keep its identity); settle it first.
  const { utimesSync } = await import("node:fs");
  const old = new Date(Date.now() - 60_000);
  utimesSync(join(mossHome, "sdk", "settings.json"), old, old);
  let reads = 0;
  const { readSdkSettingsDetailed } = await import("../../src/sdk-files");
  const read = livePersonReads({ mossHome, userHome, tell: () => {}, log: () => {}, readSettings: (h) => { reads++; return readSdkSettingsDetailed(h); } });
  const first = read();
  for (let i = 0; i < 5_000; i++) expect(read()).toBe(first);
  expect(reads).toBe(1);
  write(JSON.stringify({ permissions: { deny: ["Read(~/notes/**)", "Read(~/other/**)"] } }));
  utimesSync(join(mossHome, "sdk", "settings.json"), new Date(Date.now() - 30_000), new Date(Date.now() - 30_000));
  const second = read();
  expect(second.held).toHaveLength(2);
  expect(reads).toBe(2);
  expect(read()).toBe(second);
  expect(reads).toBe(2);
});

test("watchPersonReads tells a mounting computer's cache the moment the rules change here: a rule added, one removed, the file broken; not for a write that changes nothing", async () => {
  const { userHome, mossHome, write } = homes();
  write(JSON.stringify({ permissions: { deny: ["Read(~/notes/**)"] } }));
  const read = livePersonReads({ mossHome, userHome, tell: () => {}, log: () => {} });
  const seen: string[] = [];
  const stop = watchPersonReads(read, (r) => seen.push(r.signature), { mossHome, debounceMs: 30 });
  const until = async (n: number) => { const end = Date.now() + 5_000; while (seen.length < n && Date.now() < end) await Bun.sleep(25); };
  try {
    await Bun.sleep(100);
    write(JSON.stringify({ permissions: { deny: ["Read(~/notes/**)", "Read(~/other/**)"] } }));
    await until(1);
    expect(seen).toHaveLength(1);
    write(JSON.stringify({ permissions: { deny: ["Read(~/notes/**)", "Read(~/other/**)"] } }));
    await Bun.sleep(300);
    expect(seen).toHaveLength(1);
    write(JSON.stringify({ permissions: { deny: [] } }));
    await until(2);
    expect(seen).toHaveLength(2);
    expect(new Set(seen).size).toBe(2);
  } finally {
    stop();
  }
});
