// The notifications an engine leaves on the desktop when it ends (left-notices.ts): the next one takes away those whose session waits for nothing or was read.
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeClock } from "../../contracts/fakes/clock";
import { LeftNotices, LEFT_RETRY_MS } from "../left-notices";

const homes: string[] = [];
afterEach(() => { for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true }); });

function world() {
  const home = mkdtempSync(join(tmpdir(), "moss-left-")), clock = new FakeClock(), waiting = new Map<string, number>(), news = new Set<string>(), closed: (string | undefined)[] = [];
  homes.push(home);
  const app = { there: true };
  let heard: (v: never) => void = () => {};
  const host = {
    get: (id: string) => (waiting.has(id) ? { id, needsYou: { cards: 0, questions: waiting.get(id)! } } : undefined) as never,
    watch: (fn: (v: never) => void) => { heard = fn; return () => { heard = () => {}; }; },
  };
  /** An engine's start: the one before has ended, and took nothing away. */
  const engine = () => new LeftNotices({ home, clock, desktop: { notify: () => app.there, close: (id) => { if (app.there) closed.push(id); return app.there; } } });
  const say = (id: string, questions: number) => { waiting.set(id, questions); heard({ id, needsYou: { cards: 0, questions } } as never); };
  const unread = (id: string) => news.has(id);
  return { home, clock, news, unread, waiting, closed, app, host, engine, say, taken: () => closed.splice(0) };
}

test("a card that went with its engine: its notification goes at the next start, a finished session's stays until it is read, and a question that still waits keeps its own until it is answered", () => {
  const w = world(), first = w.engine();
  first.notify({ id: "code:s_card", title: "Harbour" }, ["s_card"]);
  first.notify({ id: "code:s_done", title: "Garden", body: "Is done" }, [], ["s_done"]);
  first.notify({ id: "code:s_read", title: "Orchard", body: "Is done" }, [], ["s_read"]);
  first.notify({ id: "notifier:about-nothing", title: "A plugin's" });
  first.notify({ id: "moss/notifications:question:alpha", title: "Alpha" }, ["b_alpha"]);
  expect(readFileSync(join(w.home, "desk-notices.json"), "utf8")).not.toMatch(/Harbour|Alpha|Garden|plugin/);
  w.waiting.set("b_alpha", 1);
  w.news.add("s_done");
  const next = w.engine();
  next.follow(w.host, w.unread);
  expect(w.taken()).toEqual(["code:s_card", "code:s_read"]);
  w.say("b_alpha", 1);
  expect(w.taken()).toEqual([]);
  w.say("b_alpha", 0);
  expect(w.taken()).toEqual(["moss/notifications:question:alpha"]);
  w.news.clear();
  next.read();
  expect(w.taken()).toEqual(["code:s_done"]);
  // Nothing is left for the one after.
  w.engine().follow(w.host, w.unread);
  expect(w.taken()).toEqual([]);
});

test("the app comes after the engine: the notification goes once the app is there; one shown anew under the same name is this engine's own", () => {
  const w = world(), first = w.engine();
  for (const id of ["s_a", "s_b"]) first.notify({ id: `code:${id}`, title: id }, [id]);
  w.app.there = false;
  const next = w.engine(), off = next.follow(w.host, w.unread);
  w.clock.advance(LEFT_RETRY_MS);
  expect(w.taken()).toEqual([]);
  w.app.there = true;
  next.notify({ id: "code:s_b", title: "s_b" }, ["s_b"]);
  w.clock.advance(LEFT_RETRY_MS);
  expect(w.taken()).toEqual(["code:s_a"]);
  w.clock.advance(LEFT_RETRY_MS * 3);
  expect(w.taken()).toEqual([]);
  off();
});

test("one that was answered while its engine ran is nothing for the next", () => {
  const w = world(), first = w.engine();
  first.notify({ id: "code:s_a", title: "s_a" }, ["s_a"]);
  first.close("code:s_a");
  expect(w.taken()).toEqual(["code:s_a"]);
  w.engine().follow(w.host, w.unread);
  expect(w.taken()).toEqual([]);
});
