// The connectors MOSS knows, on a Japanese page: the engine's own list, sentence by sentence.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test } from "bun:test";
import { setWindowStrings } from "@waifucave/moss-plugin-sdk/ui/bridge";
import { CONNECTORS, MAC_PARTS, setUpList } from "../../../../../packages/core/src/registry/connector-list";
import { toDetailSetting } from "../client/entry";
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

test("what each bundled plugin says of itself, the steps of its set-up and its settings are Japanese on the page; another plugin's words stay", () => {
  setWindowStrings({ lang: "ja", strings: ja.strings });
  const root = join(import.meta.dir, "../../../../..");
  const text = (t: unknown): string[] => (typeof t === "string" ? [t] : typeof t === "object" && t !== null && !("ja" in t) && "en" in t ? [String(t.en)] : []);
  const words: string[] = [];
  for (const dir of ["plugins", "plugins/moss/plugins"]) for (const d of readdirSync(join(root, dir))) {
    let m: { description?: unknown; guide?: { text?: unknown }[]; settings?: Record<string, { title?: unknown; description?: unknown }> };
    try { m = JSON.parse(readFileSync(join(root, dir, d, "moss.json"), "utf8")); } catch { continue; }
    words.push(...text(m.description), ...(m.guide ?? []).flatMap((g) => text(g.text)), ...Object.values(m.settings ?? {}).flatMap((s) => [...text(s.title), ...text(s.description)]));
  }
  expect(words.length).toBeGreaterThan(400);
  expect([...new Set(words.filter((t) => !/[ぁ-んァ-ヶ一-龠]/.test(knownWords(t))))]).toEqual([]);
  expect(toDetailSetting({ key: "token", title: "Token", type: "secret", set: true } as never, "ja", true).title).toBe("トークン");
  expect(toDetailSetting({ key: "token", title: "Token", type: "secret", set: true } as never, "ja").title).toBe("Token");
});
