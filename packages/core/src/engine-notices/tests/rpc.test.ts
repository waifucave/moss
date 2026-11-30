import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { allowedEvents, allowedMethods, MOSS_ROLES, peerCallVerdict, type Caller } from "@waifucave/moss-protocol";
import { OWNER_SCOPED_EVENTS, sendCoreEvent } from "../../ipc/core-events";
import { isWindowConn, type MossConn } from "../../ipc/moss";
import { noticeMethods } from "../rpc";
import { EngineNoticeStore } from "../store";

const NOTICE_METHODS = ["notices.list", "notices.seen", "notices.dismiss"];
const homes: string[] = [];
afterEach(() => { for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true }); });

function setup() {
  const h = mkdtempSync(join(tmpdir(), "moss-notices-rpc-"));
  homes.push(h);
  const store = new EngineNoticeStore({ home: h });
  store.add({ kind: "two-relays", text: "Two relays are on." });
  return { store, methods: noticeMethods({ store }) };
}
const call = (m: ReturnType<typeof setup>["methods"], name: string, caller: Caller, params: unknown = {}) => Promise.resolve(m[name]!(params, { caller }));

describe("who may call the notices", () => {
  test("only the app role has the methods and the event: every other role's list refuses them", () => {
    for (const role of MOSS_ROLES) {
      const has = NOTICE_METHODS.every((m) => allowedMethods(role).has(m));
      expect(has).toBe(role === "app");
      expect(allowedEvents(role).has("notice_changed")).toBe(role === "app");
    }
  });

  test("a paired computer's call can't reach them either (peer.call)", () => {
    for (const role of ["remote", "web", "peer"]) for (const m of NOTICE_METHODS) expect(peerCallVerdict(m, role, { kind: "user" })).toBe("refused");
  });

  test("the handlers answer the person's own window and refuse every other caller", async () => {
    const { methods } = setup();
    const list = await call(methods, "notices.list", { kind: "user", client: "app" }) as { notices: { id: string }[]; unseen: number };
    expect(list.unseen).toBe(1);
    expect(await call(methods, "notices.seen", { kind: "user", client: "app" }, { id: list.notices[0]!.id })).toEqual({ changed: 1 });
    expect(await call(methods, "notices.dismiss", { kind: "user", client: "app" })).toEqual({ changed: 1 });
    const others: Caller[] = [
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
    // Nothing changed by the refused calls.
    expect(fresh.store.list()).toMatchObject({ unseen: 1 });
  });

  test("the event reaches an app that subscribed and no layer, plugin host, remote, web, peer, cli or bridge, whatever they subscribed to", () => {
    const got = new Map<string, number>();
    const mk = (role: string, caller: Caller, program?: string): MossConn => ({
      connId: got.size + 1, role, caller, ...(program === undefined ? {} : { program }), features: [], clientName: role, areas: new Set(["app", "plugins", "approvals", "devices", "sessions", "computers"]), follows: new Map(), send: () => "x",
      notify: () => { got.set(role, (got.get(role) ?? 0) + 1); },
    }) as unknown as MossConn;
    const conns = [
      mk("app", { kind: "user", client: "app" }, "moss"), mk("app", { kind: "user", client: "app" }, "host"), mk("app", { kind: "user", client: "app" }), mk("layer", { kind: "plugin", pluginId: "luna" }), mk("plugin-host", { kind: "plugin", pluginId: "luna" }),
      mk("cli", { kind: "user", client: "cli" }), mk("bridge", { kind: "core" }), mk("remote", { kind: "user", client: "ios" }),
      mk("web", { kind: "user", client: "web" }), mk("peer", { kind: "peer", device: "dev_abcdef12" }),
    ];
    const n = sendCoreEvent({ connections: () => conns, pluginCapabilities: () => ["approvals", "plugins.read", "devices.manage"] }, {
      type: "notice_changed", ts: 5, gone: false, notices: [{ id: "n-1", kind: "two-relays", text: "x", first: 1, at: 1, count: 1, seen: false }],
    }, { to: isWindowConn });
    expect(n).toBe(1);
    expect([...got.keys()]).toEqual(["app"]);
    expect(got.get("app")).toBe(1); // the window alone: not the host, not an app that says no program
    expect(OWNER_SCOPED_EVENTS.has("notice_changed")).toBe(false);
  });
});
