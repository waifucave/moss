// Who holds something in a window (`src/main/held-by.ts`): its shell hears one beginning and one end, also when the document that said it has gone.
import { expect, test } from "bun:test";
import { HeldBy } from "../src/main/held-by";

function app(everyMs = 60_000) {
  const said: string[] = [];
  const docs = new Set<string>();
  const held = new HeldBy((w, on) => { said.push(`${w} ${on ? "held" : "free"}`); }, everyMs);
  const hold = (who: string, window = 1) => { docs.add(who); held.said(who, window, true, () => { if (who === "throws" && !docs.has(who)) throw new Error("disposed"); return docs.has(who); }); };
  return { said, docs, held, hold, free: (who: string, window = 1) => held.said(who, window, false, () => true) };
}

test("a window's shell hears one beginning and one end, however many documents say it", () => {
  const a = app();
  a.hold("terminal");
  a.hold("terminal");
  a.hold("page");
  a.hold("other", 2);
  a.free("terminal");
  expect(a.said).toEqual(["1 held", "2 held"]);
  a.free("page");
  a.free("page");
  a.free("other", 2);
  expect(a.said).toEqual(["1 held", "2 held", "1 free", "2 free"]);
});

test("a document that is gone, or whose frame can't be asked any more, is let go at the next look; one that stands is not", () => {
  const a = app();
  a.hold("page");
  a.held.look();
  expect(a.said).toEqual(["1 held"]);
  a.docs.delete("page");
  a.held.look();
  expect(a.said).toEqual(["1 held", "1 free"]);
  a.hold("throws");
  a.docs.delete("throws");
  a.held.look();
  expect(a.said).toEqual(["1 held", "1 free", "1 held", "1 free"]);
});

test("another document loaded in the same frame ends what the one before held", () => {
  const a = app();
  a.hold("7:3");
  a.held.gone("7:3");
  a.held.gone("7:3");
  expect(a.said).toEqual(["1 held", "1 free"]);
});

test("the look comes by itself while something is held", async () => {
  const a = app(5);
  a.hold("page");
  a.docs.delete("page");
  for (let i = 0; i < 200 && a.said.length < 2; i++) await Bun.sleep(5);
  expect(a.said).toEqual(["1 held", "1 free"]);
});
