// The connectors MOSS knows, on a Japanese page: the engine's own list, sentence by sentence.
import { afterEach, expect, test } from "bun:test";
import { setWindowStrings } from "@waifucave/moss-plugin-sdk/ui/bridge";
import { CONNECTORS, MAC_PARTS, setUpList } from "../../../../../packages/core/src/registry/connector-list";
import { knownWords } from "../client/known-words";
import ja from "../locales/ja.json" with { type: "json" };

const SERVICES = ["google", "slack", "github", "canva", "google-cloud", "meta", "render"];
const said = [
  ...CONNECTORS.flatMap((c) => [c.about, ...(c.limit !== undefined ? [c.limit] : [])]),
  ...[...MAC_PARTS, ...setUpList(SERVICES.map((id) => ({ id: `moss/${id}`, state: "running", enabled: true }) as never))].flatMap((p) => [p.about, p.asks]),
];
afterEach(() => setWindowStrings({ lang: "en", strings: {} }));

test("every sentence and limit of the list has its Japanese, and stays English in an English window", () => {
  expect(said.length).toBeGreaterThan(90);
  expect(said.map(knownWords)).toEqual(said);
  setWindowStrings({ lang: "ja", strings: ja.strings });
  expect(said.filter((t) => !/[ぁ-んァ-ヶ一-龠]/.test(knownWords(t)))).toEqual([]);
});

test("a sentence a newer environment sends stays as it came", () => {
  setWindowStrings({ lang: "ja", strings: ja.strings });
  expect(knownWords("Reads your Example notes.")).toBe("Reads your Example notes.");
});
