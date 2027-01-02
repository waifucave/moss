// The core's own updates reach the notifier plugins (spec §10; row 25 of lane B's plugins checklist: before this, only a
// plugin's own `notify.send` did). Over the real plugin registry and real plugin host (a temp plugin with a `notifiers`
// entry whose host half keeps what it was handed), a real session host's bot conversation with a fake driver, the real
// notify service and `CoreNotices`: a bot's turn the user didn't start ends and the notifier hears `message` with the bot
// and the session and none of the words; the user's own turn tells it nothing, and their next message clears; an agent's
// report, a routine's result and a waiting card or question each come as their own kind. Temp home, the fake approval
// broker, an in-memory secret store; nothing opens a window.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PLUGIN_API_VERSION, type NotifierUpdate } from "@waifucave/moss-plugin-sdk";
import type { Caller, SessionView } from "@waifucave/moss-protocol";
import { FakeApprovalBroker } from "../../contracts/fakes/approval-broker";
import { FakeClock, flush } from "../../contracts/fakes/clock";
import { MemorySecretStore } from "../../contracts/fakes/secret-store";
import { FakeSessionDriver } from "../../contracts/fakes/session-host";
import { startPluginHost } from "../../plugin-host/daemon-host";
import { openPluginRegistry } from "../../registry/open";
import { DurableSessionHost } from "../../sessions/durable-host";
import type { SessionRecord } from "../../contracts/session-host";
import { CoreNotices, FINISH_MIN_MS, LATE_AFTER_MS } from "../core-updates";
import { NotifyService } from "../service";

const temps: string[] = [];
afterAll(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });
const USER: Caller = { kind: "user", client: "app" };

async function until<T>(what: string, ms: number, f: () => T | undefined | Promise<T | undefined>): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await f();
    if (v !== undefined) return v;
    if (Date.now() > end) throw new Error(`${what}: not within ${ms} ms`);
    await Bun.sleep(20);
  }
}

/** A third-party notifier: keeps each update it is handed and each `clear`, and reports them. */
const NOTIFIER_HOST = `
const got = [];
export const notifier = {
  notify: async (update) => { got.push({ ...update }); },
  clear: async () => { got.push({ cleared: true }); },
};
export const seen = async () => got;
`;

describe("the core's own updates reach the notifier plugins", () => {
  test("over a real host: a non-user turn's end, an agent's report and a routine's result come as their kinds; the user's turn tells nothing and their message clears", async () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "moss-e-core-notices-")));
    temps.push(home);
    const broker = new FakeApprovalBroker({ clock: new FakeClock() });
    const secrets = new MemorySecretStore();
    const opened = await openPluginRegistry({ mossHome: home, os: "macos", broker, secrets, settleMs: 60_000 });
    const folder = join(home, "plugins", "pinger");
    mkdirSync(join(folder, "host"), { recursive: true });
    writeFileSync(join(folder, "moss.json"), JSON.stringify({
      manifest: 1, id: "pinger", name: "Pinger", version: "1.0.0", engines: { moss: `^${PLUGIN_API_VERSION}` }, host: { entry: "host/index.js" },
      contributes: { notifiers: [{ id: "ping", name: "Pinger", handler: "notifier" }] },
    }));
    writeFileSync(join(folder, "package.json"), "{\"type\":\"module\"}");
    writeFileSync(join(folder, "host", "index.js"), NOTIFIER_HOST);
    const clock = new FakeClock({ start: Date.now() });
    const ph = await startPluginHost({ home, computer: "Studio", registry: opened.registry, secrets, clock });
    const service = new NotifyService({ home, computer: "Studio", clock, registry: opened.registry, host: () => ph.host });
    const sessions = new DurableSessionHost({ home, clock });
    const driver = new FakeSessionDriver();
    sessions.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, driver);
    const notices = new CoreNotices({ host: sessions, sink: service });
    try {
      await opened.folders.installed("pinger", "user-app");
      const { card } = await opened.registry.installed("pinger", "app");
      const shown = broker.cards().find((c) => c.id === card)!;
      await broker.answer(card!, { optionId: "approve", hash: shown.hash, proof: { via: "sealed-frame", frame: broker.frameChannel(card!)!, input: "click", at: Date.now() }, ...((shown.children ?? []).some((c) => c.checked) ? { children: shown.children!.filter((c) => c.checked).map((c) => c.id) } : {}) }, { role: "app" });
      await until("the notifier running", 15_000, () => (opened.registry.get("pinger")?.state === "running" ? true : undefined));
      const seen = async () => (await ph.host.invoke<Record<string, unknown>[]>({ pluginId: "pinger", handler: "seen", args: null, caller: USER }));
      const updates = async () => (await seen()).filter((u) => u.kind !== undefined) as unknown as NotifierUpdate[];
      const endTurn = async () => { await until("a turn running", 5_000, () => (driver.running ? true : undefined)); driver.end({ text: "done" }); await flush(); };

      // The user's own turn: nothing.
      await sessions.sendUser("b_alpha", { text: "hi", device: "d1", sentAt: clock.now(), clientMessageId: "c1" } as never);
      await endTurn();
      await Bun.sleep(150);
      expect(await updates()).toEqual([]);

      // A plugin's message starts a turn of its own; its end is the bot's message to the user: one `message`, the bot and
      // the session, never the words.
      await sessions.deliver("b_alpha", { from: "plugin", pluginId: "somebody", text: "SECRET WORDS" });
      await endTurn();
      const first = await until("the message update", 10_000, async () => (await updates()).find((u) => u.kind === "message"));
      expect(first).toMatchObject({ kind: "message", bot: "alpha", session: "b_alpha", unseen: 1, sender: { pluginId: "moss", name: "MOSS", bundled: true } });
      expect(JSON.stringify(await seen())).not.toContain("SECRET WORDS");

      // An agent's report is the bot's alone: what the bot says of it is the message. So is a routine's, however it comes.
      await sessions.deliver("b_alpha", { from: "task-notification", agent: "a1", backend: "claude-code", stopReason: "end_turn", text: "report", transcript: "t" } as never);
      await Bun.sleep(150);
      expect((await updates()).map((u) => u.kind)).toEqual(["message"]);
      await endTurn();
      await until("the bot's word on the report", 10_000, async () => ((await updates()).length === 2 ? true : undefined));
      await sessions.deliver("b_alpha", { from: "routine", routine: "daily", name: "Daily", sideThread: "s1", text: "ok", failed: true });
      await Bun.sleep(150);
      expect((await updates()).map((u) => [u.kind, u.unseen])).toEqual([["message", 1], ["message", 2]]);

      // The end of the bot's turn on a report is the message update.
      await sessions.deliver("b_alpha", { from: "routine", routine: "daily2", name: "Daily2", sideThread: "s2", text: "ok", failed: false, notify: true });
      await endTurn();
      await until("the write-up's message update", 10_000, async () => ((await updates()).filter((u) => u.kind === "message").length === 3 ? true : undefined));
      expect((await updates()).map((u) => u.kind)).toEqual(["message", "message", "message"]);

      // A routine report the bot deliberately leaves quiet (its turn ends saying nothing): no message update.
      await sessions.deliver("b_alpha", { from: "routine", routine: "daily3", name: "Daily3", sideThread: "s3", text: "nothing new", failed: false, notify: true });
      await until("the quiet turn running", 10_000, () => (driver.running ? true : undefined));
      driver.end({});
      await flush();
      await Bun.sleep(200);
      expect((await updates()).map((u) => u.kind)).toEqual(["message", "message", "message"]);

      // The user's next message: every notifier is told to clear, and the count starts again.
      await sessions.sendUser("b_alpha", { text: "back", device: "d1", sentAt: clock.now(), clientMessageId: "c2" } as never);
      await until("the clear", 10_000, async () => ((await seen()).some((u) => u.cleared === true) ? true : undefined));
      await endTurn();
      await sessions.deliver("b_alpha", { from: "plugin", pluginId: "somebody", text: "again" });
      await endTurn();
      await until("the count starting again", 10_000, async () => ((await updates()).filter((u) => u.kind === "message").at(-1)?.unseen === 1 && (await updates()).filter((u) => u.kind === "message").length === 4 ? true : undefined));
    } finally {
      notices.close();
      service.close();
      await ph.close();
      opened.close();
    }
  }, 90_000);

  test("a card or a question that now waits comes as `card` / `question`; one taken off clears; a session that isn't a bot's conversation tells nothing", () => {
    const watchers: ((v: SessionView) => void)[] = [];
    const got: string[] = [];
    const view = (id: string, kind: SessionView["kind"], needsYou?: { cards: number; questions: number }): SessionView => ({ id, kind, bot: "luna", computer: "Studio", status: "idle", startedAt: 1, updatedAt: 1, ...(needsYou ? { needsYou } : {}) } as SessionView);
    const notices = new CoreNotices({
      host: { watch: (fn) => (watchers.push(fn), () => {}), list: () => [], subscribe: () => () => {} },
      sink: { core: (u) => void got.push(`${u.kind}:${u.bot}:${u.session}`), answered: (bot) => void got.push(`answered:${bot}`) },
    });
    const emit = (v: SessionView) => watchers.forEach((w) => w(v));
    emit(view("b_luna", "bot", { cards: 0, questions: 0 })); // first sight: followed
    emit(view("b_luna", "bot", { cards: 1, questions: 0 }));
    emit(view("b_luna", "bot", { cards: 1, questions: 1 }));
    emit(view("b_luna", "bot", { cards: 0, questions: 1 }));
    emit(view("t_1", "side-thread", { cards: 0, questions: 0 }));
    emit(view("t_1", "side-thread", { cards: 2, questions: 0 }));
    expect(got).toEqual(["card:luna:b_luna", "question:luna:b_luna", "answered:luna"]);
    notices.close();
  });

  test("a bot's conversation read, on any device, clears it, but not while a card or a question waits in it; one that was deleted clears and is let go of", () => {
    const watchers: ((v: SessionView) => void)[] = [], got: string[] = [];
    let let_go = 0;
    const view = (cards: number): SessionView => ({ id: "b_luna", kind: "bot", bot: "luna", computer: "Studio", status: "idle", startedAt: 1, updatedAt: 1, needsYou: { cards, questions: 0 } } as SessionView);
    const notices = new CoreNotices({
      host: { watch: (fn) => (watchers.push(fn), () => {}), list: () => [view(0)], subscribe: () => () => { let_go++; } },
      sink: { core: (u) => void got.push(u.kind), answered: (key) => void got.push(`answered:${key}`) },
    });
    const emit = (v: SessionView) => watchers.forEach((w) => w(v));
    notices.summary("luna", false);
    notices.summary("alpha", false);
    expect(got).toEqual(["answered:luna"]);
    emit(view(1));
    notices.summary("luna", false);
    expect(got).toEqual(["answered:luna", "card"]);
    notices.gone("b_luna");
    expect([got.at(-1), let_go]).toEqual(["answered:luna", 1]);
    notices.close();
  });

  test("what waits for the person is each card and question, and a conversation with something new to read where neither waits; read or answered, it is over", () => {
    const watchers: ((v: SessionView) => void)[] = [];
    let over = 0;
    const view = (id: string, kind: SessionView["kind"], more: Partial<SessionView> = {}): SessionView => ({ id, kind, computer: "Studio", status: "idle", startedAt: 1, updatedAt: 1, ...(kind === "bot" ? { bot: id.slice(2) } : {}), ...more } as SessionView);
    const notices = new CoreNotices({
      host: { watch: (fn) => (watchers.push(fn), () => {}), list: (f) => [view("b_luna", "bot"), view("b_alpha", "bot"), view("s_1", "coding"), view("s_2", "coding", { startedBy: { kind: "bot", bot: "luna" } } as never)].filter((v) => v.kind === f?.kind), subscribe: () => () => {} },
      sink: { core: () => {}, answered: () => {} }, unread: (bot) => bot === "luna", over: () => { over++; },
    });
    const emit = (v: SessionView) => watchers.forEach((w) => w(v));
    const waits = () => notices.waiting().map((n) => `${n.kind}:${n.bot ?? n.session}`).sort();
    expect(waits()).toEqual(["message:luna"]);
    emit(view("b_alpha", "bot", { needsYou: { cards: 2, questions: 1 } }));
    notices.summary("alpha", true);
    emit(view("s_1", "coding", { unread: true }));
    // One a bot started is the bot's to read.
    emit(view("s_2", "coding", { unread: true, startedBy: { kind: "bot", bot: "luna" } } as never));
    expect(waits()).toEqual(["agent-finished:s_1", "card:alpha", "card:alpha", "message:luna", "question:alpha"]);
    expect(over).toBe(0);
    notices.summary("luna", false);
    emit(view("s_1", "coding"));
    emit(view("b_alpha", "bot", { needsYou: { cards: 1, questions: 0 } }));
    expect([over, waits()]).toEqual([3, ["card:alpha"]]);
    notices.gone("b_alpha");
    expect([over, waits()]).toEqual([4, []]);
    notices.close();
  });

  test("what another environment ran: a bot's message is told here too, its phones are that one's; one that comes late is told once, and only while it is unread; a session is its own to tell", async () => {
    let watch: (v: SessionView) => void = () => {};
    const heard = new Map<string, (r: SessionRecord) => void>(), got: string[] = [], pushed: string[] = [];
    const view = (id: string, kind: SessionView["kind"], more: Partial<SessionView> = {}): SessionView => ({ id, kind, computer: "Laptop", status: "idle", startedAt: 1, updatedAt: 1, title: "Harbour", ...(kind === "bot" ? { bot: id.slice(2) } : {}), ...more } as SessionView);
    const now = 10 * LATE_AFTER_MS;
    const notices = new CoreNotices({
      host: { watch: (fn) => { watch = fn; return () => {}; }, list: (f) => [view("b_luna", "bot"), view("s_1", "coding")].filter((v) => v.kind === f?.kind), subscribe: (id, fn) => { heard.set(id, fn); return () => {}; } },
      sink: { core: (u) => void got.push(`${u.kind}:${u.bot ?? u.session}`), answered: () => {} }, now: () => now, lateMs: 5, name: () => "Luna",
      phone: (u, _text, how) => void pushed.push(`${u.kind}:${how.title}${how.copied === true ? ":copied" : ""}`),
    });
    const turn = (id: string, at: number, from: string | undefined, origin = "routine") => {
      const more = from === undefined ? {} : { copiedFrom: from };
      heard.get(id)!({ type: "turn_started", origin, ts: at - 2 * FINISH_MIN_MS, ...more } as never);
      heard.get(id)!({ type: "turn_ended", ts: at, end: { reason: "end_turn", text: "Rain at five." }, ...more } as never);
    };
    turn("b_luna", now, "laptop");
    turn("s_1", now, "laptop");
    turn("b_luna", now, undefined);
    expect([got.splice(0), pushed.splice(0)]).toEqual([["message:luna", "message:luna"], ["message:Luna:copied", "agent-finished:Harbour:copied", "message:Luna"]]);
    // A night's messages, once this computer wakes.
    const night = async (unread: boolean) => { turn("s_1", now - 2 * LATE_AFTER_MS, "laptop"); for (const n of [5, 4, 3]) turn("b_luna", now - n * LATE_AFTER_MS, "laptop"); notices.summary("luna", unread); await Bun.sleep(20); return got.splice(0); };
    expect([await night(true), await night(false), pushed]).toEqual([["message:luna"], [], []]);
    // A question there, and one in a session that is only listed here.
    heard.get("b_luna")!({ type: "driver", event: { type: "question_asked" }, ts: now, copiedFrom: "laptop" } as never);
    watch(view("b_luna", "bot", { needsYou: { cards: 0, questions: 1 } }));
    watch(view("s_1", "coding", { listed: true, needsYou: { cards: 1, questions: 0 } }));
    expect([got, pushed]).toEqual([["question:luna"], ["question:Luna:copied", "card:Harbour:copied"]]);
    notices.close();
  });

  test("a session the person ended or archived takes what was told of it along", () => {
    let watch: (v: SessionView) => void = () => {}, over = 0;
    const answered: string[] = [];
    const view = (id: string, more: Partial<SessionView> = {}): SessionView => ({ id, kind: "coding", computer: "Studio", status: "idle", startedAt: 1, updatedAt: 1, unread: true, ...more } as SessionView);
    const notices = new CoreNotices({
      host: { watch: (fn) => { watch = fn; return () => {}; }, list: (f) => (f?.kind === "coding" ? [view("s_1"), view("s_2")] : []), subscribe: () => () => {} },
      sink: { core: () => {}, answered: (key) => void answered.push(key) }, over: () => { over++; },
    });
    const waits = () => notices.waiting().map((n) => n.session);
    expect(waits()).toEqual(["s_1", "s_2"]);
    watch(view("s_1", { archived: true }));
    expect([over, waits()]).toEqual([1, ["s_2"]]);
    watch(view("s_2", { status: "stopped" }));
    expect([over, waits(), answered]).toEqual([2, [], ["s_2"]]);
    notices.close();
  });
});
