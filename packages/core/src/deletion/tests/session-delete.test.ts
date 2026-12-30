// Deleting a session (the deletion lane, item 3): the person only; the session, the sessions it started and every file a
// session id names under the home (and its staged images' temp folder) go; a stop in the middle is finished at the next
// start; nothing outside what it names is touched, and a link in its folders is removed, never followed.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { MOSS_ERR } from "@waifucave/moss-protocol";
import { FakeApprovalBroker } from "../../contracts/fakes/approval-broker";
import { FakeClock } from "../../contracts/fakes/clock";
import { FakeSessionDriver } from "../../contracts/fakes/session-host";
import type { CardOpener, MethodContext } from "../../devices/rpc";
import { DurableSessionHost } from "../../sessions/durable-host";
import { outdirPath } from "../../sessions/outdir";
import { transcriptPaths } from "../../agents/transcript";
import { sessionTmpDirPath } from "../../agent/session-tmp";
import { runtimeStderrPath } from "../../runtime-sdk/turn-loop/runtime-stderr";
import { deleteSession, sessionDeletionMethods } from "../session-rpc";
import { finishSessionDeletions, journalSessionDeletion } from "../session-files";
import { chatFolderOf, chatsRootOf, receivedRootOf } from "../../bots/staged-files";
import { isDeletedSession } from "../tombstones";
import { SessionLists } from "../../sessions/kept-there";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0).reverse()) c();
});

function world(o: { computer?: string } = {}) {
  const home = mkdtempSync(join(tmpdir(), "moss-session-del-"));
  const tmp = mkdtempSync(join(tmpdir(), "moss-session-tmp-"));
  const before = process.env.MOSS_TMPDIR;
  process.env.MOSS_TMPDIR = tmp;
  const outside = mkdtempSync(join(tmpdir(), "moss-outside-"));
  writeFileSync(join(outside, "keep.txt"), "the person's file");
  const clock = new FakeClock({ start: 1_800_000_000_000 });
  const host = new DurableSessionHost({ home, clock, approvals: new FakeApprovalBroker({ clock }), warn: () => {}, ...o });
  cleanups.push(() => {
    if (before === undefined) delete process.env.MOSS_TMPDIR;
    else process.env.MOSS_TMPDIR = before;
    for (const d of [home, tmp, outside, receivedRootOf(home), chatsRootOf(home)]) rmSync(d, { recursive: true, force: true });
  });
  const deletedRuntime: string[] = [];
  const removed: string[] = [];
  const deps = {
    home, host, openCard: (async () => ({ allowed: Promise.resolve(false) })) as CardOpener,
    files: { deleteRuntimeTranscript: async (b: string) => void deletedRuntime.push(b) },
    bots: { mainSession: () => "none", conversationDeleted: async () => undefined, sessionRemoved: (id: string) => void removed.push(id) },
  };
  return { home, tmp, outside, host, clock, deps, deletedRuntime, removed };
}

/** Every file and folder under `root` whose path names `needle`. */
function named(root: string, needle: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.name.includes(needle)) out.push(relative(root, p));
      if (e.isDirectory() && !e.isSymbolicLink()) walk(p);
    }
  };
  walk(root);
  return out;
}

/** Every file under `root` whose contents name `needle`. */
function contentsNaming(root: string, needle: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory() && !e.isSymbolicLink()) walk(p);
      else if (e.isFile() && readFileSync(p).includes(needle)) out.push(relative(root, p));
    }
  };
  walk(root);
  return out;
}

/** The files the writers keep beside a session, made where each writer makes them. */
function writeSideFiles(home: string, id: string, outside: string): void {
  mkdirSync(join(home, "sessions-runtime"), { recursive: true });
  writeFileSync(join(home, "sessions-runtime", `${id}.json`), JSON.stringify({ backendSessionId: "0b5b7c2e-1111-4222-8333-944455556666" }));
  writeFileSync(runtimeStderrPath(home, id), "SENTINEL stderr");
  mkdirSync(outdirPath(home, id), { recursive: true });
  writeFileSync(join(outdirPath(home, id), "report.md"), "out");
  // A link the session's outputs folder holds to the person's own folder: removed as a link, never followed.
  symlinkSync(outside, join(outdirPath(home, id), "link-out"));
  const agents = transcriptPaths(home, id).dir;
  mkdirSync(agents, { recursive: true });
  writeFileSync(join(agents, "acp.ndjson"), "{}");
  // A stopped agent's record, which a stop leaves for a later message to resume it by.
  // What the local model had read of it.
  mkdirSync(join(home, "sessions-runtime", "local-model", "engine"), { recursive: true });
  writeFileSync(join(home, "sessions-runtime", "local-model", "engine", `${id}.kv`), "kv");
  mkdirSync(join(home, "run", "agents"), { recursive: true });
  writeFileSync(join(home, "run", "agents", `${id}.json`), "{}");
  mkdirSync(join(home, "scratch", "_", id), { recursive: true });
  writeFileSync(join(home, "scratch", "_", id, "work.txt"), "w");
  mkdirSync(sessionTmpDirPath(id), { recursive: true });
  writeFileSync(join(sessionTmpDirPath(id), "image.png"), "png");
  // A file a paired phone sent to it, in the folder beside the home.
  mkdirSync(join(receivedRootOf(home), id, "phone-1"), { recursive: true });
  writeFileSync(join(receivedRootOf(home), id, "phone-1", "notes.pdf"), "pdf");
}

describe("deleting a session", () => {
  test("a chat's own folder goes with it, another chat's stays", async () => {
    const w = world();
    for (const id of ["agent_chat1", "agent_chat2"]) {
      w.host.open({ id, kind: "coding", computer: "Studio", chat: {} }, new FakeSessionDriver());
      mkdirSync(chatFolderOf(w.home, id), { recursive: true });
      writeFileSync(join(chatFolderOf(w.home, id), "plan.md"), "a plan");
    }
    await deleteSession(w.deps, "agent_chat1");
    expect(readdirSync(chatsRootOf(w.home))).toEqual(["agent_chat2"]);
    await w.host.close();
  });

  test("the editors' copies of what wasn't saved in its panels go with it; another session's, and those of files opened outside one, stay", async () => {
    const w = world();
    for (const id of ["c_aaaa11112222", "c_aaaa111122223"]) w.host.open({ id, kind: "coding", computer: "Studio" }, new FakeSessionDriver());
    const copy = (plugin: string, name: string, tab?: string) => {
      const at = join(w.home, "plugin-data", plugin, "kept", name);
      mkdirSync(at, { recursive: true });
      writeFileSync(join(at, "copy-5"), "text");
      writeFileSync(join(at, "meta.json"), JSON.stringify({ app: "wordcraft", name: "Plan.docx", at: 5, size: 4, copy: "copy-5", ...(tab === undefined ? {} : { tab }) }));
    };
    copy("office", "copy-0001", "c_aaaa11112222/office#sheets");
    copy("creative", "copy-0002", "c_aaaa11112222/creative#vector:2");
    copy("office", "copy-0003", "c_aaaa111122223/office#sheets");
    copy("office", "copy-0004");
    await deleteSession(w.deps, "c_aaaa11112222");
    expect([readdirSync(join(w.home, "plugin-data", "office", "kept")).sort(), readdirSync(join(w.home, "plugin-data", "creative", "kept"))]).toEqual([["copy-0003", "copy-0004"], []]);
    await w.host.close();
  });

  test("every file its id names goes, with the sessions it started; the person's files and other sessions stay", async () => {
    const w = world();
    w.host.open({ id: "c_aaaa11112222", kind: "coding", computer: "Studio" }, new FakeSessionDriver());
    w.host.open({ id: "a_child1111222", kind: "agent", parent: "c_aaaa11112222", computer: "Studio" }, new FakeSessionDriver());
    w.host.open({ id: "c_other1112222", kind: "coding", computer: "Studio" }, new FakeSessionDriver());
    await w.host.sendUser("c_aaaa11112222", { text: "SENTINEL message", device: "studio000000000000", sentAt: w.clock.now(), clientMessageId: "m1" });
    writeSideFiles(w.home, "c_aaaa11112222", w.outside);
    writeSideFiles(w.home, "a_child1111222", w.outside);

    const gone = await deleteSession(w.deps, "c_aaaa11112222");
    expect(gone.sort()).toEqual(["a_child1111222", "c_aaaa11112222"]);
    for (const id of gone) {
      expect(named(w.home, id)).toEqual([]);
      expect(existsSync(join(receivedRootOf(w.home), id))).toBe(false);
      expect(named(w.tmp, id)).toEqual([]);
      expect(w.host.get(id)).toBeUndefined();
    }
    expect(w.removed.sort()).toEqual(gone.sort());
    expect(w.deletedRuntime).toHaveLength(2);
    // The link was removed as a link: what it pointed to is untouched.
    expect(readFileSync(join(w.outside, "keep.txt"), "utf8")).toBe("the person's file");
    // Another session stays.
    expect(w.host.get("c_other1112222")).toBeDefined();
    expect(named(w.home, "c_other1112222").length).toBeGreaterThan(0);
    // No journal left behind.
    expect(existsSync(join(w.home, "transcripts", "deleting.json"))).toBe(false);
    // Nor a file whose contents still name it, but the tombstone that keeps sync from bringing it back (ids only).
    await w.host.close();
    for (const id of gone) expect([id, contentsNaming(w.home, id)]).toEqual([id, ["deleted.json"]]);
    for (const id of gone) expect(isDeletedSession(w.home, id)).toBe(true);
    expect(isDeletedSession(w.home, "c_other1112222")).toBe(false);
  });

  test("a session the host refuses to delete stays off the journal: a start never removes its files", async () => {
    const w = world();
    const failing = { ...w.deps, host: { get: () => ({ id: "c_gggg11112222", kind: "coding" }) as never, goesWith: () => [{ id: "c_gggg11112222", kind: "coding" }] as never, remove: async () => { throw new Error("busy"); } } };
    await expect(deleteSession(failing, "c_gggg11112222")).rejects.toThrow("busy");
    expect(existsSync(join(w.home, "transcripts", "deleting.json"))).toBe(false);
  });

    test("a restart doesn't bring it back", async () => {
    const w = world();
    w.host.open({ id: "c_bbbb11112222", kind: "coding", computer: "Studio" }, new FakeSessionDriver());
    await w.host.sendUser("c_bbbb11112222", { text: "hello", device: "studio000000000000", sentAt: w.clock.now(), clientMessageId: "m1" });
    await deleteSession(w.deps, "c_bbbb11112222");
    await w.host.close();
    const again = new DurableSessionHost({ home: w.home, clock: w.clock, approvals: new FakeApprovalBroker({ clock: w.clock }), warn: () => {} });
    expect(again.get("c_bbbb11112222")).toBeUndefined();
    await again.close();
  });

  test("a journal entry not shaped as the engine writes it is dropped at replay, never turned into a path", async () => {
    const w = world();
    mkdirSync(join(w.home, "transcripts"), { recursive: true });
    writeFileSync(join(w.home, "transcripts", "deleting.json"), JSON.stringify([{ id: "../../outside", kind: "coding" }, { id: "c_x", bot: "../evil", kind: "bot" }, { id: 5 }]));
    expect(await finishSessionDeletions({ home: w.home })).toBe(0);
    expect(readFileSync(join(w.outside, "keep.txt"), "utf8")).toBe("the person's file");
  });

  test("half done: what the journal names is finished at the next start", async () => {
    const w = world();
    writeSideFiles(w.home, "c_cccc11112222", w.outside);
    journalSessionDeletion(w.home, [{ id: "c_cccc11112222", kind: "coding" }]);
    expect(await finishSessionDeletions({ home: w.home })).toBe(1);
    expect(named(w.home, "c_cccc11112222")).toEqual([]);
    expect(named(w.tmp, "c_cccc11112222")).toEqual([]);
    expect(existsSync(join(w.home, "transcripts", "deleting.json"))).toBe(false);
  });
});

describe("confirmed deletion on a paired phone", () => {
  const id = "c_phone11112222", other = "c_other11112222", child = "a_child1111222";
  const device = "aaaa111122223333";
  const phone = (client: "ios" | "android" | "web"): MethodContext => ({ caller: { kind: "user", client, device } });
  const phoneMay = (d: string) => d === device;

  for (const client of ["ios", "android"] as const) test(client + " confirms one session, stops it and removes just what it started", async () => {
    const w = world({ computer: "Studio" }), driver = new FakeSessionDriver();
    w.host.open({ id, kind: "coding", computer: "Studio" }, driver);
    w.host.open({ id: child, kind: "agent", parent: id, computer: "Studio" }, new FakeSessionDriver());
    w.host.open({ id: other, kind: "coding", computer: "Studio" }, new FakeSessionDriver());
    await w.host.sendUser(id, { device, text: "Continue the task", sentAt: 1, clientMessageId: "m-active" });
    expect(driver.turns).toHaveLength(1);
    expect(driver.stopped).toBe(false);
    const gone: string[] = [];
    const remove = sessionDeletionMethods({ ...w.deps, phoneMay, phoneDeleted: (ids) => gone.push(...ids) })["session.delete"]!;
    await expect(remove({ id }, phone(client))).rejects.toThrow("Confirm deletion");
    await expect(remove({ id: child, confirm: true }, phone(client))).rejects.toThrow("Only a coding session");
    await expect(remove({ id, confirm: true }, phone("web"))).rejects.toThrow("only the person");
    const revoked = sessionDeletionMethods({ ...w.deps, phoneMay: () => false })["session.delete"]!;
    await expect(revoked({ id, confirm: true }, phone(client))).rejects.toThrow("only the person");
    expect(w.host.get(id)).toBeDefined();
    expect(driver.stopped).toBe(false);
    expect(w.removed).toEqual([]);
    expect(await remove({ id, confirm: true }, phone(client))).toEqual({ applied: true });
    expect(driver.stopped).toBe(true);
    expect(w.removed).toEqual([child, id]);
    expect(gone).toEqual([child, id]);
    expect(w.host.get(other)).toBeDefined();
    expect(isDeletedSession(w.home, id)).toBe(true);
    expect(isDeletedSession(w.home, other)).toBe(false);
  });

  test("a bot, an unlisted child and a private chat are not offered as deletable coding sessions", async () => {
    const w = world({ computer: "Studio" });
    w.host.open({ id, kind: "coding", computer: "Studio" }, new FakeSessionDriver());
    w.host.open({ id: child, kind: "coding", computer: "Studio", parent: id }, new FakeSessionDriver());
    w.host.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, new FakeSessionDriver());
    w.host.open({ id: "c_private11111", kind: "coding", private: true, chat: {}, computer: "Studio" }, new FakeSessionDriver());
    const remove = sessionDeletionMethods({ ...w.deps, phoneMay })["session.delete"]!;
    for (const target of [child, "b_alpha", "c_private11111"]) {
      await expect(remove({ id: target, confirm: true }, phone("ios"))).rejects.toThrow("Only a coding session");
      expect(w.host.get(target)).toBeDefined();
    }
    expect(w.removed).toEqual([]);
  });

  test("a phone deletes a side chat of a listed session after the question, and the session stays", async () => {
    const w = world({ computer: "Studio" });
    w.host.open({ id, kind: "coding", computer: "Studio" }, new FakeSessionDriver());
    w.host.duplicate(id, other, "Beside", { side: true });
    expect(w.host.get(other)?.sideOf).toBe(id);
    const remove = sessionDeletionMethods({ ...w.deps, phoneMay })["session.delete"]!;
    await expect(remove({ id: other }, phone("ios"))).rejects.toThrow("Confirm deletion");
    expect(await remove({ id: other, confirm: true }, phone("ios"))).toEqual({ applied: true });
    expect(w.host.get(other)).toBeUndefined();
    expect(w.host.get(id)).toBeDefined();
  });

  test("a phone keeps the copy while the keeper is off, and only the keeper can withdraw its other copies", async () => {
    const a = world({ computer: "Studio" }), b = world({ computer: "Laptop" }), c = world({ computer: "Desk" });
    b.host.open({ id, kind: "coding", computer: "Laptop" }, new FakeSessionDriver());
    const entry = b.host.toList(id);
    for (const w of [a, c]) w.host.listAs(entry.view, entry.meta, "Laptop");
    c.host.hasWhole(id);
    c.host.open({ id: other, kind: "coding", computer: "Desk" }, new FakeSessionDriver());
    const desk = new SessionLists({ host: c.host, up: () => [], offer: async () => ({}), removed: c.deps.bots.sessionRemoved });
    const laptop = new SessionLists({ host: b.host, up: () => ["Desk"], offer: async (_, p) => desk.hear("Laptop", p) });
    try {
      desk.hear("Studio", { sessions: [], removed: [id, other] });
      expect(c.host.get(id)).toBeDefined();
      const keeper = sessionDeletionMethods({ ...b.deps, phoneMay, phoneDeleted: (ids) => laptop.withdraw(ids) })["session.delete"]!;
      let online = false;
      const remove = sessionDeletionMethods({
        ...a.deps, phoneMay, computer: () => "Studio",
        there: { up: () => online, delete: async () => { throw new Error("desktop deletion"); } },
        phoneDeleteThere: async (computer, target, by) => {
          expect([computer, target, by]).toEqual(["Laptop", id, { device, client: "ios" }]);
          await keeper({ id: target, confirm: true }, { ...phone("ios"), from: { device: "studio1111222233" } });
        },
      })["session.delete"]!;
      await expect(remove({ id, confirm: true }, phone("ios"))).rejects.toThrow("Laptop is offline");
      expect(a.host.get(id)).toBeDefined();
      expect(isDeletedSession(a.home, id)).toBe(false);
      online = true;
      expect(await remove({ id, confirm: true }, phone("ios"))).toEqual({ applied: true });
      for (const w of [a, b, c]) { expect(w.host.get(id)).toBeUndefined(); expect(w.removed).toEqual([id]); }
      expect(c.host.get(other)).toBeDefined();
      const reconnect = world({ computer: "Desk" });
      reconnect.host.listAs(entry.view, entry.meta, "Laptop");
      reconnect.host.hasWhole(id);
      const late = new SessionLists({ host: reconnect.host, up: () => [], offer: async () => ({}), removed: reconnect.deps.bots.sessionRemoved });
      try {
        late.hear("Laptop", { sessions: [], all: [] });
        expect(reconnect.host.get(id)).toBeDefined();
        late.hear("Laptop", { sessions: [], removed: [id] });
        expect(reconnect.host.get(id)).toBeUndefined();
        expect(reconnect.removed).toEqual([id]);
      } finally { late.close(); }
    } finally { desk.close(); laptop.close(); }
  });
});

describe("session.delete: who may ask", () => {
  const callers: [string, unknown][] = [
    ["a bot's or an agent's session", { kind: "session", sessionId: "b_alpha" }],
    ["a plugin", { kind: "plugin", pluginId: "acme/thing" }],
    ["a peer environment", { kind: "peer", device: "x" }],
    ["a phone without a current pairing", { kind: "user", client: "ios", device: "x" }],
    ["the web page", { kind: "user", client: "web" }],
  ];
  for (const [who, caller] of callers) {
    test(`${who} is refused, and nothing is deleted`, async () => {
      const w = world();
      w.host.open({ id: "c_dddd11112222", kind: "coding", computer: "Studio" }, new FakeSessionDriver());
      const m = sessionDeletionMethods(w.deps);
      const err = await m["session.delete"]!({ id: "c_dddd11112222", confirm: true }, { caller } as MethodContext).catch((e: unknown) => e);
      expect((err as { code?: number }).code).toBe(MOSS_ERR.NOT_THE_USER);
      expect(w.host.get("c_dddd11112222")).toBeDefined();
    });
  }

  test("a session another environment runs is deleted there, not here", async () => {
    const w = world();
    w.host.open({ id: "c_hhhh11112222", kind: "coding", computer: "Laptop" }, new FakeSessionDriver());
    const m = sessionDeletionMethods({ ...w.deps, computer: () => "Studio" });
    await expect(m["session.delete"]!({ id: "c_hhhh11112222", confirm: true }, { caller: { kind: "user", client: "cli" } } as MethodContext)).rejects.toThrow("delete it there");
    expect(w.host.get("c_hhhh11112222")).toBeDefined();
    expect(isDeletedSession(w.home, "c_hhhh11112222")).toBe(false);
  });

  test("the person's terminal needs its own confirmation", async () => {
    const w = world();
    w.host.open({ id: "c_eeee11112222", kind: "coding", computer: "Studio" }, new FakeSessionDriver());
    const m = sessionDeletionMethods(w.deps);
    const ctx = { caller: { kind: "user", client: "cli" } } as MethodContext;
    await expect(m["session.delete"]!({ id: "c_eeee11112222" }, ctx)).rejects.toBeDefined();
    expect(w.host.get("c_eeee11112222")).toBeDefined();
    expect(await m["session.delete"]!({ id: "c_eeee11112222", confirm: true }, ctx)).toEqual({ applied: true });
    expect(w.host.get("c_eeee11112222")).toBeUndefined();
  });

  test("an app gets the engine's card; a no deletes nothing", async () => {
    const w = world({ computer: "Studio" });
    w.host.open({ id: "c_ffff11112222", kind: "coding", computer: "Studio", title: "Plans" }, new FakeSessionDriver());
    let asked: { change?: string; fields?: { detail?: { rows: { value: string }[] } } } | undefined;
    const openCard: CardOpener = async (req) => {
      asked = req as typeof asked;
      return { card: "card_abc123", allowed: Promise.resolve(false) };
    };
    const m = sessionDeletionMethods({ ...w.deps, openCard });
    const res = await m["session.delete"]!({ id: "c_ffff11112222", confirm: true }, { caller: { kind: "user", client: "app" } } as MethodContext);
    expect(res).toEqual({ applied: false, card: "card_abc123" });
    expect(asked?.change).toBe("session-delete");
    expect(asked?.fields?.detail?.rows[0]?.value).toBe("Plans");
    // The id beside the title (a title is anyone's to write), and what the other computers keep.
    expect(asked?.fields?.detail?.rows[1]?.value).toBe("c_ffff11112222");
    expect(asked?.fields?.detail?.rows.some((r) => r.value.includes("other environments keep their copies"))).toBe(true);
    expect(asked?.fields?.detail?.rows.some((r) => r.value.includes("Which wood"))).toBe(false);
    await Bun.sleep(10);
    expect(w.host.get("c_ffff11112222")).toBeDefined();
    // The side chats beside it go with it: the card names them.
    w.host.duplicate("c_ffff11112222", "c_side11112222", "Which wood", { side: true });
    w.host.duplicate("c_ffff11112222", "c_side22221111", undefined, { side: true });
    await m["session.delete"]!({ id: "c_ffff11112222", confirm: true }, { caller: { kind: "user", client: "app" } } as MethodContext);
    expect(asked?.fields?.detail?.rows).toContainEqual({ label: "Its 2 side chats", value: "Which wood, Side chat" } as never);
  });
});
