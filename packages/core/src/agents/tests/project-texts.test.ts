// Settings' door to what MOSS's coding agent is told and what it noted (`moss-code/project-texts.ts`).
import { afterEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { memoryDirFor } from "../../agent/memory-dir";
import { ProjectTexts } from "../moss-code/project-texts";
import { branchPrefixOf } from "../places";

const made: string[] = [];
afterEach(() => { for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true }); });
const put = (path: string, text: string): void => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); };

function setUp() {
  const at = realpathSync(mkdtempSync(join(tmpdir(), "moss-texts-")));
  made.push(at);
  const home = join(at, ".moss");
  const web = join(at, "web"), notes = join(at, "notes"), other = join(at, "other");
  for (const d of [join(home, "sdk"), web, notes, other]) mkdirSync(d, { recursive: true });
  let changed = 0;
  const texts = new ProjectTexts({ home, roots: async () => [web, notes, web], memoryFolder: (root) => memoryDirFor(root, { mossHome: home }), changed: () => { changed++; } });
  return { home, web, notes, other, texts, changed: () => changed };
}

test("the projects of the sessions here, each with the file that counts and its notes, the index first", async () => {
  const s = setUp();
  put(join(s.web, "CLAUDE.md"), "web rules");
  const memory = memoryDirFor(s.web, { mossHome: s.home });
  for (const n of ["a.md", "MEMORY.md", "picture.png"]) put(join(memory, n), n);
  expect(await s.texts.list()).toEqual([{ project: s.notes, name: "notes", notes: [] }, { project: s.web, name: "web", file: "CLAUDE.md", notes: ["MEMORY.md", "a.md"] }]);
  expect([await s.texts.read({ project: s.web }), await s.texts.read({ project: s.web, note: "a.md" }), await s.texts.read({ project: s.notes }), await s.texts.read({})]).toEqual(["web rules", "a.md", "", ""]);
});

test("a change goes into the file that counts, a first one into MOSS.md; a note is changed or removed", async () => {
  const s = setUp();
  put(join(s.web, "AGENTS.md"), "old");
  const note = join(memoryDirFor(s.web, { mossHome: s.home }), "a.md");
  put(note, "old");
  await s.texts.set({ project: s.web }, "new");
  await s.texts.set({ project: s.notes }, "first");
  await s.texts.set({}, "mine");
  await s.texts.set({ project: s.web, note: "a.md" }, "better");
  expect([join(s.web, "AGENTS.md"), join(s.notes, "MOSS.md"), join(s.home, "sdk", "MOSS.md"), note].map((p) => readFileSync(p, "utf8"))).toEqual(["new", "first", "mine", "better"]);
  await s.texts.set({ project: s.web, note: "a.md" }, null);
  expect([existsSync(note), existsSync(join(s.web, "MOSS.md")), s.changed()]).toEqual([false, false, 5]);
});

test.skipIf(process.platform === "win32")("a changed file keeps its mode; a project's first one gets the ordinary mode, the person's own is theirs alone", async () => {
  const s = setUp();
  const file = join(s.web, "AGENTS.md"), ordinary = join(s.other, "any.txt");
  const mode = (p: string): string => (statSync(p).mode & 0o777).toString(8);
  put(ordinary, "");
  put(file, "old");
  for (const m of [0o644, 0o664, 0o755, 0o600]) {
    chmodSync(file, m);
    await s.texts.set({ project: s.web }, `rules ${m}`);
    expect([mode(file), readFileSync(file, "utf8")]).toEqual([m.toString(8), `rules ${m}`]);
  }
  await s.texts.set({ project: s.notes }, "first");
  await s.texts.set({}, "mine");
  expect([mode(join(s.notes, "MOSS.md")), mode(join(s.home, "sdk", "MOSS.md"))]).toEqual([mode(ordinary), "600"]);
});

test("only those projects and their notes are reached, and only a note is removed", async () => {
  const s = setUp();
  await expect(s.texts.read({ project: s.other })).rejects.toThrow("No coding session here");
  await expect(s.texts.read({ project: s.web, note: "../x.md" })).rejects.toThrow("isn't one of its notes");
  await expect(s.texts.set({ project: s.web, note: "none.md" }, "x")).rejects.toThrow("gone");
  await expect(s.texts.set({ project: s.web }, null)).rejects.toThrow("Only a note");
});

test("what a new branch may start with", () => {
  expect(["feature/", " wip- ", ""].map(branchPrefixOf)).toEqual(["feature/", "wip-", ""]);
  for (const bad of ["-x", "a b", "a..b", "/x", "a//b", "x.lock/", "ü/"]) expect(() => branchPrefixOf(bad)).toThrow("like feature/");
});
