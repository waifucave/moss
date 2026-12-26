import { afterEach, expect, test } from "bun:test";
import { cleanup, render, screen } from "@testing-library/react";
import { EMPTY_STRINGS, setWindowStrings } from "@waifucave/moss-plugin-sdk/ui";
import { listedWords } from "../client/listed-words";
import { SettingsModal, sectionsMatching } from "../client/SettingsModal";
import { S } from "../client/strings";
import { VALUES } from "../gallery/fixtures";
import ja from "../locales/ja.json" with { type: "json" };

afterEach(() => {
  cleanup();
  setWindowStrings(EMPTY_STRINGS);
});

test("the open page and its search follow the language in both directions", () => {
  const page = () => <SettingsModal section="appearance" values={VALUES} onSection={() => {}} onClose={() => {}} onChange={() => {}} onOpenLanguage={() => {}} />;
  const { rerender } = render(page());
  const dialog = screen.getByRole("dialog", { name: "Settings" });
  expect(S.codingNoteCount(1)).toBe("1 note");
  expect(S.codingNoteCount(1200)).toBe("1200 notes");
  setWindowStrings(ja);
  rerender(page());
  expect(screen.getByRole("dialog", { name: "設定" })).toBe(dialog);
  expect(screen.getByRole("button", { name: "変更" })).toBeDefined();
  expect(sectionsMatching("言語")).toContain("appearance");
  expect(S.codingNoteCount(1200)).toBe("メモ1,200件");
  expect(S.makeMain("Desk")).toBe("Deskをメイン環境にする");
  setWindowStrings(EMPTY_STRINGS);
  rerender(page());
  expect(screen.getByRole("dialog", { name: "Settings" })).toBe(dialog);
  expect(S.makeMain("Desk")).toBe("Make Desk the main environment");
});

test("a partial pack leaves missing words in English", () => {
  setWindowStrings({ lang: "pt-BR", strings: { "moss.settings.title": "Configurações" } });
  expect([S.title, S.close, S.codingNoteCount(2)]).toEqual(["Configurações", "Close settings", "2 notes"]);
});

test("settings translate built-in labels without translating a model, a typed value or a plugin field", () => {
  setWindowStrings(ja);
  const entry = { id: "model.default", section: "models", title: "Default model", kind: "choice", choices: [{ value: "my-model", title: "Save" }], change: "yes", value: "Save" };
  const row = listedWords(entry);
  expect([row.title, row.value, row.choices?.[0]?.title]).toEqual(["既定のモデル", "Save", "Save"]);
  expect(listedWords({ ...entry, id: "plugin:sample.model" }).title).toBe("Default model");
});
