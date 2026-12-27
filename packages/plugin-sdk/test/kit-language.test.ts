import { afterEach, expect, test } from "bun:test";
import { EMPTY_STRINGS, setWindowStrings } from "../src/ui/strings";
import { scheduleWords, specOf, timeOf, weekday } from "../src/ui/code-routines";
import { LEVEL_WORDS } from "../src/ui/choice-menu/names";
import { TOOL_WORDS } from "../src/ui/tool-groups";
import { S } from "../src/ui/move/strings";
import ja from "../src/ui/locales/ja.json" with { type: "json" };

afterEach(() => setWindowStrings(EMPTY_STRINGS));

test("the day, interval, access label and move dialog follow the language, leaving the schedule alone", () => {
  const spec = "30 9 * * 1";
  expect(scheduleWords(spec)).toBe("Mondays at 9:30 AM");
  expect(scheduleWords("every 1m")).toBe("Every minute");
  setWindowStrings(ja);
  expect(weekday(1)).toBe("月曜日");
  expect(scheduleWords(spec)).toBe("毎週月曜日の9:30");
  expect(scheduleWords("every 2m")).toBe("2分ごと");
  expect(specOf(timeOf(spec))).toBe(spec);
  expect(LEVEL_WORDS.automatic?.label).toBe("全自動");
  expect(TOOL_WORDS.deny).toBe("常にブロック");
  expect(S.moveStep.copying("Desk")).toBe("Deskにコピー中");
  expect(S.moveTitle("Notes", "Desk")).toBe("NotesをDeskに移動");
  setWindowStrings(EMPTY_STRINGS);
  expect(S.moveStep.copying("Desk")).toBe("Copying to Desk");
});
