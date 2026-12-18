import { expect, test } from "bun:test";
import { parseSettings } from "../../plugins/vscode/shared/look";
import { EDITOR_LOOK_STEP, PERSON_KEYS, personFile, rgbOf } from "./editor-look-step";
import { EDITOR_STEPS } from "./editor-step";

test("the look row is the editor unit's", () => {
  expect(EDITOR_STEPS).toContain(EDITOR_LOOK_STEP);
});

test("the person's file keeps what was there, adds their two keys, and is written as a person writes it (a comment, a trailing comma)", () => {
  const f = personFile(`{ "files.autoSave": "afterDelay", "editor.minimap.enabled": false }`);
  expect(f).toContain("//");
  expect(f).toMatch(/,\n}\n$/);
  expect(parseSettings(f)).toEqual({ "files.autoSave": "afterDelay", ...PERSON_KEYS });
  expect(parseSettings(personFile(undefined))).toEqual({ ...PERSON_KEYS });
});

test("a hex colour reads as the page's rgb()", () => {
  expect(rgbOf("#252526")).toBe("rgb(37, 37, 38)");
  expect(rgbOf("#25252622")).toBe("rgb(37, 37, 38)");
  expect(rgbOf("red")).toBeUndefined();
});
