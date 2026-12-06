// Form A, the handed-down link (src/mount/form-a.ts, lane XC's engine slice 2), with real descriptors in this process
// (a socketpair and a pipe; no mount, no launcher): this test plays the launcher on the stage's descriptors. The token
// only in the pipe; the stage's argv with the runtime's tokens; live only on `mount.mounted` naming exactly this mount;
// nothing served before it; a link that ends without it is a failure with a plain reason.
import { afterEach, describe, expect, test } from "bun:test";
import { closeSync, readSync } from "node:fs";
import { MOUNT_DEADLINE, MOUNT_PROTOCOL } from "@waifucave/moss-protocol";
import { MountLink } from "../../src/mount/link";
import { formALink, realFdOps, type FormALink, type FormAOptions } from "../../src/mount/form-a";

const POSIX = process.platform !== "win32";
const ends: { end(): void }[] = [];
afterEach(() => { for (const e of ends.splice(0)) e.end(); });

/** The launcher's side: the token from its pipe, then the link on its socketpair end. */
async function launcher(l: FormALink) {
  const [link, tokenFd] = l.stage.fds!;
  const buf = Buffer.alloc(80);
  const n = readSync(tokenFd!, buf, 0, 80, null);
  closeSync(tokenFd!);
  const token = buf.subarray(0, n).toString("utf8");
  const got: { id?: number; result?: Record<string, unknown>; error?: { data: { errno: string } } }[] = [];
  const s = await Bun.connect({ fd: link!, socket: { data(_s: unknown, d: Uint8Array) { for (const line of new TextDecoder().decode(d).split("\n")) if (line !== "") got.push(JSON.parse(line)); } } } as unknown as Parameters<typeof Bun.connect>[0]);
  ends.push(s);
  let id = 0;
  const ask = (method: string, params: unknown) => { const i = id++; s.write(`${JSON.stringify({ jsonrpc: "2.0", id: i, method, params })}\n`); return i; };
  return { token, got, ask, end: () => s.end() };
}
const until = async (f: () => boolean, ms = 2000) => { const t = Date.now(); while (!f()) { if (Date.now() - t > ms) throw new Error("timed out"); await Bun.sleep(5); } };

function make(o: { startMs?: number; requests?: FormAOptions["requests"]; connect?: FormAOptions["connect"] } = {}) {
  return formALink({
    mossMount: "/usr/lib/moss/moss-mount", computer: "Studio", point: "/s/scratch/luna/home/Studio", expect: "16777230:1001,16777230:1002,16777230:1003",
    requests: o.requests ?? (async () => ({ attr: null })), writable: () => false, fds: realFdOps()!, ...(o.startMs === undefined ? {} : { startMs: o.startMs }),
    ...(o.connect === undefined ? {} : { connect: o.connect }),
  });
}

/** A read's answer of `n` bytes, each answer its own byte (the order is seen in the data too). */
const big = (n: number, byte: number) => Buffer.alloc(n, byte).toString("base64");
/** Answers keyed by `offset`: the size of the data, and what it is filled with. */
const bigReads: FormAOptions["requests"] = async (method, p) => {
  if (method !== "mount.read") return { attr: null };
  const at = p["offset"] as number;
  return { data: big(at === 0 ? 3 * 1024 * 1024 : 100, at % 251), eof: false };
};
const tokenOf = (l: FormALink) => {
  const buf = Buffer.alloc(80);
  const n = readSync(l.stage.fds![1]!, buf, 0, 80, null);
  closeSync(l.stage.fds![1]!);
  return buf.subarray(0, n).toString("utf8").trim();
};
/** Whole lines from a stream of chunks. */
function lines(into: { id?: number; result?: Record<string, unknown> }[]) {
  let rest = "";
  return (d: Uint8Array | string) => {
    rest += typeof d === "string" ? d : new TextDecoder().decode(d);
    let i: number;
    while ((i = rest.indexOf("\n")) >= 0) { into.push(JSON.parse(rest.slice(0, i))); rest = rest.slice(i + 1); }
  };
}

describe("form A", () => {
  test("the stage: the runtime's tokens, the mount point; the token only in its pipe", async () => {
    if (!POSIX) return;
    const l = await make();
    expect(l.stage.argv).toEqual(["/usr/lib/moss/moss-mount", "--link-fd", "{fd:0}", "--token-fd", "{fd:1}", "--ready-fd", "{ready}", "--mount", "/s/scratch/luna/home/Studio", "--expect", "16777230:1001,16777230:1002,16777230:1003"]);
    expect(l.stage.ready).toBe(true);
    expect(l.stage.fds!.length).toBe(2);
    const k = await launcher(l);
    expect(k.token).toMatch(/^[0-9a-f]{64}\n$/);
    expect(l.stage.argv.join(" ")).not.toContain(k.token.trim());
    l.end("done");
  });

  test("live on mount.mounted naming exactly this mount; nothing served before it", async () => {
    if (!POSIX) return;
    const l = await make();
    const k = await launcher(l);
    k.ask("mount.hello", { protocol: MOUNT_PROTOCOL, token: k.token.trim(), os: "linux", mechanism: "fuse" });
    await until(() => k.got.length === 1);
    expect(k.got[0]!.result!["mountId"]).toBe(l.mountId);
    k.ask("mount.getattr", { path: "" });
    await until(() => k.got.length === 2);
    expect(k.got[1]!.error!.data.errno).toBe("EACCES");
    k.ask("mount.mounted", { mountPoint: l.point, fstype: "fuse.host-mount", source: `host-mount:${l.mountId}` });
    expect(await l.mounted).toBe(true);
    k.ask("mount.getattr", { path: "" });
    await until(() => k.got.length === 4);
    expect(k.got[3]!.result).toEqual({ attr: null });
    l.end("done");
  });

  test("another mount named: refused, never live; the link's end then says why", async () => {
    if (!POSIX) return;
    const l = await make();
    const k = await launcher(l);
    k.ask("mount.hello", { protocol: MOUNT_PROTOCOL, token: k.token.trim(), os: "linux", mechanism: "fuse" });
    k.ask("mount.mounted", { mountPoint: "/elsewhere", fstype: "fuse.host-mount", source: `host-mount:${l.mountId}` });
    await until(() => k.got.length === 2);
    expect(k.got[1]!.error!.data.errno).toBe("EINVAL");
    k.end();
    expect(await l.mounted).toBe(false);
    expect(l.failure()).toBe("the mount launcher reported another mount than the one asked for");
  });

  test("a launcher that never mounts: ended at the deadline, a plain reason", async () => {
    if (!POSIX) return;
    const l = await make({ startMs: 30 });
    await launcher(l);
    expect(await l.mounted).toBe(false);
    expect(l.failure()).toBe("the mount launcher didn't mount in time");
  });

  test("an answer larger than the socket's buffer arrives whole, and the answers after it too, in order", async () => {
    if (!POSIX) return;
    // A socket that takes at most 64 KiB a write and nothing more until it says it has room again (drain).
    const got: { id?: number; result?: Record<string, unknown> }[] = [];
    const take = lines(got);
    let room = true;
    let io!: { data(b: Uint8Array): void; drain(): void };
    const l = await make({
      requests: bigReads,
      connect: async (_fd, i) => {
        io = i;
        return {
          write: (b) => {
            if (!room) return 0;
            const n = Math.min(b.length, 64 * 1024);
            take(b.subarray(0, n));
            room = false;
            setTimeout(() => { room = true; io.drain(); }, 1);
            return n;
          },
          flush: () => {}, end: () => {},
        };
      },
    });
    const ask = (id: number, method: string, params: unknown) => io.data(new TextEncoder().encode(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`));
    ask(0, "mount.hello", { protocol: MOUNT_PROTOCOL, token: tokenOf(l), os: "linux", mechanism: "fuse" });
    ask(1, "mount.mounted", { mountPoint: l.point, fstype: "fuse.host-mount", source: `host-mount:${l.mountId}` });
    expect(await l.mounted).toBe(true);
    ask(2, "mount.read", { path: "a.bin", offset: 0, length: 1 });
    ask(3, "mount.read", { path: "a.bin", offset: 7, length: 1 });
    ask(4, "mount.read", { path: "a.bin", offset: 9, length: 1 });
    await until(() => got.length === 5, 10_000);
    expect(got.map((g) => g.id)).toEqual([0, 1, 2, 3, 4]);
    expect(got[2]!.result!["data"]).toBe(big(3 * 1024 * 1024, 0));
    expect(got[3]!.result!["data"]).toBe(big(100, 7));
    expect(got[4]!.result!["data"]).toBe(big(100, 9));
    l.end("done");
  });

  test("on a real socketpair, three answers of 3 MiB each arrive whole", async () => {
    if (!POSIX) return;
    const l = await make({ requests: async (method, p) => (method === "mount.read" ? { data: big(3 * 1024 * 1024, (p["offset"] as number) % 251), eof: false } : { attr: null }) });
    const got: { id?: number; result?: Record<string, unknown> }[] = [];
    const take = lines(got);
    const token = tokenOf(l);
    const s = await Bun.connect({ fd: l.stage.fds![0]!, socket: { data(_s: unknown, d: Uint8Array) { take(d); } } } as unknown as Parameters<typeof Bun.connect>[0]);
    ends.push(s);
    const ask = (id: number, method: string, params: unknown) => s.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    ask(0, "mount.hello", { protocol: MOUNT_PROTOCOL, token, os: "linux", mechanism: "fuse" });
    ask(1, "mount.mounted", { mountPoint: l.point, fstype: "fuse.host-mount", source: `host-mount:${l.mountId}` });
    expect(await l.mounted).toBe(true);
    for (const id of [2, 3, 4]) ask(id, "mount.read", { path: "a.bin", offset: id, length: 1 });
    await until(() => got.length === 5, 10_000);
    for (const id of [2, 3, 4]) expect(got.find((g) => g.id === id)!.result!["data"]).toBe(big(3 * 1024 * 1024, id));
    l.end("done");
  });

  test("a Mac's mount keeps the short deadline; a Linux mount gets the long one, and waits past the short one for a slow answer", async () => {
    if (!POSIX) return;
    // The Mac's (and Windows') link: MountLink as its channel makes it, with no deadline of its own.
    const sent: string[] = [];
    const token = "ab".repeat(32);
    const mac = new MountLink({ token, expect: { os: "macos", mechanism: "nfs3" }, facts: () => ({ mountId: "m_mac", computer: "Studio", writable: false, watch: "none" }), handle: async () => ({}), send: (b) => sent.push(new TextDecoder().decode(b)), close: () => {} });
    mac.receive(new TextEncoder().encode(`${JSON.stringify({ jsonrpc: "2.0", id: 0, method: "mount.hello", params: { protocol: MOUNT_PROTOCOL, token, os: "macos", mechanism: "nfs3" } })}\n`));
    expect(JSON.parse(sent[0]!).result.deadlineMs).toBe(MOUNT_DEADLINE.engineMs);
    expect(MOUNT_DEADLINE.engineMs).toBe(1500);
    // Linux, Form A: the long deadline in its hello, and an answer slower than the short one is answered, not ETIMEDOUT.
    const l = await make({ requests: async () => { await Bun.sleep(MOUNT_DEADLINE.engineMs + 300); return { attr: null }; } });
    const k = await launcher(l);
    k.ask("mount.hello", { protocol: MOUNT_PROTOCOL, token: k.token.trim(), os: "linux", mechanism: "fuse" });
    await until(() => k.got.length === 1);
    expect(k.got[0]!.result!["deadlineMs"]).toBe(55_000);
    k.ask("mount.mounted", { mountPoint: l.point, fstype: "fuse.host-mount", source: `host-mount:${l.mountId}` });
    expect(await l.mounted).toBe(true);
    k.ask("mount.getattr", { path: "" });
    await until(() => k.got.length === 3, 5000);
    expect(k.got[2]!.error).toBeUndefined();
    expect(k.got[2]!.result).toEqual({ attr: null });
    l.end("done");
  }, 10_000);
});
