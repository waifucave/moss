// The "Sign in" card of a waiting connector: there is one of it, it goes when its session does, and turns nobody asked for get no more
// than the one thing a day they may bring up by themselves.
import { expect, test } from "bun:test";
import { MossApprovalBroker } from "../../src/approvals/broker";
import { ConnectorSignInCards, conversationOf, takesItsCards } from "../../src/approvals/connector-sign-in-card";
import { FakeSessionDriver } from "../../src/contracts/fakes/session-host";
import { DurableSessionHost } from "../../src/sessions/durable-host";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeClock } from "../../src/contracts/fakes/clock";

const DAY = 24 * 60 * 60_000;

function world(placeOf: (session: string) => string = (session) => (session.startsWith("run_") ? "b_alpha" : session)) {
  const clock = new FakeClock(), broker = new MossApprovalBroker({ clock, levels: () => "ask-risky" });
  let now = 10 * DAY, said: number | undefined;
  const cards = new ConnectorSignInCards({
    broker: () => broker, sessionOf: () => ({ bot: "alpha" }), waiting: (id) => ({ name: id, site: "example.org" }), signIn: async () => {},
    unasked: (session) => session.startsWith("run_"), own: { get: () => said, set: (at) => { said = at; } }, now: () => now,
    // A routine's run is a thread of its bot's conversation.
    placeOf,
  });
  const shown = () => broker.cards().map((c) => c.session);
  const notNow = async (session: string) => {
    const c = broker.cards().find((x) => x.session === session)!;
    expect(await broker.answer(c.id, { optionId: "later", hash: c.hash, proof: { via: "sealed-frame", frame: broker.frameChannel(c.id)!, input: "click", at: clock.now() } } as never, { role: "app" })).toBe("accepted");
    await Bun.sleep(0);
  };
  return { cards, broker, shown, notNow, later: (ms: number) => { now += ms; } };
}

test("one card of a connector, where it was last missed", async () => {
  const w = world();
  expect(w.cards.missed("s1", "notes", "api")).toBe(true);
  expect(w.cards.missed("s1", "notes", "api")).toBe(true);
  expect(w.cards.missed("s2", "notes", "api")).toBe(true);
  await Bun.sleep(0);
  expect(w.shown()).toEqual(["s2"]);
});

test("runs nobody asked for leave one card, not one each, and none while the person's own card waits", async () => {
  const w = world();
  // (The card is in the conversation the runs report to, so each may say it is shown.)
  expect(["run_1", "run_2", "run_3"].map((s) => w.cards.missed(s, "notes", "api"))).toEqual([true, true, true]);
  expect(w.shown()).toEqual(["b_alpha"]);
  const asked = world();
  asked.cards.missed("s1", "notes", "api");
  expect(asked.cards.missed("run_1", "notes", "api")).toBe(false);
  expect(asked.shown()).toEqual(["s1"]);
});

test("a run nobody asked for counts toward the one a day, and leaves a connector alone after Not now", async () => {
  const w = world();
  expect(w.cards.missed("run_1", "notes", "api")).toBe(true);
  expect(w.cards.missed("run_2", "calendar", "api")).toBe(false);
  w.later(DAY);
  expect(w.cards.missed("run_3", "calendar", "api")).toBe(true);
  await w.notNow("b_alpha");
  w.later(DAY);
  expect(w.cards.missed("run_4", "notes", "api")).toBe(false);
  // The person themselves is asked again in a session that hasn't been told no.
  expect(w.cards.missed("s9", "notes", "api")).toBe(true);
});

test("the card of a routine's run is its bot's conversation's, and stays when the run ends", async () => {
  const w = world();
  expect(w.cards.missed("run_1", "notes", "api")).toBe(true);
  w.cards.sessionEnded("run_1");
  await Bun.sleep(0);
  expect(w.shown()).toEqual(["b_alpha"]);
});

test("a session that ends takes its card with it", async () => {
  const w = world();
  w.cards.missed("s1", "notes", "api");
  w.cards.sessionEnded("s1");
  await Bun.sleep(0);
  expect(w.shown()).toEqual([]);
  expect(w.cards.missed("s2", "notes", "api")).toBe(true);
});

test("over a real session host, as the engine wires it: the run's card is the conversation's and outlives the run and a stopped conversation; a removed bot takes it", async () => {
  const home = mkdtempSync(join(tmpdir(), "moss-card-"));
  const host = new DurableSessionHost({ home, clock: new FakeClock() });
  try {
    host.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, new FakeSessionDriver());
    host.open({ id: "run_1", kind: "side-thread", bot: "alpha", parent: "b_alpha", computer: "Studio" }, new FakeSessionDriver());
    const w = world((session) => conversationOf((id) => host.get(id), session));
    host.watch((view) => { if (takesItsCards(view)) w.cards.sessionEnded(view.id); });
    expect(w.cards.missed("run_1", "notes", "api")).toBe(true);
    await host.stop("run_1", "the run ended");
    await host.stop("b_alpha", "stopped by the user");
    await Bun.sleep(0);
    expect([host.get("run_1")?.status, host.get("b_alpha")?.status, w.shown()]).toEqual(["stopped", "stopped", ["b_alpha"]]);
    w.cards.botGone("alpha");
    await Bun.sleep(0);
    expect(w.shown()).toEqual([]);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
