// The pool records are written off the event loop: the lease's `.used` record and the reap requests are written by an awaited dep
// (the real one runs on the runtime's work pool), so a slow write never holds the loop. The `.used` record is flushed to disk before the lease
// is handed out; the reap requests are written without a flush. Unit rows with fakes, on every OS.
import { describe, expect, test } from "bun:test";
import { win32 } from "node:path";
import { leasePoolAccount, type WinFencedDeps } from "../../src/fence/win-fenced";
import { reapAllConfirmed, reapConfirmed, reapFile, reapedFile } from "../../src/fence/win-dcom";
import { formatInstallMarker, parseInstallMarker, poolStateFiles, type LeaseStore } from "../../src/fence/win-sandbox";

const GEN = "0123456789abcdef0123456789abcdef";
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

describe("a lease does not hold the event loop while its record is flushed", () => {
  function pool(o: { flushMs: number; writes?: boolean; used?: string }) {
    const log: string[] = [];
    const held = new Set<string>();
    const leases: LeaseStore = { tryLock: (p) => { if (held.has(p)) return null; held.add(p); log.push("lock"); return { release: () => { held.delete(p); log.push("unlock"); } }; } };
    const principal = "moss-sb-aaaaaa-1";
    const files = poolStateFiles("C:\\pool", principal);
    const deps = {
      leasesDir: "C:\\pool",
      leaseTimeoutMs: 0,
      leasePollMs: 5,
      exec: async () => ({ code: 0, stdout: "", stderr: "" }),
      readFile: (p: string) => { log.push(`read ${win32.basename(p).split(".").pop()}`); return p === files.gen ? GEN : p === files.used ? (o.used ?? "") : null; },
      writeFile: async (p: string, text: string, flush: boolean) => {
        log.push(flush ? "write" : "write unflushed");
        await sleep(o.flushMs);
        if (o.writes === false) { log.push("flush failed"); return false; }
        log.push("flush done");
        return p === files.used && text === GEN;
      },
    } as unknown as WinFencedDeps;
    const marker = parseInstallMarker(formatInstallMarker({ version: 2, ownerSid: "S-1-5-21-1", members: [{ principal, principalSid: "S-1-5-21-1001", sublayer: "x" }] }))!;
    return { deps, leases, marker, log, held, files };
  }

  test("an outstanding pool open never falls back to a synchronous lock or reads the generation early", async () => {
    const p = pool({ flushMs: 1 });
    let finish!: () => void;
    const opened = new Promise<void>(resolve => { finish = resolve; });
    p.leases.tryLockLater = async path => { await opened; return p.leases.tryLock(path); };
    const pending = leasePoolAccount(p.deps, p.leases, p.marker, "S-1-5-21-1");
    await sleep(1);
    expect(p.log).toEqual([]);
    finish();
    const got = await pending;
    expect(got.ok).toBe(true);
    if (got.ok) {
      expect(got.proof.heldNow()).toBe(true);
      got.release();
      expect(p.held.size).toBe(0);
    }
  });

  test("a timer on the loop fires through a slow flush, and the lease is handed out only after it", async () => {
    const p = pool({ flushMs: 600 });
    let ticks = 0;
    const timer = setInterval(() => { ticks++; }, 20);
    let got: Awaited<ReturnType<typeof leasePoolAccount>>;
    try { got = await leasePoolAccount(p.deps, p.leases, p.marker, "S-1-5-21-1"); p.log.push("handed out"); } finally { clearInterval(timer); }
    expect(ticks).toBeGreaterThanOrEqual(10); // 600 ms of flush; a held loop would show a handful at most
    expect(got.ok).toBe(true);
    // The order: lock, read .gen, read .used, write, flush, then the lease.
    expect(p.log).toEqual(["lock", "read gen", "read used", "write", "flush done", "handed out"]);
    if (got.ok) {
      expect(got.flushMs).toBeGreaterThanOrEqual(500);
      expect(got.proof.heldNow()).toBe(true);
      got.release();
    }
  });
  test("the .used record is written with a flush", async () => {
    const p = pool({ flushMs: 5 });
    const got = await leasePoolAccount(p.deps, p.leases, p.marker, "S-1-5-21-1");
    expect(got.ok).toBe(true);
    expect(p.log).toContain("write"); // the stand-in logs "write" for a flushed write and "write unflushed" for the other
    expect(p.log).not.toContain("write unflushed");
    if (got.ok) got.release();
  });
  test("the member's lock is held through the flush", async () => {
    const p = pool({ flushMs: 300 });
    const pending = leasePoolAccount(p.deps, p.leases, p.marker, "S-1-5-21-1");
    await sleep(100);
    expect(p.held.has(p.files.lock)).toBe(true); // still flushing: the lock is ours
    expect(p.leases.tryLock(p.files.lock)).toBeNull();
    const got = await pending;
    expect(got.ok).toBe(true);
    if (got.ok) got.release();
    expect(p.held.size).toBe(0);
  });
  test("a flush that fails is 'not this member': no lease, the lock let go", async () => {
    const p = pool({ flushMs: 50, writes: false });
    const got = await leasePoolAccount(p.deps, p.leases, p.marker, "S-1-5-21-1");
    expect(got.ok).toBe(false);
    expect(p.held.size).toBe(0);
  });
  test("a command that comes while the sandbox's setup has the account waits for it and then runs", async () => {
    const p = pool({ flushMs: 1 });
    const setup = p.leases.tryLock(p.files.lock)!;
    const pending = leasePoolAccount({ ...p.deps, leaseTimeoutMs: 30_000 }, p.leases, p.marker, "S-1-5-21-1");
    await sleep(60);
    expect(p.log).toEqual(["lock"]); // nothing read or written of an account setup works on
    setup.release();
    const got = await pending;
    expect(got.ok).toBe(true);
    if (got.ok) got.release();
  });
  test("with every account held for the whole wait, the command is told what may hold them, and that it can be tried again", async () => {
    const p = pool({ flushMs: 1 });
    p.leases.tryLock(p.files.lock);
    expect(await leasePoolAccount(p.deps, p.leases, p.marker, "S-1-5-21-1")).toEqual({ ok: false, reason: "the sandbox pool is busy; each of its 1 accounts runs a command or is being made ready. Try again in a moment" });
  });
  test("a member whose generation was already used is not written at all", async () => {
    const p = pool({ flushMs: 50, used: GEN });
    const got = await leasePoolAccount(p.deps, p.leases, p.marker, "S-1-5-21-1");
    expect(got.ok).toBe(false);
    expect(p.log).not.toContain("write");
    expect(p.held.size).toBe(0);
  });
});

describe("the engine's start asks every account's reap without holding the loop", () => {
  function reaps(flushMs: number) {
    const files = new Map<string, string>();
    const log: string[] = [];
    const flushes: boolean[] = [];
    const deps = {
      ownerSid: "S-1-5-21-1", leasesDir: "C:\\pool",
      exec: async () => { log.push(`exec after ${files.size} requests`); for (const [k, v] of [...files]) if (k.endsWith(".reap")) files.set(k.replace(/\.reap$/, ".reaped"), v); return { code: 0 }; },
      readFile: (f: string) => files.get(f) ?? null,
      writeFile: async (f: string, t: string, flush: boolean) => { flushes.push(flush); log.push(`start ${win32.basename(f)}`); await sleep(flushMs); files.set(f, t); log.push(`flushed ${win32.basename(f)}`); return true; },
    };
    return { deps, log, files, flushes };
  }
  test("a timer fires through the accounts' flushes, they run together, and the task is asked after every request is in", async () => {
    const r = reaps(500);
    let ticks = 0;
    const timer = setInterval(() => { ticks++; }, 20);
    const t0 = Date.now();
    let confirmed: Set<string>;
    try { confirmed = await reapAllConfirmed(r.deps, ["moss-sb-a-1", "moss-sb-a-2", "moss-sb-a-3"], 2_000); } finally { clearInterval(timer); }
    expect(ticks).toBeGreaterThanOrEqual(10);
    expect(Date.now() - t0).toBeLessThan(1_200); // together (about 500 ms), not one after another (1.5 s)
    expect(r.log.slice(0, 3).every((l) => l.startsWith("start "))).toBe(true); // all three began before any finished
    expect(r.log.filter((l) => l.startsWith("exec"))).toEqual(["exec after 3 requests"]);
    expect([...confirmed].sort()).toEqual(["moss-sb-a-1", "moss-sb-a-2", "moss-sb-a-3"]);
  });
  test("an account whose request can't be written is left out of the ask", async () => {
    const r = reaps(10);
    const deps = { ...r.deps, writeFile: async (f: string, t: string, flush: boolean) => { if (f.includes("a-2")) return false; return r.deps.writeFile(f, t, flush); } };
    expect([...(await reapAllConfirmed(deps, ["moss-sb-a-1", "moss-sb-a-2"], 1_000))]).toEqual(["moss-sb-a-1"]);
    expect(r.files.has(reapFile("C:\\pool", "moss-sb-a-2"))).toBe(false);
    expect(r.files.has(reapedFile("C:\\pool", "moss-sb-a-2"))).toBe(false);
  });
  test("a request after a command waits for its flush off the loop and is confirmed", async () => {
    const r = reaps(300);
    let ticks = 0;
    const timer = setInterval(() => { ticks++; }, 20);
    try { expect(await reapConfirmed(r.deps, "moss-sb-a-1", 2_000)).toBe(true); } finally { clearInterval(timer); }
    expect(ticks).toBeGreaterThanOrEqual(5);
    expect(r.log).toEqual(["start moss-sb-a-1.reap", "flushed moss-sb-a-1.reap", "exec after 1 requests"]);
  });
  test("the requests are written whole and not flushed", async () => {
    const r = reaps(5);
    const confirmed = await reapAllConfirmed(r.deps, ["moss-sb-a-1", "moss-sb-a-2"], 1_000);
    expect(r.flushes).toEqual([false, false]);
    expect(r.files.get(reapFile("C:\\pool", "moss-sb-a-1"))).toMatch(/^\d+$/);
    expect([...confirmed].sort()).toEqual(["moss-sb-a-1", "moss-sb-a-2"]);
  });
  test("the request after a command is written without a flush and still confirmed", async () => {
    const r = reaps(5);
    expect(await reapConfirmed(r.deps, "moss-sb-a-1", 1_000)).toBe(true);
    expect(r.flushes).toEqual([false]);
  });
});
