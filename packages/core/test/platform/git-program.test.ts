// MOSS's own git commands start no xcodebuild: on a Mac they run the git of the person's developer folder, not Apple's stand-in for it.
import { expect, test } from "bun:test";
import { findGit, type GitWorld } from "../../src/platform/git-program";

const CHOSEN = "/Applications/Xcode-26.app/Contents/Developer", TOOLS = "/Library/Developer/CommandLineTools";
const mac = (has: string[], o: Partial<GitWorld> = {}): GitWorld => ({ platform: "darwin", first: "/usr/bin/git", developer: undefined, runs: (f) => has.includes(f), link: (f) => (f === "/var/db/xcode_select_link" ? CHOSEN : undefined), ...o });

test("the git of the chosen developer folder, then of where the tools lie by default", () => {
  expect(findGit(mac(["/usr/bin/git", `${CHOSEN}/usr/bin/git`, `${TOOLS}/usr/bin/git`]))).toBe(`${CHOSEN}/usr/bin/git`);
  expect(findGit(mac(["/usr/bin/git", `${TOOLS}/usr/bin/git`]))).toBe(`${TOOLS}/usr/bin/git`);
  expect(findGit(mac(["/usr/bin/git", `${CHOSEN}/usr/bin/git`, "/other/usr/bin/git"], { developer: "/other" }))).toBe("/other/usr/bin/git");
});

test("the person's own git, first in their PATH, is run as it is, by its whole path; the only one there is, and any on another system, by its name", () => {
  expect(findGit(mac(["/usr/bin/git", `${CHOSEN}/usr/bin/git`], { first: "/opt/homebrew/bin/git" }))).toBe("/opt/homebrew/bin/git");
  expect(findGit(mac(["/usr/bin/git"]))).toBe("git");
  expect(findGit(mac(["/usr/bin/git", `${CHOSEN}/usr/bin/git`], { platform: "linux" }))).toBe("git");
});
