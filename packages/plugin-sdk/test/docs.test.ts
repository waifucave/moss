// The documents for plugin authors (`docs/`), held to the validator: a manifest example pasted into a plugin as it is
// written is one MOSS takes, and no document tells an author to use a name that is retired.
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseJsonc, validateManifest } from "../src/index";
import { RETIRED_CAPABILITIES, RETIRED_POINTS } from "../src/catalogs/retired";

// (Written so that the scan of what tests read takes it for this package's own folder, not the repository's `docs/`.)
const DOCS = `${import.meta.dir}/../docs`;
const names = readdirSync(DOCS).filter((f) => f.endsWith(".md"));
const read = (f: string) => readFileSync(join(DOCS, f), "utf8");
const DOWNLOAD = { url: "https://example.com/tools.tar.gz", sha256: "0".repeat(64), size: 1234, unpack: "tar.gz" };

/** Every JSON example of a document, each with its line. A fragment is what goes between a manifest's braces. */
const examples = (text: string): { line: number; value: Record<string, unknown> }[] => [...text.matchAll(/```jsonc?\n([\s\S]*?)```/g)].map((m) => {
  const line = text.slice(0, m.index).split("\n").length;
  const source = m[1]!.replace('"…"', `"${"0".repeat(64)}"`);
  const whole = parseJsonc(source);
  const parsed = whole.ok ? whole : parseJsonc(`{${source}}`);
  if (!parsed.ok) throw new Error(`line ${line}: ${parsed.error.message}`);
  return { line, value: parsed.value as Record<string, unknown> };
});

describe("the documents' manifest examples", () => {
  for (const name of names) test(`${name}: each is taken as written`, () => {
    for (const { line, value } of examples(read(name))) {
      const fields = "ui" in value ? { client: { entry: "client/index.tsx" }, contributes: value }
        : "outside" in value ? { host: { entry: "host/index.ts", process: "own", ...value }, downloads: { tools: DOWNLOAD } }
        : value;
      const report = validateManifest({ manifest: 1, id: "acme-tools", name: "Acme tools", version: "1.0.0", engines: { moss: "^1.0.0" }, ...fields });
      expect(report.issues.map((i) => `line ${line} ${i.path}: ${i.message}`)).toEqual([]);
    }
  });

  test("none of the examples names something retired", () => {
    const retired = [...RETIRED_POINTS, ...RETIRED_CAPABILITIES].map((r) => `"${r.name}"`);
    const found = names.flatMap((n) => [...read(n).matchAll(/```[a-z]*\n([\s\S]*?)```/g)].flatMap((m) => retired.filter((r) => m[1]!.includes(r)).map((r) => `${n}: ${r}`)));
    expect(found).toEqual([]);
  });
});
