import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { engineWords } from "../src/engine-words";
import { PAIRING_NEW_KEY, PAIRING_OTHER_REMOVED, PAIRING_REMOVED_THERE } from "@waifucave/moss-protocol";
import en from "../src/locales/en.json" with { type: "json" };

const CORE = join(import.meta.dir, "..", "..", "core", "src");

test("in English a line of the engine's stays as it is", () => {
  for (const l of ["Nothing was erased.", "Type ERASE to erase, anything else to stop:", "anything at all"]) expect(engineWords(l)).toBe(l);
});

// A sentence changed in the engine is shown in English until it is changed here too: this row says which.
test("each sentence of the engine's in the word files is one its code still says", () => {
  const code = (readdirSync(CORE, { recursive: true }) as string[]).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts")).map((f) => readFileSync(join(CORE, f), "utf8")).join("\n").replaceAll("\\", "");
  // The pieces between what the engine puts in, and where it puts a sentence together. (`wants` is put together from words: words-groups.test.ts says those cards.)
  const pieces = (text: string) => text.split(/\{\w+\}|; | — |: |\bnames?\b|\bfiles?\b|\bservers? that (?:is|are)\b|\bentr(?:y|ies)\b/).map((p) => p.trim()).filter((p) => p.length >= 6);
  // The engine imports these whole messages from the protocol.
  const protocol: Record<string, string> = {
    "cli.core.pairNewKey": PAIRING_NEW_KEY,
    "cli.core.pairRemovedThere": PAIRING_REMOVED_THERE,
    "cli.core.pairOtherRemoved": PAIRING_OTHER_REMOVED,
  };
  for (const [key, line] of Object.entries(protocol)) expect(en.strings[key as keyof typeof en.strings]).toBe(line);
  const gone = Object.entries(en.strings).filter(([k]) => (k.startsWith("cli.core.") || k.startsWith("cli.engineCard.")) && !k.startsWith("cli.engineCard.wants.")).flatMap(([k, v]) => pieces(v).filter((p) => !(protocol[k] ?? code).includes(p)).map((p) => `${k}: ${p}`));
  expect(gone).toEqual([]);
}, 30_000);
