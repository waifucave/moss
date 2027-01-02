// The release's notes: the name line, the owner's file (releases/moss-notes/<version>.md), then the bundled programs' section; --create-draft
// stops without the file; --dry-run prints the whole notes, or says there is no file. In-process, on a temp root and a fixture folder.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installersOf, RELEASE_OSES } from "./artifacts";
import { writeReleaseFixture } from "./fixture";
import { main, noNotesReason, notesPath, ownerNotes, promotedNotes, releaseNotes, sourceOfBundledPrograms } from "./publish";

const VERSION = "1.2.3", ROOT = join(import.meta.dir, "..", "..");
const made: string[] = [];
afterEach(() => { for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true }); });

/** A root holding apps/desktop/package.json at VERSION, and the notes file when `notes` is given; and a fixture folder of builds. */
function setup(notes?: string): { root: string; from: string } {
  const root = mkdtempSync(join(tmpdir(), "moss-notes-root-"));
  const from = mkdtempSync(join(tmpdir(), "moss-notes-from-"));
  made.push(root, from);
  mkdirSync(join(root, "apps", "desktop"), { recursive: true });
  writeFileSync(join(root, "apps", "desktop", "package.json"), JSON.stringify({ version: VERSION }));
  if (notes !== undefined) { mkdirSync(join(root, "releases", "moss-notes"), { recursive: true }); writeFileSync(notesPath(root, VERSION), notes); }
  writeReleaseFixture(from, VERSION, "latest");
  return { root, from };
}

/** Runs main, answering its exit code and what it printed. */
async function run(argv: string[], root: string): Promise<{ code: number; out: string; err: string }> {
  const log = console.log, error = console.error;
  let out = "", err = "";
  console.log = (...a: unknown[]) => { out += `${a.join(" ")}\n`; };
  console.error = (...a: unknown[]) => { err += `${a.join(" ")}\n`; };
  try { return { code: await main(argv, root), out, err }; } finally { console.log = log; console.error = error; }
}

describe("the release's notes file (scripts/release/publish.ts)", () => {
  test("the notes call a person's computer an environment, as the product does, in both languages", () => {
    const dir = join(ROOT, "releases", "moss-notes"), files = readdirSync(dir).filter((f) => f.endsWith(".md"));
    expect(files.length).toBeGreaterThan(0);
    // "computer use" keeps its name.
    for (const f of files) expect([f, readFileSync(join(dir, f), "utf8").match(/\b(your|own) computers?\b(?! use)|コンピューター(?!の?操作)/i)?.[0]]).toEqual([f, undefined]);
  });

  test("the notes are the name line, the owner's file, then the bundled programs' section, in that order", () => {
    const text = releaseNotes(VERSION, "latest", "## What's in it\n\nthe owner's words\n");
    expect(text.startsWith(`MOSS ${VERSION}.\n\n## What's in it\n\nthe owner's words\n\n## Source of bundled programs`)).toBe(true);
    expect(text.endsWith(`${sourceOfBundledPrograms(VERSION)}\n`)).toBe(true);
    expect(releaseNotes(VERSION, "beta", "x").startsWith(`MOSS ${VERSION} (beta).\n\nx\n\n`)).toBe(true);
    expect(releaseNotes(VERSION, "latest")).toBe(`MOSS ${VERSION}.\n\n${sourceOfBundledPrograms(VERSION)}\n`);
  });

  test("a missing file and an empty one are no notes; a written one is read whole", () => {
    expect(ownerNotes(setup().root, VERSION)).toBeUndefined();
    expect(ownerNotes(setup("  \n\n").root, VERSION)).toBeUndefined();
    expect(ownerNotes(setup("## Install\n\nthe dmg\n").root, VERSION)).toBe("## Install\n\nthe dmg\n");
  });

  test("--create-draft stops with a plain reason when the notes file is missing or empty", async () => {
    for (const notes of [undefined, "", "\n  \n"]) {
      const { root, from } = setup(notes);
      const r = await run(["--from", from, "--create-draft"], root);
      expect(r.code).toBe(1);
      expect(r.err).toContain(noNotesReason(notesPath(root, VERSION)));
      expect(r.err).toContain("no release notes file");
    }
  });

  test("--promote is refused with no notes file (nothing is edited on the release), and with one it goes on to the release itself", async () => {
    const path = process.env.PATH;
    process.env.PATH = ""; // no gh: a promote that passes the notes check stops at the release lookup, never reaching GitHub
    try {
      for (const notes of [undefined, " \n"]) {
        const { root } = setup(notes);
        const r = await run(["--promote", VERSION, "--yes"], root);
        expect(r.code).toBe(1);
        expect(r.err).toContain(noNotesReason(notesPath(root, VERSION)));
      }
      const { root } = setup("## What's in it\n\nthe owner's words\n");
      const r = await run(["--promote", VERSION, "--yes"], root);
      expect(r.code).toBe(1);
      expect(r.err).toContain(`no release v${VERSION}`);
      expect(r.err).not.toContain("no release notes file");
    } finally {
      if (path === undefined) delete process.env.PATH; else process.env.PATH = path;
    }
    // What the promote writes onto the release: the whole file, between the name line and the bundled programs.
    expect(promotedNotes(VERSION, "## What's in it\n\nthe owner's words\n")).toBe(releaseNotes(VERSION, "latest", "## What's in it\n\nthe owner's words\n"));
    expect(promotedNotes(VERSION, "the owner's words")).toContain("the owner's words");
  });

  test("--dry-run with no file prints a plain line and goes on; with a file it prints the whole notes it would use", async () => {
    const none = setup();
    const a = await run(["--dry-run", "--from", none.from], none.root);
    expect(a.code).toBe(0);
    expect(a.out).toContain(`release/publish: no release notes file: ${notesPath(none.root, VERSION)}`);
    const some = setup("## What's in it\n\nbots and agents\n\n## Known limits\n\nComputer use is Mac-only in this release.\n");
    const b = await run(["--dry-run", "--from", some.from], some.root);
    expect(b.code).toBe(0);
    expect(b.out).toContain(releaseNotes(VERSION, "latest", readFileSync(notesPath(some.root, VERSION), "utf8")));
    expect(b.out).not.toContain("no release notes file");
  });

  test("the template holds its sections, and names a package manager only as a reminder until it has the version", () => {
    const t = readFileSync(join(import.meta.dir, "..", "..", "releases", "moss-notes", "TEMPLATE.md"), "utf8");
    for (const h of ["## What's new", "## Install", "## Known limits", "## 日本語"]) expect(t).toContain(h);
    expect(t).toContain("Windows on ARM runs the x64 build, untested.");
    expect(t.replace(/<!--[\s\S]*?-->/g, "")).not.toMatch(/Homebrew|winget|apt and dnf/);
  });

  // Every version's own notes: a name that isn't a file of that release sends a person to a page that isn't there.
  const written = readdirSync(join(ROOT, "releases", "moss-notes")).filter((n) => /^\d+\.\d+\.\d+\.md$/.test(n));
  for (const file of written) test(`${file} names every installer as the release does, in English and Japanese, and no comment of the template is left`, () => {
    const version = file.slice(0, -3), t = ownerNotes(ROOT, version)!;
    const shipped = RELEASE_OSES.flatMap((os) => installersOf(version, os));
    const named = [...t.matchAll(/`([^`\s]+\.(?:dmg|exe|deb|rpm|AppImage))`/g)].map((m) => m[1]!).filter((n) => !/^[._-]/.test(n));
    expect(named.length).toBeGreaterThan(0);
    for (const n of named) expect(shipped).toContain(n);
    for (const kind of ["dmg", "exe", "deb", "rpm", "AppImage"]) for (const app of ["MOSS", "MOSS Code"]) expect([kind, app, named.some((n) => n.endsWith(`.${kind}`) && /^moss[-_]code/i.test(n) === (app === "MOSS Code"))]).toEqual([kind, app, true]);
    expect(t).toContain("## 日本語");
    expect(t).not.toContain("<!--");
  });
});
