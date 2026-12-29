// An editor speaks MOSS's language, whatever the browser's is: it finds it on its canvas when it starts.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { EMPTY_STRINGS, setWindowStrings } from "@waifucave/moss-plugin-sdk/ui";
import { EditorLanguageNote } from "../../../vendor/craft/language";
import jaTable from "../../../packages/plugin-sdk/src/ui/locales/ja.json" with { type: "json" };
import { Editor } from "../client/editor";
import { appById } from "../shared/apps";

const editors = ["wordcraft", "gridcraft", "deckcraft"].map((id) => () => new Editor(appById(id)!));

afterEach(() => { cleanup(); setWindowStrings(EMPTY_STRINGS); });

test("the canvas says MOSS's language before the editor's program is loaded", async () => {
  for (const [chosen, told] of [["ja", "ja-JP"], ["en", "en-US"]] as const) {
    setWindowStrings({ lang: chosen, strings: {} });
    for (const make of editors) {
      const e = make(), seen: string[] = [];
      await e.start("http://localhost/_x/", async () => { seen.push(e.canvas!.lang); throw new Error("not in this row"); });
      expect(seen).toEqual([told]);
    }
  }
});

test("a language chosen while an editor is open: a line says that it changes with the editor's next start, once", () => {
  const line = <EditorLanguageNote started="en-US" />;
  const { rerender, container } = render(line);
  expect(container.textContent).toBe("");
  setWindowStrings(jaTable);
  rerender(<EditorLanguageNote started="en-US" quiet="q" />);
  expect(screen.getByRole("status").textContent).toContain("エディターの言語は、次に起動したときに切り替わります。");
  fireEvent.click(screen.getByRole("button"));
  expect(container.textContent).toBe("");
  // An editor that already speaks it has nothing to say.
  rerender(<EditorLanguageNote key="b" started="ja-JP" />);
  expect(container.textContent).toBe("");
});
