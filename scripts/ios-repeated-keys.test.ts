// `Dictionary(uniqueKeysWithValues:)` ends an iPhone app on a key it meets twice, and nothing promises that an environment's list names a bot, a session or a
// message once. So the phones build their dictionaries with `uniquingKeysWith:`; the stricter one stays only where the keys can't repeat by how they are made.
// It sits here so `scripts · linux` (ci.yml: `platform-tests.ts --root scripts`) runs it; that job runs when apps/ios/ changes.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "../apps/ios/Packages");
/** A piece of the line, and why its keys can't repeat. */
const cannotRepeat: [file: string, piece: string, why: string][] = [
  ["MossPhoneKit/Sources/MossPhoneKit/Models/ScreenWatchModels.swift", "shifted: [Character: Int]", "a string written in the source"],
  ["MossPhoneKit/Sources/MossPhoneKit/Models/PagePoint.swift", "kinds = Dictionary(uniqueKeysWithValues: [\"Link\"", "a list written in the source"],
  ["MossPhoneKit/Sources/MossPhoneKit/Views/CodeColours.swift", "keywords.keys.compactMap", "the keys of a dictionary"],
  ["MossPhoneKit/Sources/MossPhoneKit/Views/ConversationRows.swift", "read.links.compactMap", "the keys of a dictionary"],
  ["MossPhoneKit/Sources/MossPhoneKit/Client/FakeEngineClient.swift", "SampleData.fileStates", "sample data written in the source"],
  ["MossPhoneKit/Sources/MossPhoneKit/Client/FakeEngineClient.swift", "SampleData.keptFiles", "sample data written in the source"],
];

test("no iPhone dictionary that ends the app on a repeated key is made from what an environment sends", () => {
  const strict: { file: string; line: number; text: string }[] = [];
  for (const file of new Bun.Glob("*/Sources/**/*.swift").scanSync({ cwd: root })) {
    readFileSync(join(root, file), "utf8").split("\n").forEach((text, i) => {
      if (text.includes("uniqueKeysWithValues")) strict.push({ file: file.replaceAll("\\", "/"), line: i + 1, text });
    });
  }
  const known = (s: { file: string; text: string }) => cannotRepeat.some(([file, piece]) => s.file === file && s.text.includes(piece));
  expect(strict.filter((s) => !known(s)).map((s) => `${s.file}:${s.line}`).sort()).toEqual([]);
  // A line that left takes its entry with it.
  expect(cannotRepeat.filter(([file, piece]) => !strict.some((s) => s.file === file && s.text.includes(piece))).map(([, piece]) => piece)).toEqual([]);
});
