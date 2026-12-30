// Which characters are alive in the sidebar (src/window/faces/live.ts): a few at a time, one loaded after the other, never the open bot's twice, and
// none on a low battery.
import { expect, test } from "bun:test";
import { followBattery, LIVE_OTHERS, LiveCharacters } from "../src/window/faces/live";

const soon = () => new Promise((r) => setTimeout(r, 3));

test("they come one after the other once the window stands, a few at the most, and one that leaves the view makes room", async () => {
  const l = new LiveCharacters(0), bots = ["a", "b", "c", "d", "e"], leave = bots.map((b) => l.want(b));
  const drawn = () => bots.filter((b) => l.given(b));
  expect(drawn()).toEqual([]);
  await soon();
  expect(drawn()).toEqual(["a"]);
  l.loaded("a"); l.loaded("b");
  expect(drawn()).toEqual(["a", "b", "c"]);
  l.loaded("c");
  expect([drawn().length, l.share]).toEqual([LIVE_OTHERS, 1 / 3]);
  leave[1]!();
  expect([drawn(), l.share]).toEqual([["a", "c", "d"], 1 / 3]);
  for (const off of leave) off();
  expect([drawn(), l.share]).toEqual([[], 1]);
});

test("the bot whose chat is open is drawn at the top of it alone, and the sidebar is given that drawing; closed, it has its own again", async () => {
  const l = new LiveCharacters(0);
  l.want("a"); l.want("b");
  await soon();
  l.loaded("a"); l.loaded("b");
  let said = 0;
  l.subscribe(() => { said++; });
  const close = l.open("a");
  expect([l.head, l.given("a"), l.given("b"), l.share]).toEqual(["a", false, true, 0.5]);
  const painter = { side: 80, paint: () => {} }, off = l.mirror("a", painter);
  expect(l.painter("a")).toBe(painter);
  off();
  expect(l.painter("a")).toBeUndefined();
  close();
  expect([l.head, l.given("a")]).toEqual([undefined, true]);
  expect(said).toBeGreaterThan(3);
});

test("with little left in the battery none is alive; on power again they come back", async () => {
  const l = new LiveCharacters(0);
  l.want("a");
  await soon();
  l.loaded("a");
  const b = Object.assign(new EventTarget(), { charging: false, level: 0.5 });
  const end = followBattery(l, async () => b as never);
  await soon();
  expect([l.saving, l.given("a")]).toEqual([false, true]);
  b.level = 0.15; b.dispatchEvent(new Event("levelchange"));
  expect([l.saving, l.given("a")]).toEqual([true, false]);
  b.charging = true; b.dispatchEvent(new Event("chargingchange"));
  expect([l.saving, l.given("a")]).toEqual([false, true]);
  end();
  b.charging = false; b.dispatchEvent(new Event("chargingchange"));
  expect(l.saving).toBe(false);
});
