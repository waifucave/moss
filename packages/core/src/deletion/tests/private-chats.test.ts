// Private chats (`SessionView.private`; the owner, 2026-12-24): each promise is a row. Known to MOSS Code's window alone, deleted when they are
// closed, a minute after the last window is gone, and at an engine's start; and nothing of one is left on the disk.
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { MOSS_EVENTS } from "@waifucave/moss-protocol";
import { noteAgentSession } from "../../agents/records";
import { MossApprovalBroker } from "../../approvals/broker";
import { chatFolderOf, chatsRootOf, receivedRootOf } from "../../bots/staged-files";
import { FakeApprovalBroker } from "../../contracts/fakes/approval-broker";
import { FakeClock, flush } from "../../contracts/fakes/clock";
import { FakeSessionDriver } from "../../contracts/fakes/session-host";
import type { ApprovalRequest } from "../../contracts/approval-broker";
import { sendCoreEvent } from "../../ipc/core-events";
import type { MossConn } from "../../ipc/moss";
import { DurableSessionHost } from "../../sessions/durable-host";
import { MossUsageCounter } from "../../usage/counter";
import { mossUsageDbPath, UsageLedger } from "../../usage/ledger";
import { PRIVATE_KEPT_MS, PrivateChats } from "../private-chats";

const cleanups: (() => void)[] = [];
afterEach(() => { for (const c of cleanups.splice(0).reverse()) c(); });

const SECRET = "the surprise party", SAVED = "11111111-2222-4333-8444-555555555555";

function world() {
  const home = mkdtempSync(join(tmpdir(), "moss-private-"));
  cleanups.push(() => { for (const d of [home, receivedRootOf(home), chatsRootOf(home)]) rmSync(d, { recursive: true, force: true }); });
  const clock = new FakeClock({ start: 1_800_000_000_000 });
  const runtime: string[] = [];
  let open = true;
  const engine = () => {
    const host = new DurableSessionHost({ home, clock, computer: "Studio", approvals: new FakeApprovalBroker({ clock }), warn: () => {} });
    const chats = new PrivateChats({ home, host, clock, windowOpen: () => open, files: { deleteRuntimeTranscript: async (id: string) => void runtime.push(id) } });
    return { host, chats };
  };
  const { host, chats } = engine();
  host.open({ id: "c_open", kind: "coding", computer: "Studio", title: "The table", root: "home/Studio/table" }, new FakeSessionDriver());
  const drivers = new Map<string, FakeSessionDriver>();
  const start = async (id = "c_private") => {
    drivers.set(id, new FakeSessionDriver());
    const folder = chatFolderOf(home, id);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "notes.txt"), SECRET);
    host.open({ id, kind: "coding", computer: "Studio", root: `home/Studio/${id}`, backend: "moss-code", chat: {}, private: true }, drivers.get(id)!);
    noteAgentSession(home, id, SAVED);
    await host.sendUser(id, { text: SECRET, device: "d_user", clientMessageId: crypto.randomUUID(), sentAt: clock.now() });
    await flush();
    return folder;
  };
  return { home, clock, host, chats, runtime, engine, start, drivers, windows: (on: boolean) => { open = on; if (!on) chats.windowClosed(); } };
}

/** Every file under MOSS's home and the chats' folders that names it or holds its words. */
function left(home: string): string[] {
  const out: string[] = [];
  const walk = (top: string, dir: string) => {
    for (const e of existsSync(dir) ? readdirSync(dir, { withFileTypes: true }) : []) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(top, p);
      if (e.name.includes("c_private") || (e.isFile() && /c_private|surprise party/.test(readFileSync(p, "utf8")))) out.push(relative(top, p));
    }
  };
  for (const top of [home, chatsRootOf(home), receivedRootOf(home)]) walk(top, top);
  return out;
}

test("no list, watch or record of all sessions has it; it is read by its id", async () => {
  const t = world(), views: string[] = [], records: string[] = [], shown: string[] = [];
  t.host.watch((v) => void views.push(v.id));
  t.host.watch((v) => void shown.push(v.id), { private: true });
  t.host.tap(({ view }) => void records.push(view.id));
  await t.start();
  expect(t.host.list().map((v) => v.id)).toEqual(["c_open"]);
  expect(t.host.list({ private: true }).map((v) => v.id)).toEqual(["c_open", "c_private"]);
  expect([views.includes("c_private"), records.includes("c_private"), shown.includes("c_private")]).toEqual([false, false, true]);
  expect(t.host.get("c_private")).toMatchObject({ private: true, chat: {} });
  expect(JSON.stringify(t.host.history("c_private"))).toContain(SECRET);
});

test("what it starts is private too; it has no copy and no side chat", async () => {
  const t = world();
  await t.start();
  t.host.open({ id: "c_child", kind: "coding", computer: "Studio", root: "home/Studio/x", startedBy: { kind: "session", session: "c_private" } }, new FakeSessionDriver());
  expect(t.host.get("c_child")?.private).toBe(true);
  expect(() => t.host.duplicate("c_private", "c_side", "A side", { side: true })).toThrow("private chat");
});

test("closing it takes the sessions it started along, and what those started; another chat's stay", async () => {
  const t = world();
  await t.start();
  await t.start("c_other");
  const began = (id: string, by: string) => t.host.open({ id, kind: "coding", computer: "Studio", root: "home/Studio/x", startedBy: { kind: "session", session: by } }, new FakeSessionDriver());
  began("c_child", "c_private");
  began("c_grandchild", "c_child");
  began("c_others", "c_other");
  began("c_plain", "c_open");
  await t.chats.close("c_private");
  expect(["c_private", "c_child", "c_grandchild"].map((id) => t.host.get(id))).toEqual([undefined, undefined, undefined]);
  expect(["c_other", "c_others", "c_open", "c_plain"].map((id) => t.host.get(id)?.id)).toEqual(["c_other", "c_others", "c_open", "c_plain"]);
});

test("closing it deletes it for good, and no other session can be closed so", async () => {
  const t = world(), folder = await t.start();
  expect(left(t.home).length).toBeGreaterThan(0);
  await t.chats.close("c_private");
  expect([t.host.get("c_private"), existsSync(folder), left(t.home), t.runtime]).toEqual([undefined, false, [], [SAVED]]);
  await t.chats.close("c_private");
  await expect(t.chats.close("c_open")).rejects.toThrow("Only a private chat");
  expect(t.host.get("c_open")).toBeDefined();
});

test("what it used is in Usage's sum as Private chats, with neither the chat nor the time of day", async () => {
  const t = world(), ledger = new UsageLedger({ path: mossUsageDbPath(t.home), computer: "Studio" });
  const counter = new MossUsageCounter({ ledger, host: t.host });
  cleanups.push(() => { counter.stop(); ledger.close(); });
  void counter.start();
  await t.start();
  const driver = t.drivers.get("c_private")!;
  driver.emit({ type: "turn_usage", model: "openai/gpt-6", inputTokens: 300, outputTokens: 40, costUsd: 0.25 });
  driver.end({ text: SECRET, usage: { inputTokens: 300, outputTokens: 40 } });
  await flush();
  const day = new Date(t.clock.now()).setHours(0, 0, 0, 0);
  expect(ledger.rows({ since: 0 }).rows).toEqual([{ id: expect.any(String), computer: "Studio", source: "moss", at: day, provider: "openai", model: "openai/gpt-6", session: "private-chats", inputTokens: 300, outputTokens: 40, costUsd: 0.25 }]);
  expect(ledger.summary({ from: 0, to: t.clock.now() + 1, groupBy: "source" })).toEqual([{ key: "private-chats", inputTokens: 300, outputTokens: 40, costUsd: 0.25 }]);
  await t.chats.close("c_private");
  await ledger.flushed();
  expect([ledger.totals().costUsd, left(t.home)]).toEqual([0.25, []]);
});

test("with no window of MOSS Code left it goes after a minute; one that comes back in time finds it", async () => {
  const t = world();
  await t.start();
  t.windows(false);
  t.clock.advance(PRIVATE_KEPT_MS - 1);
  t.windows(true);
  t.clock.advance(PRIVATE_KEPT_MS);
  await flush();
  expect(t.host.get("c_private")).toBeDefined();
  t.windows(false);
  t.clock.advance(PRIVATE_KEPT_MS);
  for (let n = 0; n < 200 && left(t.home).length > 0; n++) await new Promise((r) => setTimeout(r, 5));
  expect([t.host.get("c_private"), left(t.home)]).toEqual([undefined, []]);
});

test("a private chat stays with its phone across a reconnect and goes when that phone leaves", async () => {
  const t = world(), device = "phone00000000000000";
  const connect = (who: string) => ({
    caller: { kind: "user", client: "ios", device: who } as const,
    stream: { send() {}, follows: new Map<string, () => void>() },
  });
  const methods = t.chats.methods(), first = connect(device), second = connect(device), other = connect("phone00000000000001");
  const read = methods["session.phoneFeatures"]!, close = methods["session.closePrivate"]!;
  await read({}, first);
  await t.start();
  t.chats.started(device, "c_private");
  // What its agent starts is that phone's as well; one a window started is no phone's.
  t.host.open({ id: "agent_of_it", kind: "agent", computer: "Studio", parent: "c_private", root: "home/Studio/c_private" }, new FakeSessionDriver());
  expect([t.chats.startedOn("c_private"), t.chats.startedOn("agent_of_it"), t.chats.startedOn("c_open")]).toEqual([device, device, undefined]);
  await t.chats.close();
  expect(await read({}, first)).toMatchObject({ privateChats: ["c_private"] });
  expect(await read({}, other)).toMatchObject({ privateChats: [] });
  await expect(close({ id: "c_private" }, other)).rejects.toThrow("device that opened it");
  first.stream.follows.forEach((leave) => leave());
  t.clock.advance(PRIVATE_KEPT_MS - 1);
  expect(await read({}, second)).toMatchObject({ privateChats: ["c_private"] });
  t.clock.advance(PRIVATE_KEPT_MS);
  expect(t.host.get("c_private")?.private).toBe(true);
  second.stream.follows.forEach((leave) => leave());
  t.clock.advance(PRIVATE_KEPT_MS);
  for (let n = 0; n < 200 && left(t.home).length > 0; n++) await new Promise((r) => setTimeout(r, 5));
  expect([t.host.get("c_private"), left(t.home)]).toEqual([undefined, []]);
  expect(t.host.get("c_open")).toBeDefined();
});

test("an engine that starts again doesn't open it, and deletes it", async () => {
  const t = world();
  await t.start();
  const next = t.engine();
  expect([next.host.get("c_private"), next.host.list({ private: true }).map((v) => v.id)]).toEqual([undefined, ["c_open"]]);
  await next.chats.clearLeft();
  expect([left(t.home), t.runtime]).toEqual([[], [SAVED]]);
});

test("MOSS Code's window hears of it; no phone, plugin, terminal or MOSS's own window does", () => {
  const got: string[] = [];
  const conn = (name: string, o: object) => ({ connId: 1, caller: { kind: "user", client: "app" }, features: [], areas: new Set(["sessions"]), follows: new Map(), notify: () => void got.push(name), ...o }) as unknown as MossConn;
  const all = [conn("code", { role: "app", program: "code", surface: "code" }), conn("moss", { role: "app", program: "moss", surface: "moss" }), conn("phone", { role: "remote" }), conn("terminal", { role: "cli" })];
  const base = (MOSS_EVENTS.get("session_changed")!.fixture as { session: Record<string, unknown> }).session;
  const send = (more: object) => { got.length = 0; sendCoreEvent({ connections: () => all }, { type: "session_changed", ts: 5, session: { ...base, id: "c_private", kind: "coding", ...more } }); return [...got]; };
  expect(send({ private: true })).toEqual(["code"]);
  expect(send({}).length).toBeGreaterThan(1);
});

test("a card of its stays on this environment", async () => {
  const broker = new MossApprovalBroker({ clock: new FakeClock(), levels: () => "ask", localComputer: "Studio" });
  broker.setPrivateSessions((id) => id === "c_private");
  const ask = (session: string): ApprovalRequest => ({ kind: "tool", session, origin: "user", computers: ["Studio"], effect: "execute", fields: {} });
  void broker.request(ask("c_private"));
  void broker.request(ask("c_open"));
  for (let n = 0; n < 50 && broker.cards().length < 2; n++) await new Promise((r) => setTimeout(r, 1));
  const may = Object.fromEntries(broker.cards().map((c) => [c.session!, [broker.answerableBy(c.id, "phone00000000000000"), broker.answerableBy(c.id, undefined)]]));
  expect(may).toEqual({ c_private: [false, true], c_open: [true, true] });
});
