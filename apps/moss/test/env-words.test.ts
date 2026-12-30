// Environments, not computers (the owner's word, 2026-12-18): what a person reads in MOSS's window — its string
// literals and JSX text — never says "computer" for one of their own machines. The feature name "computer use"
// (and wire names like `computers.mode`, which have no space) may keep the word. Comments and code identifiers
// are not read, so they are not scanned.
import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const ROOTS = [join(import.meta.dir, "../../../packages/plugin-sdk/src/ui/start"), join(import.meta.dir, "../../../packages/plugin-sdk/src/ui/daybreak"), join(import.meta.dir, "..", "src", "window"), join(import.meta.dir, "..", "src", "shared")];

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? files(p) : /\.(ts|tsx)$/.test(name) ? [p] : [];
  });
}

/** The readable text of one source line: its string literals (interpolations removed) and its JSX text. */
function readable(line: string): string[] {
  const out: string[] = [];
  for (const m of line.matchAll(/"([^"\n]*)"|'([^'\n]*)'|`([^`]*)`/g)) {
    const s = (m[1] ?? m[2] ?? m[3] ?? "").replace(/\$\{[^}]*\}/g, " ");
    if (s.includes(" ")) out.push(s);
  }
  for (const m of line.matchAll(/>([^<>]+)</g)) {
    const s = m[1]!;
    if (!/[{}"']/.test(s) && s.includes(" ")) out.push(s);
  }
  return out;
}

const offences: string[] = [];
for (const root of ROOTS) {
  for (const file of files(root)) {
    const lines = readFileSync(file, "utf8").split("\n");
    lines.forEach((line, i) => {
      const t = line.trim();
      if (t.startsWith("//") || t.startsWith("*") || t.startsWith("/*")) return;
      for (const s of readable(line)) {
        if (/\bcomputers?\b/i.test(s) && !/computer[-\s]use/i.test(s) && s.trim() !== "Using the computer") offences.push(`${file.replace(join(import.meta.dir, ".."), "")}:${i + 1}: ${s.trim().slice(0, 80)}`);
      }
    });
  }
}

describe("MOSS says environment, not computer", () => {
  test("the shared editor describes the session’s environment in both languages", () => {
    for (const [locale, word] of [["en", "environment"], ["ja", "環境"]] as const) {
      const table = JSON.parse(readFileSync(join(import.meta.dir, "../../../packages/plugin-sdk/src/ui/locales", locale + ".json"), "utf8"));
      expect(table.strings["moss.kit.vscode.elsewhere"]).toContain(word);
      expect(table.strings["moss.kit.vscode.unsupported"]).toContain(word);
    }
  });

  test("no readable text in the window or its shared words says computer (computer use aside)", () => {
    expect(offences).toEqual([]);
  });
});
