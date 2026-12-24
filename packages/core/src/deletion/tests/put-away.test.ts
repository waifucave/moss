// Taking a session of an environment that is out off the lists (deletion/put-away.ts): gone from every environment of the person's, also from one
// that was off, although another still sends its copy; nothing of the session or of the files here is deleted, and it is back when that
// environment is paired again.
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeApprovalBroker } from "../../contracts/fakes/approval-broker";
import { FakeClock } from "../../contracts/fakes/clock";
import type { CardOpener, MethodContext } from "../../devices/rpc";
import { DurableSessionHost } from "../../sessions/durable-host";
import { outdirPath } from "../../sessions/outdir";
import { PutAway } from "../put-away";
import { letGoOfCopies, sessionDeletionMethods } from "../session-rpc";
import { isDeletedSession } from "../tombstones";

const homes: string[] = [];
afterEach(() => { for (const d of homes.splice(0)) rmSync(d, { recursive: true, force: true }); });
const CLI = { caller: { kind: "user", client: "cli" } } as MethodContext, APP = { caller: { kind: "user", client: "app" } } as MethodContext;

/** The person's environments but Laptop, each with its sessions, told of one another while both are on. */
function group(...names: string[]) {
  const all = new Map<string, ReturnType<typeof env>>(), on = new Set(names), laptop = { out: true };
  const of = (project?: string) => (project === undefined ? {} : { project: { id: project, name: "Plans" } });
  const env = (name: string) => {
    const home = mkdtempSync(join(tmpdir(), "moss-put-away-"));
    homes.push(home);
    const clock = new FakeClock({ start: 1_800_000_000_000 });
    const host = new DurableSessionHost({ home, clock, approvals: new FakeApprovalBroker({ clock }), warn: () => {}, computer: name });
    const heard = { out: true }, removed: string[] = [];
    const out = (c: string) => c === "Laptop" && laptop.out && heard.out;
    const deps = {
      home, host, computer: () => name, openCard: (async () => ({ allowed: Promise.resolve(false) })) as CardOpener,
      bots: { mainSession: () => "none", conversationDeleted: async () => undefined, sessionRemoved: (id: string) => void removed.push(id) },
    };
    const start = () => new PutAway({
      home, out, remove: (ids) => letGoOfCopies(deps, ids), up: () => [...on].filter((n) => n !== name && on.has(name)),
      tell: async (to, putAway) => { await all.get(to)!.away.hear({ sessions: [], putAway: JSON.parse(JSON.stringify(putAway)) }, name); },
    });
    const e = {
      home, host, heard, removed, away: start(), restart: () => { e.away = start(); },
      /** Laptop lists its session here. */
      list: (id: string, project?: string) => { if (!e.away.has(id)) host.listAs({ id, kind: "coding", computer: "Laptop", title: id, status: "idle", startedAt: 1, updatedAt: 2, root: "home/Laptop/plans", backend: "moss-code", ...of(project) } as never, of(project) as never, "Laptop"); },
      has: (id: string) => host.get(id) !== undefined,
      methods: (openCard?: CardOpener) => sessionDeletionMethods({ ...deps, ...(openCard === undefined ? {} : { openCard }), there: { up: () => false, out, delete: async () => { throw new Error("nothing is deleted there"); } }, putAway: (ids, c) => e.away.put(ids, c) }),
    };
    return e;
  };
  for (const n of names) all.set(n, env(n));
  return { all, on, laptop, of: (n: string) => all.get(n)! };
}
const [ONE, TWO] = ["c_aaaa11112222", "c_bbbb11112222"];
/** Something goes on by itself after the answer, as long as the drive takes: waited for until it is so, ten seconds at most. */
const until = async (is: () => boolean): Promise<void> => { for (const end = Date.now() + 10_000; !is() && Date.now() < end;) await Bun.sleep(5); };

test("the person's yes takes it off every environment's list, also of one that was off; the others' sessions stay, and it is back once its environment is paired again", async () => {
  const g = group("Studio", "Server", "Tower");
  for (const e of g.all.values()) { e.list(ONE); e.list(TWO); }
  g.on.delete("Tower");
  const { host, home, removed } = g.of("Studio");
  mkdirSync(outdirPath(home, ONE), { recursive: true });
  writeFileSync(join(outdirPath(home, ONE), "report.md"), "kept");
  expect(await g.of("Studio").methods()["session.delete"]!({ id: ONE, confirm: true }, CLI)).toEqual({ applied: true });
  await until(() => !g.of("Studio").has(ONE) && !g.of("Server").has(ONE));
  expect([...g.all.values()].map((e) => [e.has(ONE), e.has(TWO)])).toEqual([[false, true], [false, true], [true, true]]);
  expect(removed).toEqual([ONE]);
  // Nothing of it is deleted: no file here, and nothing is written down that would keep it from coming again.
  expect([existsSync(join(outdirPath(home, ONE), "report.md")), isDeletedSession(home, ONE)]).toEqual([true, false]);
  // Tower is on again, and hears it.
  g.on.add("Tower");
  g.of("Server").away.up("Tower");
  await until(() => !g.of("Tower").has(ONE));
  expect(g.of("Tower").has(ONE)).toBe(false);
  // Another one's copy doesn't bring it back, also after a start.
  g.of("Studio").restart();
  expect([g.of("Studio").away.has(ONE), g.of("Studio").away.has(TWO)]).toEqual([true, false]);
  // Paired again: Laptop lists what it keeps.
  g.laptop.out = false;
  for (const e of g.all.values()) { expect(e.away.has(ONE)).toBe(false); e.list(ONE); }
  expect([...g.all.values()].map((e) => e.has(ONE))).toEqual([true, true, true]);
  // What was said before is over, also when Laptop is out once more.
  for (const n of g.on) for (const m of g.on) if (n !== m) g.of(n).away.up(m);
  g.laptop.out = true;
  await Bun.sleep(20);
  expect([...g.all.values()].map((e) => [e.away.has(ONE), e.has(ONE)])).toEqual([[false, true], [false, true], [false, true]]);
  expect(host.get(ONE)?.computer).toBe("Laptop");
});

test("one that hasn't heard yet that the environment is out takes it off its list when it does", async () => {
  const g = group("Studio", "Server");
  for (const e of g.all.values()) e.list(ONE);
  g.of("Server").heard.out = false;
  await g.of("Studio").away.put([ONE], "Laptop");
  await Bun.sleep(20);
  expect(g.of("Server").has(ONE)).toBe(true);
  g.of("Server").heard.out = true;
  await g.of("Server").away.isOut("Laptop");
  expect(g.of("Server").has(ONE)).toBe(false);
});

test("the card says what happens, with no word of deleting; a project's main session goes with those of its sessions that are there; a no changes nothing", async () => {
  const g = group("Studio");
  const e = g.of("Studio");
  e.list(ONE, ONE);
  e.list(TWO, ONE);
  let asked: { fields: { title: { text: string }; what: { text: string }; detail: { rows: { label: string; value: string }[] } } } | undefined;
  const card = (yes: boolean): CardOpener => async (req) => { asked = req as never; return { card: "card_1", allowed: Promise.resolve(yes) }; };
  expect(await e.methods(card(false))["session.delete"]!({ id: ONE }, APP)).toEqual({ applied: false, card: "card_1" });
  expect([asked!.fields.title.text, asked!.fields.what.text]).toEqual(["Take this session off your lists?", "Laptop isn't one of your environments any more. The session itself stays there. It goes from the lists of all your environments, and is back if Laptop is ever paired again."]);
  expect(asked!.fields.detail.rows.map((r) => r.label)).toEqual(["The session", "Its id", "Goes with it", "With it, of its project"]);
  expect(JSON.stringify([asked!.fields, (asked as unknown as { options: unknown }).options])).not.toMatch(/delet/i);
  await Bun.sleep(10);
  expect([e.has(ONE), e.has(TWO)]).toEqual([true, true]);
  await e.methods(card(true))["session.delete"]!({ id: ONE }, APP);
  await until(() => !e.has(ONE) && !e.has(TWO));
  expect([e.has(ONE), e.has(TWO)]).toEqual([false, false]);
});
