// The panel's question before a pick: the picker is asked for inside the person's press, and a no or a newer question ends it.
import { expect, test } from "bun:test";
import { pressFor, type Asking } from "../client/ask";

const ask = { text: "Where?", button: "Choose folder…" };

test("the picker is asked for in the press itself, and its answer comes back", async () => {
  let shown: Asking | undefined;
  const said: string[] = [];
  const press = pressFor((a) => { shown = a; });
  const answer = press(ask, async () => { said.push("picker"); return "A"; });
  expect([shown?.text, shown?.button, said]).toEqual(["Where?", "Choose folder…", []]);
  shown!.yes();
  expect(said).toEqual(["picker"]);
  expect(shown).toBeUndefined();
  expect(await answer).toBe("A");
});

test("a no, or a newer question in its place, is no answer, and the picker stays closed", async () => {
  let shown: Asking | undefined;
  const press = pressFor((a) => { shown = a; });
  const never = async () => { throw new Error("the picker opened"); };
  const first = press(ask, never), second = press({ ...ask, text: "And where?" }, never);
  expect(await first).toBeUndefined();
  expect(shown?.text).toBe("And where?");
  shown!.no();
  expect(await second).toBeUndefined();
  expect(shown).toBeUndefined();
});

test("a pick that fails is the caller's to report", async () => {
  let shown: Asking | undefined;
  const answer = pressFor((a) => { shown = a; })(ask, async () => { throw new Error("refused"); });
  shown!.yes();
  await expect(answer).rejects.toThrow("refused");
});
