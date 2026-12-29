// MOSS closes with changes the person discards: each editor that holds some is told first, for at most a second.
import { expect, test } from "bun:test";
import { letGo } from "../src/shared/editors";

test("the editors with changes are told, and MOSS waits until none holds any, or the time is up", async () => {
  const told: string[] = [];
  const open = (name: string, held: boolean, answers = true) => {
    const doc = { held, frame: { detached: false, send: () => { told.push(name); if (answers) setTimeout(() => { doc.held = false; }, 30); } } };
    return doc;
  };
  const a = open("a", true);
  await letGo([a, open("b", false)]);
  expect([told, a.held]).toEqual([["a"], false]);
  const c = open("c", true, false);
  await letGo([c], 60);
  expect([told, c.held]).toEqual([["a", "c"], true]);
});
