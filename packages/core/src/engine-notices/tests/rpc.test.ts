import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { allowedEvents, allowedMethods, MOSS_ROLES, peerCallVerdict, type Caller } from "@waifucave/moss-protocol";
import { OWNER_SCOPED_EVENTS, sendCoreEvent } from "../../ipc/core-events";
import type { MossConn } from "../../ipc/moss";
import { noticeAudience, noticeMethods } from "../rpc";
import { EngineNoticeStore } from "../store";

const NOTICE_METHODS = ["notices.list", "notices.seen", "notices.dismiss"];
const homes: string[] = [];
afterEach(() => { for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true }); });

function setup() {
  const h = mkdtempSync(join(tmpdir(), "moss-notices-rpc-"));
  homes.push(h);
  const store = new EngineNoticeStore({ home: h });
  store.add({ kind: "two-relays", text: "Two relays are on." });
  store.add({ kind: "peer-folder-unchecked", text: "A folder of another environment was not checked.", where: { computer: "Studio", folder: "/Users/a/Docs", file: "/Users/a/Docs/plan.txt" } });
  return { store, methods: noticeMethods({ store }) };
}
const call = (m: ReturnType<typeof setup>["methods"], name: string, caller: Caller, params: unknown = {}) => Promise.resolve(m[name]!(params, { caller }));

const WINDOW: Caller = { kind: "user", client: "app" };
const PHONES: Caller[] = [{ kind: "user", client: "ios", device: "dev_abcdef12" }, { kind: "user", client: "android", device: "dev_abcdef34" }];

describe("who may call the notices", () => {
  test("the app and the paired phone (remote) have the methods and the event; web, peer and every other role do not", () => {
    for (const role of MOSS_ROLES) {
      const has = NOTICE_METHODS.every((m) => allowedMethods(role).has(m));
      expect(has).toBe(role === "app" || role === "remote");
      expect(allowedEvents(role).has("notice_changed")).toBe(role === "app" || role === "remote");
    }
  });

  test("a paired environment's call (peer.call): web and peer are refused; a phone's own role is judged as every phone door is (the person's signed answer)", () => {
    for (const role of ["web", "peer"]) for (const m of NOTICE_METHODS) expect(peerCallVerdict(m, role, { kind: "user" })).toBe("refused");
    for (const m of NOTICE_METHODS) expect(peerCallVerdict(m, "remote", { kind: "user" })).toBe("needs-answer");
  });

  test("the handlers answer the person's own window", async () => {
    const { methods } = setup();
    const list = await call(methods, "notices.list", WINDOW) as { notices: { id: string }[]; unseen: number };
    expect(list.unseen).toBe(2);
    expect(await call(methods, "notices.seen", WINDOW, { id: list.notices[0]!.id })).toEqual({ changed: 1 });
    expect(await call(methods, "notices.dismiss", WINDOW)).toEqual({ changed: 2 });
  });

  test("a phone may list the notices: the same ones as the window, where names included", async () => {
    const { methods } = setup();
    const win = await call(methods, "notices.list", WINDOW);
    for (const phone of PHONES) {
      const got = await call(methods, "notices.list", phone) as { notices: { where?: unknown }[]; unseen: number };
      expect(got).toEqual(win as typeof got);
      expect(got.notices.map((n) => n.where)).toContainEqual({ computer: "Studio", folder: "/Users/a/Docs", file: "/Users/a/Docs/plan.txt" });
    }
  });

  test("a phone may mark seen, one and all", async () => {
    const { methods, store } = setup();
    const [first] = store.list().notices;
    expect(await call(methods, "notices.seen", PHONES[0]!, { id: first!.id })).toEqual({ changed: 1 });
    expect(store.list().unseen).toBe(1);
    expect(await call(methods, "notices.seen", PHONES[1]!)).toEqual({ changed: 1 });
    expect(store.list().unseen).toBe(0);
  });

  test("a phone may dismiss, one and all", async () => {
    const { methods, store } = setup();
    const [first] = store.list().notices;
    expect(await call(methods, "notices.dismiss", PHONES[0]!, { id: first!.id })).toEqual({ changed: 1 });
    expect(store.list().notices).toHaveLength(1);
    expect(await call(methods, "notices.dismiss", PHONES[1]!)).toEqual({ changed: 1 });
    expect(store.list().notices).toHaveLength(0);
  });

  test("web, a peer, the terminal, a plugin, a bot, an agent and the core are refused; nothing changes", async () => {
    const others: Caller[] = [
      { kind: "user", client: "web", device: "dev_abcdef56" },
      { kind: "user", client: "cli" },
      { kind: "plugin", pluginId: "luna" },
      { kind: "session", sessionId: "ses_abcdef12", sessionKind: "bot" },
      { kind: "session", sessionId: "ses_abcdef34", sessionKind: "coding" },
      { kind: "core" },
      { kind: "peer", device: "dev_abcdef12" } as Caller,
    ];
    const fresh = setup();
    for (const caller of others) for (const name of NOTICE_METHODS) {
      await expect(call(fresh.methods, name, caller)).rejects.toThrow();
    }
    expect(fresh.store.list()).toMatchObject({ unseen: 2 });
  });

  test("a phone hears notice_changed; the window too; the host, web, a peer, cli, plugins and the bridge do not", () => {
    const got = new Map<string, number>();
    const sent = new Map<string, unknown>();
    const mk = (key: string, role: string, caller: Caller, program?: string): MossConn => ({
      connId: got.size + 1, role, caller, ...(program === undefined ? {} : { program }), features: [], clientName: key, areas: new Set(["app", "plugins", "approvals", "devices", "sessions", "computers"]), follows: new Map(), send: () => "x",
      notify: (_m: string, payload: unknown) => { got.set(key, (got.get(key) ?? 0) + 1); sent.set(key, payload); },
    }) as unknown as MossConn;
    const conns = [
      mk("window", "app", WINDOW, "moss"), mk("host", "app", WINDOW, "host"), mk("noprogram", "app", WINDOW), mk("layer", "layer", { kind: "plugin", pluginId: "luna" }), mk("plugin-host", "plugin-host", { kind: "plugin", pluginId: "luna" }),
      mk("cli", "cli", { kind: "user", client: "cli" }), mk("bridge", "bridge", { kind: "core" }), mk("phone", "remote", PHONES[0]!),
      mk("web", "web", { kind: "user", client: "web", device: "dev_abcdef56" }), mk("peer", "peer", { kind: "peer", device: "dev_abcdef12" }),
    ];
    const n = sendCoreEvent({ connections: () => conns, pluginCapabilities: () => ["approvals", "plugins.read", "devices.manage"] }, {
      type: "notice_changed", ts: 5, gone: false, notices: [{ id: "n-1", kind: "two-relays", text: "x", where: { computer: "Studio", folder: "/Users/a/Docs", file: "/Users/a/Docs/plan.txt" }, first: 1, at: 1, count: 1, seen: false }],
    }, { to: noticeAudience });
    expect(n).toBe(2);
    expect([...got.keys()].sort()).toEqual(["phone", "window"]);
    // The phone's copy is the window's: the where names (file and folder too) arrive as they are.
    expect(sent.get("phone")).toEqual(sent.get("window"));
    expect((sent.get("phone") as { notices: { where?: unknown }[] }).notices[0]!.where).toEqual({ computer: "Studio", folder: "/Users/a/Docs", file: "/Users/a/Docs/plan.txt" });
    expect(OWNER_SCOPED_EVENTS.has("notice_changed")).toBe(false);
  });
});
