// The engine's notices through the real MOSS server's door (`createMossServer`, `handle`, `dispatch`, `coreEvent`), not the handlers alone:
// the person's window and a paired phone (role `remote`, through the link door) are served; the host, the web companion and another
// computer are refused; a revoked phone is refused; and `notice_changed` goes to the window and the phone, to no one else.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MOSS_ERR, MOSS_PROTOCOL_VERSION } from "@waifucave/moss-protocol";
import { SessionProcesses } from "../../src/auth/moss-caller";
import { MossTokens } from "../../src/auth/moss-tokens";
import { noticeAudience, noticeMethods } from "../../src/engine-notices/rpc";
import { EngineNoticeStore } from "../../src/engine-notices/store";
import { MossApprovalBroker } from "../../src/approvals/broker";
import { computerMethods } from "../../src/computers/rpc";
import { CoreComputerRegistry } from "../../src/computers/registry";
import { FakeClock } from "../../src/contracts/fakes/clock";
import { PeerRoots } from "../../src/fence/peer-roots-windows";
import { createMossServer, laneMethodHandlers, type MossConn } from "../../src/ipc/moss";
import { linkClientServer, mountMossRemoteClients } from "../../src/ipc/link-clients";
import type { PeerFacts } from "../../src/platform/caller-probe";

const APP_TOKEN = "a".repeat(43);
const PHONE = "p".repeat(32), WEB = "w".repeat(32), GONE = "g".repeat(32), COMPUTER = "e".repeat(32);
const outside: PeerFacts = { pid: 4242, ancestors: [1], probe: { sandboxedMac: false, inHostNamespacesLinux: true, tokenRestrictedWin: false, appContainerWin: false }, floor: "outside-floor" };
const WHERE = { computer: "Studio", folder: "/Users/a/Docs", file: "/Users/a/Docs/plan.txt" };

const cleanup: (() => void)[] = [];
afterEach(() => { for (const c of cleanup.splice(0).reverse()) c(); });

function boot() {
  const home = mkdtempSync(join(tmpdir(), "moss-notices-door-"));
  cleanup.push(() => rmSync(home, { recursive: true, force: true }));
  const store = new EngineNoticeStore({ home });
  store.add({ kind: "two-relays", text: "Two relays are on." });
  store.add({ kind: "peer-folder-unchecked", text: "A folder of another environment was not checked.", where: WHERE });
  const tokens = new MossTokens({ appToken: APP_TOKEN, verifyCli: async () => false });
  const clock = new FakeClock();
  const approvals = new MossApprovalBroker({ clock, localComputer: "Studio", levels: () => "automatic" });
  const registry = new CoreComputerRegistry({ clock, self: { name: "Studio", device: "studio00000000000000" } });
  mkdirSync(join(home, "run"));
  const peerFolders = new PeerRoots({ mossHome: home, launcher: "", exec: async () => { throw new Error("no command needed"); } });
  const computers = computerMethods({ registry, peerFolders, review: { approvals, notices: store } });
  const server = createMossServer({
    tokens, processes: new SessionProcesses(), serverVersion: "test", deviceId: "d".repeat(32), appToken: APP_TOKEN, appPeer: "none", probe: () => outside,
    handlers: laneMethodHandlers({ ...noticeMethods({ store }), ...computers }),
  });
  cleanup.push(() => server.dispose());
  const devices = new Map<string, { kind: string; revokedAt?: number }>([[PHONE, { kind: "phone" }], [WEB, { kind: "browser" }], [GONE, { kind: "phone", revokedAt: 1 }]]);
  const door = linkClientServer(server, { get: (id) => devices.get(id) as never });
  let connId = 100;
  const sent = new Map<number, string[]>();
  const writer = (id: number) => (bytes: Uint8Array) => { const l = sent.get(id) ?? []; l.push(new TextDecoder().decode(bytes)); sent.set(id, l); };
  const hello = (role: string, device?: string) => ({ protocolVersion: MOSS_PROTOCOL_VERSION, role, clientName: `test-${role}`, ...(device === undefined ? {} : { device, token: tokens.mint({ role: role as "remote", device }) }) });
  /** A paired phone's connection on the link door. */
  const link = async (role: "remote" | "web", device: string) => { const id = ++connId; const r = await door.hello({ device, link: true }, id, hello(role, device), writer(id)); return { id, conn: r.conn as MossConn }; };
  const phone = (device = PHONE) => link("remote", device);
  const web = () => link("web", WEB);
  /** The person's window or the host: an app connection with the app token (`surface` names the program). */
  const app = async (surface: "moss" | "host") => { const id = ++connId; return { id, ...(await server.hello({}, id, { ...hello("app"), token: APP_TOKEN, surface }, writer(id))) }; };
  return { store, server, tokens, devices, door, phone, web, app, sent, hello, writer, approvals, peerFolders, next: () => ++connId };
}

const refusedWith = async (p: Promise<unknown>, code: number) => { await expect(p).rejects.toMatchObject({ code }); };

describe("the notices through the real door", () => {
  test("one Windows folder is cleared only on its own window's card, even at automatic", async () => {
    const b = boot(), win = await b.app("moss"), phone = await b.phone(), host = await b.app("host");
    const path = "C:\\work\\" + "a".repeat(180) + "\\" + "b".repeat(150);
    b.peerFolders.markUnchecked(path, "not checked");
    b.peerFolders.markUnchecked("C:\\other", "not checked");
    const { id } = b.store.add({ kind: "peer-folder-unchecked", text: "Check this folder.", where: { folder: path } })!;
    const method = "computer.peerFolders.review";
    await refusedWith(b.server.handle(phone.conn, method, { id }), MOSS_ERR.ROLE_REFUSED);
    await refusedWith(b.server.handle(host.conn, method, { id }), MOSS_ERR.NOT_THE_USER);
    await expect(b.server.handle(win.conn, method, { id, path })).rejects.toThrow();
    await expect(b.server.handle(win.conn, method, { id: "absent" })).rejects.toThrow();
    expect(b.approvals.cards()).toEqual([]);
    for (const optionId of ["deny", "approve"]) {
      const cardReady = new Promise<string>((resolve) => {
        const off = b.approvals.watch((e) => { if (e.type === "requested") { off(); resolve(e.card.id); } });
      });
      const result = b.server.handle(win.conn, method, { id });
      const cardId = await cardReady;
      const card = b.approvals.cards()[0]!;
      expect(card.fields.paths).toEqual({ type: "code", code: path });
      expect(card.options.map((o) => o.label)).toEqual(["Allow changes", "Not now"]);
      expect(b.approvals.answerableBy(cardId, PHONE)).toBe(false);
      expect(b.approvals.answerableBy(cardId, COMPUTER)).toBe(false);
      expect(b.peerFolders.unchecked()).toHaveLength(2);
      await b.approvals.answer(cardId, { optionId, hash: card.hash, proof: { via: "sealed-frame", frame: b.approvals.frameChannel(cardId)!, input: "click", at: 1 } }, { role: "app" });
      expect(await result).toEqual({ cleared: optionId === "approve" });
      expect(b.store.list().notices.some((n) => n.id === id)).toBe(optionId === "deny");
    }
    expect(b.peerFolders.unchecked()?.map((u) => u.path)).toEqual(["C:\\other"]);
  });

  test("a paired phone lists, marks seen and dismisses, as the window does", async () => {
    const b = boot();
    const win = await b.app("moss");
    expect(win.conn.program).toBe("moss");
    const ph = await b.phone();
    expect(ph.conn.role).toBe("remote");
    const forWindow = await b.server.handle(win.conn, "notices.list", {}) as { notices: { where?: unknown }[]; unseen: number };
    const forPhone = await b.server.handle(ph.conn, "notices.list", {});
    expect(forPhone).toEqual(forWindow);
    expect(forWindow.notices.map((n) => n.where)).toContainEqual(WHERE);
    const [one] = forWindow.notices as unknown as { id: string }[];
    expect(await b.server.handle(ph.conn, "notices.seen", { id: one!.id })).toEqual({ changed: 1 });
    expect(await b.server.handle(ph.conn, "notices.seen", {})).toEqual({ changed: 1 });
    expect(b.store.list().unseen).toBe(0);
    expect(await b.server.handle(ph.conn, "notices.dismiss", { id: one!.id })).toEqual({ changed: 1 });
    expect(await b.server.handle(ph.conn, "notices.dismiss", {})).toEqual({ changed: 1 });
    expect(b.store.list().notices).toHaveLength(0);
  });

  test("the host, the web companion and another environment are refused, and nothing changes", async () => {
    const b = boot();
    const host = await b.app("host");
    expect([host.conn.role, host.conn.program]).toEqual(["app", "host"]);
    const web = await b.web();
    expect(web.conn.role).toBe("web");
    for (const m of ["notices.list", "notices.seen", "notices.dismiss"]) {
      await refusedWith(b.server.handle(host.conn, m, {}), MOSS_ERR.NOT_THE_USER);
      await refusedWith(b.server.handle(web.conn, m, {}), MOSS_ERR.ROLE_REFUSED);
      await refusedWith(b.server.dispatch(m, {}, { caller: { kind: "peer", device: COMPUTER }, role: "peer" }), MOSS_ERR.ROLE_REFUSED);
      await refusedWith(b.server.dispatch(m, {}, { caller: { kind: "user", client: "web", device: WEB }, role: "web" }), MOSS_ERR.ROLE_REFUSED);
    }
    expect(b.store.list()).toMatchObject({ unseen: 2 });
  });

  test("a revoked phone is refused: no hello, its token spent and its link ended", async () => {
    const b = boot();
    const id = b.next();
    await refusedWith(b.door.hello({ device: GONE, link: true }, id, b.hello("remote", GONE), b.writer(id)), MOSS_ERR.ROLE_REFUSED);
    // A phone that was in, then revoked: the revoke spends its tokens and ends its link; a new hello is refused.
    let fire!: (c: { type: "revoked"; id: string }) => void;
    cleanup.push(mountMossRemoteClients({ transport: { onStream: () => () => {} }, server: b.server, tokens: b.tokens, registry: { get: (d) => b.devices.get(d) as never, watch: (fn) => { fire = fn as never; return () => {}; } } }));
    let ended = false;
    const live = b.next();
    const ph = await b.server.linkHello(live, b.hello("remote", PHONE), { device: PHONE, role: "remote" }, b.writer(live), () => { ended = true; });
    expect(await b.server.handle(ph.conn, "notices.list", {})).toMatchObject({ unseen: 2 });
    b.devices.set(PHONE, { kind: "phone", revokedAt: 2 });
    fire({ type: "revoked", id: PHONE });
    expect(ended).toBe(true);
    const again = b.next();
    await refusedWith(b.door.hello({ device: PHONE, link: true }, again, b.hello("remote", PHONE), b.writer(again)), MOSS_ERR.ROLE_REFUSED);
  });

  test("notice_changed reaches the window and the paired phone that follows the app area, and not the host, the web companion or a phone that does not follow", async () => {
    const b = boot();
    const win = await b.app("moss");
    const host = await b.app("host");
    const ph = await b.phone();
    const quiet = await b.phone();
    const web = await b.web();
    for (const c of [win, host, ph, web]) await b.server.handle(c.conn, "events.subscribe", { areas: ["app"] });
    const before = new Map([...b.sent].map(([k, v]) => [k, v.length]));
    const got = (c: { id: number }) => (b.sent.get(c.id) ?? []).slice(before.get(c.id) ?? 0).filter((l) => l.includes("notice_changed"));
    const n = b.server.coreEvent({ type: "notice_changed", ts: 5, gone: false, notices: [{ id: "n-1", kind: "peer-folder-unchecked", text: "x", where: WHERE, first: 1, at: 1, count: 1, seen: false }] }, { to: noticeAudience });
    expect(n).toBe(2);
    expect([got(win).length, got(host).length, got(ph).length, got(quiet).length, got(web).length]).toEqual([1, 0, 1, 0, 0]);
    // The phone's line carries the where names as the window's does.
    expect(got(ph)[0]).toBe(got(win)[0]!);
    expect(got(ph)[0]).toContain("/Users/a/Docs/plan.txt");
    expect((b.server.connections() as readonly MossConn[]).some((c) => c.role === "peer")).toBe(false);
  });
});
