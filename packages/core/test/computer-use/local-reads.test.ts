// The person's read rules for what Computer use opens on a bot's word: a `file://` URL or a path given to an app, a Finder
// reveal or open-with, a Safari `file:` URL, an app command's `{ file }`, a file uploaded into a page.
import { afterAll, afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { asFile } from "../../src/computer-use/adapters/dict";
import { pathArg, urlArg } from "../../src/computer-use/adapters/apps/common";
import { checkUploadFiles } from "../../src/computer-use/browser/upload-paths";
import { localPathOf, localReadRefusal, setLocalReadJudge } from "../../src/computer-use/local-reads";
import { personReadDenied, personReadRules } from "../../src/fence/person-reads";

const temps: string[] = [];
afterAll(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });
afterEach(() => setLocalReadJudge(undefined));

function world() {
  const userHome = realpathSync(mkdtempSync(join(tmpdir(), "br-cu-")));
  temps.push(userHome);
  mkdirSync(join(userHome, "notes"), { recursive: true });
  mkdirSync(join(userHome, "open"), { recursive: true });
  writeFileSync(join(userHome, "notes", "diary.txt"), "SECRET");
  writeFileSync(join(userHome, "open", "b.txt"), "OPEN");
  writeFileSync(join(userHome, "open", ".env"), "SECRET");
  const rules = personReadRules({ user: [`Read(//${join(userHome, "notes")}/**)`, "Read(**/.env)"], userHome, sdkHome: join(userHome, ".moss", "sdk") });
  setLocalReadJudge((path) => { const r = personReadDenied(path, rules, { userHome }); return r === undefined ? undefined : `${path} is ruled out by ${r}`; });
  return userHome;
}

test("a file URL or a path to a ruled-out file is refused; an open one is not; a web address is no local path", () => {
  const home = world();
  const url = (p: string) => `file://${p}`;
  expect(localReadRefusal(url(join(home, "notes", "diary.txt")))).toContain("is ruled out by");
  expect(localReadRefusal(join(home, "notes", "diary.txt"))).toContain("is ruled out by");
  expect(localReadRefusal(url(join(home, "open", ".env")))).toContain("is ruled out by");
  expect(localReadRefusal(url(join(home, "open", "b.txt")))).toBeUndefined();
  expect(localReadRefusal("https://example.org/notes/diary.txt")).toBeUndefined();
  expect(localPathOf("https://example.org/a")).toBeUndefined();
  // A file URL that can't be turned into a path is never loaded unjudged.
  expect(localReadRefusal("file://host.example/%zz")).toContain("can't be checked");
  // A percent-encoded name is the same file.
  expect(localReadRefusal(`file://${join(home, "notes", "diary%2Etxt")}`)).toContain("is ruled out by");
});

test("the adapters' own argument checks: Safari's file URL, Finder's reveal and open-with, an app command's { file }", () => {
  const home = world();
  const ruled = join(home, "notes", "diary.txt");
  const open = join(home, "open", "b.txt");
  expect(() => urlArg(`file://${ruled}`, "openURL(url)")).toThrow(/ruled out/);
  expect(urlArg(`file://${open}`, "openURL(url)")).toBe(`file://${open}`);
  expect(urlArg("https://example.org/x", "openURL(url)")).toBe("https://example.org/x");
  expect(() => pathArg(ruled, "reveal(path)", { read: true })).toThrow(/ruled out/);
  expect(pathArg(open, "reveal(path)", { read: true })).toBe(open);
  // trash is not a read: it is not held here
  expect(pathArg(ruled, "trash(paths)[0]")).toBe(ruled);
  expect(() => asFile(ruled)).toThrow(/ruled out/);
  expect(asFile(open)).toContain("POSIX file");
});

test("an upload into a page: a ruled-out file in the session's folder is refused, an open one is checked as before", () => {
  const home = world();
  const proj = join(home, "proj");
  mkdirSync(proj, { recursive: true });
  writeFileSync(join(proj, ".env"), "SECRET");
  writeFileSync(join(proj, "ok.txt"), "OPEN");
  const mossHome = realpathSync(mkdtempSync(join(tmpdir(), "br-cu-moss-")));
  temps.push(mossHome);
  const roots = { cwd: proj, home: mossHome, denyRead: [] as string[] };
  expect(() => checkUploadFiles([join(proj, ".env")], roots)).toThrow(/ruled out/);
  expect(checkUploadFiles([join(proj, "ok.txt")], roots).map((f) => f.path)).toEqual([realpathSync(join(proj, "ok.txt"))]);
});

test("with no rules nothing is refused", () => {
  expect(localReadRefusal("file:///etc/hosts")).toBeUndefined();
});
