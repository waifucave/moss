// The engine's end of one mount's link (src/mount/link.ts, lane XC's engine slice 2): hello first, the token
// compared timing-safe and spent at the first hello, requests answered concurrently by id within the deadline (a call
// still running is abandoned: ETIMEDOUT, its late result dropped), errors in the contract's shape, a lost link ends.
import { describe, expect, test } from "bun:test";
import { MOUNT_PROTOCOL } from "@waifucave/moss-protocol";
import { ContractError } from "../../src/contracts/common";
import { MountError, MountLink, tokenMatches, type MountRequests } from "../../src/mount/link";

const TOKEN = "a".repeat(64);
type Msg = { id?: number | string; method?: string; result?: Record<string, unknown>; error?: { data: { errno: string; message: string } }; params?: Record<string, unknown> };

function link(handle: MountRequests = async () => ({ ok: true }), deadlineMs?: number) {
  const out: Msg[] = [];
  let closes = 0;
  const l = new MountLink({
    token: TOKEN, expect: { os: "linux", mechanism: "fuse" },
    facts: () => ({ mountId: "m_abcdefgh12", computer: "Studio", writable: false, watch: "none" }),
    handle, send: (b) => { for (const line of new TextDecoder().decode(b).split("\n")) if (line !== "") out.push(JSON.parse(line)); },
    close: () => { closes++; }, ...(deadlineMs === undefined ? {} : { deadlineMs }),
  });
  const ask = (id: number, method: string, params: unknown) => l.receive(new TextEncoder().encode(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`));
  const hello = (token = TOKEN, id = 0, major: number = MOUNT_PROTOCOL.major) => ask(id, "mount.hello", { protocol: { major, minor: 0 }, token, os: "linux", mechanism: "fuse" });
  return { l, out, ask, hello, closes: () => closes };
}
const tick = () => Bun.sleep(1);

describe("the mount link: who it talks to", () => {
  test("nothing before hello: EACCES, then closed", async () => {
    const t = link();
    t.ask(1, "mount.getattr", { path: "" });
    expect(t.out[0]!.error!.data.errno).toBe("EACCES");
    expect(await t.l.closed).toBe("the helper asked before its hello");
    expect(t.closes()).toBe(1);
  });

  test("a wrong token: EACCES, then closed; never served after", async () => {
    const t = link();
    t.hello("b".repeat(64));
    expect(t.out[0]!.error!.data.errno).toBe("EACCES");
    expect(await t.l.closed).toBe("a hello with a wrong token");
    t.hello();
    expect(t.out.length).toBe(1);
  });

  test("the token is spent at the first hello: a second one on the link is refused and ends it", async () => {
    const t = link();
    t.hello();
    expect(t.out[0]!.result!["mountId"]).toBe("m_abcdefgh12");
    expect(t.out[0]!.result!["writable"]).toBe(false);
    expect(t.l.helloed).toBe(true);
    t.hello(TOKEN, 1);
    expect(t.out[1]!.error!.data.errno).toBe("EACCES");
    expect(await t.l.closed).toBe("a second hello");
  });

  test("another protocol major, or another kind of mount: refused", async () => {
    const a = link();
    a.hello(TOKEN, 0, MOUNT_PROTOCOL.major + 1);
    expect(a.out[0]!.error!.data.errno).toBe("ENOTSUP");
    const b = link();
    b.ask(0, "mount.hello", { protocol: MOUNT_PROTOCOL, token: TOKEN, os: "macos", mechanism: "nfs3" });
    expect(b.out[0]!.error!.data.errno).toBe("EINVAL");
    expect(await b.l.closed).toBe("a hello for another kind of mount");
  });

  test("the compare: equal tokens only, never a token not of the contract's form", () => {
    expect(tokenMatches(TOKEN, TOKEN)).toBe(true);
    expect(tokenMatches("a".repeat(63) + "b", TOKEN)).toBe(false);
    expect(tokenMatches("A".repeat(64), TOKEN)).toBe(false);
    expect(tokenMatches(TOKEN.slice(0, 32), TOKEN.slice(0, 32))).toBe(false);
  });
});

describe("the mount link: answers", () => {
  test("concurrent, matched by id: a slow request never holds a fast one back", async () => {
    const t = link(async (method, p) => { if (p["path"] === "slow") await Bun.sleep(30); return { attr: null, method }; });
    t.hello();
    t.ask(1, "mount.getattr", { path: "slow" });
    t.ask(2, "mount.getattr", { path: "fast" });
    await Bun.sleep(5);
    expect(t.out.map((m) => m.id)).toEqual([0, 2]);
    await Bun.sleep(40);
    expect(t.out.map((m) => m.id)).toEqual([0, 2, 1]);
  });

  test("the deadline: a call still running is abandoned (its signal aborted), answered ETIMEDOUT, its late result dropped", async () => {
    let aborted = false;
    let finish!: () => void;
    const t = link(async (_m, _p, signal) => { signal.addEventListener("abort", () => { aborted = true; }); await new Promise<void>((r) => { finish = r; }); return { ok: true }; }, 20);
    t.hello();
    t.ask(1, "mount.fsync", { path: "a" });
    await Bun.sleep(40);
    expect(t.out[1]!.error!.data.errno).toBe("ETIMEDOUT");
    expect(aborted).toBe(true);
    finish();
    await tick();
    expect(t.out.length).toBe(2);
  });

  test("errors: a MountError's errno, a ContractError by mountErrnoOf, anything else EIO without its text", async () => {
    const t = link(async (method) => {
      if (method === "mount.unlink") throw new MountError("EISDIR", "a folder");
      if (method === "mount.rmdir") throw new ContractError("not_found", "home/Studio/x doesn't exist");
      if (method === "mount.mkdir") throw new ContractError("invalid", "x isn't empty", { errno: "ENOTEMPTY" });
      throw new Error("secret detail /Users/someone/.ssh/id");
    });
    t.hello();
    t.ask(1, "mount.unlink", { path: "a" });
    t.ask(2, "mount.rmdir", { path: "a" });
    t.ask(3, "mount.mkdir", { path: "a" });
    t.ask(4, "mount.fsync", { path: "a" });
    await tick();
    const by = new Map(t.out.slice(1).map((m) => [m.id, m.error!.data]));
    expect(by.get(1)!.errno).toBe("EISDIR");
    expect(by.get(2)!.errno).toBe("ENOENT");
    expect(by.get(3)!.errno).toBe("ENOTEMPTY");
    expect(by.get(4)).toEqual({ errno: "EIO", message: "mount.fsync failed" });
  });

  test("params that don't fit: EINVAL; an unknown request: ENOTSUP; the handler never sees either", async () => {
    const seen: string[] = [];
    const t = link(async (m) => { seen.push(m); return { ok: true }; });
    t.hello();
    t.ask(1, "mount.getattr", { path: "../etc" });
    t.ask(2, "mount.link", { path: "a" });
    t.ask(3, "mount.mounted", { mountPoint: "/s/home/Studio", fstype: "fuse.host-mount", source: "host-mount:m_abcdefgh12" });
    await tick();
    expect(t.out[1]!.error!.data.errno).toBe("EINVAL");
    expect(t.out[2]!.error!.data.errno).toBe("ENOTSUP");
    expect(seen).toEqual(["mount.mounted"]);
  });

  test("notifications only after hello; end says mount.end and closes; a lost link aborts what runs", async () => {
    let aborted = false;
    const t = link(async (_m, _p, signal) => { await new Promise<void>((r) => signal.addEventListener("abort", () => { aborted = true; r(); })); return { ok: true }; });
    t.l.notify("mount.writable", { writable: true });
    expect(t.out).toEqual([]);
    t.hello();
    t.l.notify("mount.invalidate", { paths: ["a"] });
    expect(t.out[1]).toEqual({ jsonrpc: "2.0", method: "mount.invalidate", params: { paths: ["a"] } } as never);
    t.ask(1, "mount.fsync", { path: "a" });
    t.l.end("the session ended");
    expect(t.out[2]).toEqual({ jsonrpc: "2.0", method: "mount.end", params: { reason: "the session ended" } } as never);
    expect(await t.l.closed).toBe("the session ended");
    await tick();
    expect(aborted).toBe(true);
    expect(t.out.length).toBe(3); // nothing answered after the end
  });
});
