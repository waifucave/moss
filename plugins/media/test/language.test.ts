// An editor speaks MOSS's language, whatever the browser's is: it finds it on its canvas when it starts.
import { afterEach, expect, test } from "bun:test";
import { EMPTY_STRINGS, setWindowStrings } from "@waifucave/moss-plugin-sdk/ui";
import { FilmEditor } from "../client/editor";
import { EffectEditor } from "../client/effect-editor";
import { appById } from "../shared/apps";

const editors = [() => new FilmEditor(appById("filmcraft")!), () => new EffectEditor(appById("effectcraft")!)];

afterEach(() => setWindowStrings(EMPTY_STRINGS));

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
