// The command-line programs' staging and check, without a build: which editors have one, the faces each is built with, and that
// what the check asks is what the plugins' hosts ask.
import { describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FontRow } from "./prepare";
import { alike, CALLS, check, checkDrawing, DRAWS, DRAWS_EMOJI, EMOJI, JAPANESE, pixelsOf } from "./program-check";
import { programEditors, programFaces } from "./stage-cli";

const face = (family: string): FontRow => ({ family, style: "Regular", file: "f.ttf", scripts: "Latn", licence: "OFL-1.1", licenceFile: "fonts/f/OFL.txt", sha256: "0".repeat(64) });

test("MOSS ships the programs of Sheets, Documents, Slides and Photo, and each has something it is asked", () => {
  expect(programEditors().sort()).toEqual(["deckcraft", "gridcraft", "photocraft", "wordcraft"]);
  expect(Object.keys(CALLS).sort()).toEqual(programEditors().sort());
});

test("Slides' program leaves out the families its build does; Documents' has every face", () => {
  const rows = ["Inter", "Source Sans 3", "Source Serif 4", "Noto Sans CJK SC", "Noto Sans Hebrew"].map(face);
  expect(programFaces("deckcraft", rows).map((r) => r.family)).toEqual(["Inter", "Noto Sans Hebrew"]);
  expect(programFaces("wordcraft", rows)).toHaveLength(5);
});

// A shell script stands in for the program: not on Windows.
describe.skipIf(process.platform === "win32")("the check of a staged program", () => {
  const withProgram = (body: string, run: (exe: string) => void): void => {
    const dir = mkdtempSync(join(tmpdir(), "moss-program-test-"));
    try {
      const exe = join(dir, "photocraft-cli");
      writeFileSync(exe, `#!/bin/sh\n${body}\n`);
      chmodSync(exe, 0o755);
      run(exe);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const works = `case "$1" in
  run) for last; do :; done; case "$last" in *kept.psd*) printf 8BPS > kept.psd ;; *) printf '\\211PNG' > "$last" ;; esac ;;
  convert) case "$3" in *.psd) printf 8BPS > "$3" ;; *) printf '\\377\\330' > "$3" ;; esac ;;
  info) echo '{"layers":[]}' ;;
  commands) echo image.adjustments.invert ;;
esac`;

  test("passes when every call is answered and every file begins as its format does", () => {
    withProgram(works, (exe) => {
      const said: string[] = [];
      check("photocraft", exe, (l) => said.push(l));
      expect(said).toHaveLength(CALLS.photocraft!.length);
    });
  });

  test("fails at a call that ends badly, with the program's own words, and at a file of another format", () => {
    withProgram("echo no such command >&2; exit 3", (exe) => expect(() => check("photocraft", exe, () => undefined)).toThrow("ended with 3: no such command"));
    withProgram(works.replace("printf 8BPS", "printf nope"), (exe) => expect(() => check("photocraft", exe, () => undefined)).toThrow("made no .psd file"));
  });

  test("every program draws every Japanese character, and every one but Sheets every emoji; two that come out alike are named", () => {
    expect(Object.keys(DRAWS).sort()).toEqual(programEditors().sort());
    const png = (pixels: string, note = "") => {
      const chunk = (type: string, data: Buffer) => { const b = Buffer.alloc(12 + data.length); b.writeUInt32BE(data.length); b.write(type, 4, "latin1"); data.copy(b, 8); return b; };
      return Buffer.concat([Buffer.from("\u0089PNG\r\n\u001a\n", "latin1"), chunk("tEXt", Buffer.from(note)), chunk("IDAT", Buffer.from(pixels)), chunk("IEND", Buffer.alloc(0))]);
    };
    expect(pixelsOf(png("box", "one"))).toBe(pixelsOf(png("box", "two")));
    expect(pixelsOf(png("box"))).not.toBe(pixelsOf(png("ink")));
    expect(alike(new Map([["見", "a"], ["積", "b"], [" ", "c"]]))).toEqual([]);
    expect(alike(new Map([["見", "a"], ["積", "a"], ["あ", "c"], [" ", "c"]]))).toEqual(["見 = 積", "あ = nothing"]);
    withProgram(`for last; do :; done; printf '\\211PNG' > "$last"`, (exe) => expect(() => checkDrawing("photocraft", exe, () => undefined)).toThrow("Japanese isn't drawn: 見 = 積"));
    // Sheets' pages are drawn from a PDF, on Linux alone.
    expect(() => checkDrawing("gridcraft", "/nowhere", () => undefined, { platform: "win32" })).not.toThrow();
    expect([JAPANESE.at(-1), EMOJI.at(-1)]).toEqual([" ", " "]);
    // Sheets leaves emoji out (as nothing): the same box for each would be another picture than an empty page's.
    expect(Object.keys(DRAWS).filter((e) => !DRAWS_EMOJI.includes(e))).toEqual(["gridcraft"]);
  });
});
