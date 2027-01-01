// The release day's one step (say-released.ts), on a copy of today's README and site switches: what changes, and that nothing is written when a file is missing.
import { afterEach, expect, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { desktopFiles, main, phoneFiles, README_PHONES, type Sizes } from "./say-released";

const REPO = join(import.meta.dir, "..", ".."), VERSION = "1.2.3";
const made: string[] = [], log = console.log, error = console.error;
let said = "";
afterEach(() => { console.log = log; console.error = error; for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true }); });

/** A checkout with today's README and site switches at VERSION, and a folder with the files a release has. */
function setup(files: readonly string[]): { root: string; from: string; read: (p: string) => string } {
  const root = mkdtempSync(join(tmpdir(), "moss-said-")), from = mkdtempSync(join(tmpdir(), "moss-said-from-"));
  made.push(root, from);
  mkdirSync(join(root, "services", "site"), { recursive: true });
  for (const f of ["README.md", "services/site/site.json", "services/site/sizes.json"]) copyFileSync(join(REPO, f), join(root, f));
  writeFileSync(join(root, "VERSION"), `${VERSION}\n`);
  files.forEach((n, i) => writeFileSync(join(from, n), "x".repeat(i + 1)));
  said = "";
  console.log = console.error = (...a: unknown[]) => { said += `${a.join(" ")}\n`; };
  return { root, from, read: (p) => readFileSync(join(root, p), "utf8") };
}
const PRINT = Array.from({ length: 32 }, () => "ab").join(":");

test("the README says that the phone apps are still being built exactly while site.json does", () => {
  const readme = readFileSync(join(REPO, "README.md"), "utf8"), state = JSON.parse(readFileSync(join(REPO, "services/site/site.json"), "utf8")).phones.state;
  const [says, other] = state === "released" ? [README_PHONES.out, README_PHONES.building] : [README_PHONES.building, README_PHONES.out];
  expect([readme.includes(says), readme.includes(other)]).toEqual([true, false]);
  expect(readme.match(/still being built/g)?.length ?? 0).toBe(state === "released" ? 0 : 1);
});

test("the computers' apps: the sizes, the switch and the README, and the phones stay as they were", () => {
  const { root, from, read } = setup(desktopFiles(VERSION));
  expect(main(["--from", from], root)).toBe(0);
  const site = JSON.parse(read("services/site/site.json")), sizes = JSON.parse(read("services/site/sizes.json")) as Sizes;
  expect([site.release.state, site.release.beta, site.phones.state]).toEqual(["released", true, JSON.parse(readFileSync(join(REPO, "services/site/site.json"), "utf8")).phones.state]);
  expect([sizes.version, Object.keys(sizes.files).sort()]).toEqual([VERSION, [...desktopFiles(VERSION)].sort()]);
  const readme = read("README.md");
  expect(readme).not.toMatch(/no public release|In development/);
  expect(readme).toContain("**This is a beta.** [Download MOSS and MOSS Code](https://moss.waifucave.com/#download)");
  expect(readme).toContain("1. [Download](https://moss.waifucave.com/#download) MOSS, MOSS Code or both");
  // The desktop apps are out first: the phones' aren't promised with them.
  expect([readme.includes(README_PHONES.building), readme.includes(README_PHONES.out)]).toEqual([true, false]);
  // The finished version later: the same step, and the word goes.
  expect(main(["--from", from, "--channel", "latest"], root)).toBe(0);
  expect([read("README.md").includes("beta"), JSON.parse(read("services/site/site.json")).release.beta]).toEqual([false, false]);
});

test("the phones' apps: the APKs' sizes beside the others, the fingerprint and a link; the other app's link can come later", () => {
  const { root, from, read } = setup([...desktopFiles(VERSION), ...phoneFiles(VERSION)]);
  expect(main(["--from", from], root)).toBe(0);
  expect(main(["--phones", "--from", from, "--android-sha256", PRINT, "--testflight-moss", "https://testflight.apple.com/join/sample1"], root)).toBe(0);
  const phones = JSON.parse(read("services/site/site.json")).phones;
  expect([phones.state, phones.apple, phones.androidSha256]).toEqual(["released", { moss: "https://testflight.apple.com/join/sample1", code: "" }, [PRINT.toUpperCase()]]);
  expect(Object.keys((JSON.parse(read("services/site/sizes.json")) as Sizes).files)).toHaveLength(18);
  expect([read("README.md").includes(README_PHONES.out), read("README.md").includes("still being built")]).toEqual([true, false]);
  // The finished version after the phones: its step doesn't bring the sentence back.
  expect(main(["--from", from, "--channel", "latest"], root)).toBe(0);
  expect([read("README.md").includes(README_PHONES.out), read("README.md").includes("still being built")]).toEqual([true, false]);
  expect(main(["--phones", "--from", from, "--android-sha256", PRINT, "--testflight-code", "https://testflight.apple.com/join/sample2"], root)).toBe(0);
  expect(JSON.parse(read("services/site/site.json")).phones.apple).toEqual({ moss: "https://testflight.apple.com/join/sample1", code: "https://testflight.apple.com/join/sample2" });
});

test("a missing installer, a wrong fingerprint and a wrong link are said, and nothing is changed", () => {
  const { root, from, read } = setup(desktopFiles(VERSION).slice(1)), before = ["README.md", "services/site/site.json", "services/site/sizes.json"].map(read);
  for (const [args, why] of [[[], desktopFiles(VERSION)[0]!], [["--phones", "--android-sha256", "12:34"], "--android-sha256"], [["--phones", "--android-sha256", PRINT, "--testflight-moss", "https://example.com"], "TestFlight link"]] as const) {
    said = "";
    expect([main(["--from", from, ...args], root), said.includes(why)]).toEqual([1, true]);
  }
  expect(["README.md", "services/site/site.json", "services/site/sizes.json"].map(read)).toEqual(before);
});
