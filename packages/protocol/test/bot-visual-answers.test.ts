// A bot's "visual answers" switch in the protocol: optional on the record, a patch takes true, false or null, and the
// view the apps read (a record without the field) is still valid.
import { describe, expect, test } from "bun:test";
import { BOTS_METHODS, BotPatch, BotRecord, BotRecordView } from "../src/bots";

const base = { record: 1, id: "nova", name: "Nova", madeBy: { kind: "user" }, createdAt: 1 };

describe("BotRecord.visualAnswers", () => {
  test("is optional (absent reads as on), boolean, and round-trips through the schema", () => {
    expect(BotRecord.parse(base).visualAnswers).toBeUndefined();
    expect("visualAnswers" in BotRecord.parse(base)).toBe(false);
    for (const v of [true, false]) {
      const parsed = BotRecord.parse({ ...base, visualAnswers: v });
      expect(parsed.visualAnswers).toBe(v);
      expect(BotRecord.parse(JSON.parse(JSON.stringify(parsed)))).toEqual(parsed);
    }
    for (const bad of ["no", 0, null]) expect(BotRecord.safeParse({ ...base, visualAnswers: bad }).success).toBe(false);
  });

  test("the view the apps read carries it, and still parses without it", () => {
    const view = { id: "nova", name: "Nova", madeBy: { kind: "user" }, createdAt: 1, mainSession: "b_nova", instructionsBytes: 3 };
    expect(BotRecordView.parse(view).visualAnswers).toBeUndefined();
    expect(BotRecordView.parse({ ...view, visualAnswers: false }).visualAnswers).toBe(false);
  });
});

describe("BotPatch.visualAnswers", () => {
  test("takes true, false or null (back to on); left out is unchanged; anything else is refused", () => {
    for (const v of [true, false, null]) expect(BotPatch.parse({ visualAnswers: v }).visualAnswers).toBe(v);
    expect(BotPatch.parse({ name: "Nova" }).visualAnswers).toBeUndefined();
    expect(BotPatch.safeParse({ visualAnswers: "off" }).success).toBe(false);
  });

  test("bot.edit takes it in its patch", () => {
    expect(BOTS_METHODS.botEdit.params.parse({ id: "nova", patch: { visualAnswers: false } })).toEqual({ id: "nova", patch: { visualAnswers: false } });
  });
});
