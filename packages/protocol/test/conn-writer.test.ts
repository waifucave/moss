import { describe, expect, test } from "bun:test";
import { ConnWriter } from "../src/conn-writer";

function mockSocket(acceptBytes: number) {
  const accepted: number[] = [];
  let ended = false;
  return {
    accepted, get ended() { return ended; },
    write(buf: Uint8Array): number {
      const n = Math.min(acceptBytes, buf.length);
      accepted.push(n);
      return n;
    },
    end() { ended = true; },
    setAccept(n: number) { acceptBytes = n; },
  };
}

describe("ConnWriter", () => {
  test("a write that fails is told once to who asked to be told, with the socket already closed", () => {
    const said: string[] = [];
    const s = { ended: 0, write(): number { throw Object.assign(new Error("gone"), { code: "EPIPE" }); }, end() { this.ended++; } };
    const w = new ConnWriter(s, 1024, (line) => said.push(`${s.ended} ${line}`));
    expect([w.enqueue(new Uint8Array(4)), w.enqueue(new Uint8Array(4))]).toEqual([false, false]);
    expect(said).toEqual(["1 conn-writer: a write failed (EPIPE); the connection is closed"]);
  });

  test("its stats say the queue's peak, its drains and its longest backlog", async () => {
    const s = mockSocket(4);
    const w = new ConnWriter(s, 1024);
    expect(w.stats()).toEqual({ peakBytes: 0, drains: 0, longestBacklogMs: 0 });
    w.enqueue(new Uint8Array(10)); // 6 queued
    w.enqueue(new Uint8Array(10)); // 16 queued
    expect(w.stats().peakBytes).toBe(16);
    await Bun.sleep(30);
    expect(w.stats().longestBacklogMs).toBeGreaterThanOrEqual(25); // the backlog still open counts
    s.setAccept(Infinity);
    w.onDrain();
    const after = w.stats();
    expect(after.drains).toBe(1);
    expect(after.longestBacklogMs).toBeGreaterThanOrEqual(25);
    await Bun.sleep(20);
    expect(w.stats().longestBacklogMs).toBe(after.longestBacklogMs); // nothing queued: no backlog grows
  });

  test("writes through when the socket accepts everything", () => {
    const s = mockSocket(Infinity);
    const w = new ConnWriter(s, 1024);
    expect(w.enqueue(new Uint8Array(10))).toBe(true);
    expect(w.bufferedBytes).toBe(0);
  });

  test("buffers partial writes and flushes on drain", () => {
    const s = mockSocket(4);
    const w = new ConnWriter(s, 1024);
    w.enqueue(new Uint8Array(10)); // 4 accepted, 6 buffered
    expect(w.bufferedBytes).toBe(6);
    s.setAccept(Infinity);
    w.onDrain();
    expect(w.bufferedBytes).toBe(0);
  });

  test("queues subsequent writes while blocked, preserving order", () => {
    const s = mockSocket(0);
    const w = new ConnWriter(s, 1024);
    w.enqueue(new TextEncoder().encode("AAAA"));
    w.enqueue(new TextEncoder().encode("BBBB"));
    const flushed: string[] = [];
    s.setAccept(Infinity);
    const origWrite = s.write.bind(s);
    (s as any).write = (b: Uint8Array) => { flushed.push(new TextDecoder().decode(b)); return origWrite(b); };
    w.onDrain();
    expect(flushed.join("")).toBe("AAAABBBB");
    expect(w.bufferedBytes).toBe(0);
  });

  test("ends the connection when the buffer cap is exceeded", () => {
    const s = mockSocket(0); // accepts nothing
    const w = new ConnWriter(s, 16);
    w.enqueue(new Uint8Array(10));
    expect(s.ended).toBe(false);
    w.enqueue(new Uint8Array(10)); // 20 > 16 cap
    expect(s.ended).toBe(true);
    expect(w.enqueue(new Uint8Array(1))).toBe(false); // post-end writes refused
  });

  // 2026-10-06: a Dispatch log reached 4.1 MB, so its attach replay (enqueued in one synchronous
  // loop) tripped the 4 MiB cap every time and the session could never be attached again.
  test("a bulk burst past the cap is kept; the backlog becomes a one-time allowance", () => {
    const s = mockSocket(0); // the client has not read a byte yet
    const w = new ConnWriter(s, 16);
    w.beginBulk();
    for (let i = 0; i < 10; i++) expect(w.enqueue(new Uint8Array(10))).toBe(true); // 100 > 16
    w.endBulk();
    expect(s.ended).toBe(false);
    expect(w.bufferedBytes).toBe(100);
    // Live traffic gets the cap ON TOP of the unread backlog: 100 + 16 is still fine…
    expect(w.enqueue(new Uint8Array(16))).toBe(true);
    expect(s.ended).toBe(false);
    // …one byte more is a stuck client.
    expect(w.enqueue(new Uint8Array(1))).toBe(false);
    expect(s.ended).toBe(true);
  });

  test("the allowance shrinks as the client drains — never room for live traffic again", () => {
    const s = mockSocket(0);
    const w = new ConnWriter(s, 16);
    w.beginBulk();
    w.enqueue(new Uint8Array(100));
    w.endBulk();
    s.setAccept(90); // the client reads 90 of the 100
    w.onDrain();
    expect(w.bufferedBytes).toBe(10);
    s.setAccept(0);
    // Allowance is now 10 (the unread remainder): 10 + 16 is the most the backlog may reach.
    expect(w.enqueue(new Uint8Array(16))).toBe(true);
    expect(w.enqueue(new Uint8Array(1))).toBe(false);
    expect(s.ended).toBe(true);
  });

  test("a write that throws (Windows: EPIPE, the client has left) ends the connection and never throws out", () => {
    let ended = false;
    const epipe = Object.assign(new Error("EPIPE: broken pipe, write"), { code: "EPIPE" });
    const w = new ConnWriter({ write() { throw epipe; }, end() { ended = true; } }, 1024);
    expect(w.enqueue(new Uint8Array(10))).toBe(false);
    expect(ended).toBe(true);
    expect(w.enqueue(new Uint8Array(10))).toBe(false); // dead: nothing more is tried
    // The same from a drain: the backlog is dropped, not thrown.
    let blocked = true, ends = 0;
    const w2 = new ConnWriter({ write() { if (blocked) return 2; throw epipe; }, end() { ends++; } }, 1024);
    expect(w2.enqueue(new Uint8Array(10))).toBe(true);
    blocked = false;
    expect(() => w2.onDrain()).not.toThrow();
    expect(ends).toBe(1);
    expect(w2.bufferedBytes).toBe(0);
  });

  test("a real socket whose client has left: writes through the ConnWriter never throw, on this OS's transport", async () => {
    const { mkdtempSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const dir = mkdtempSync(join(tmpdir(), "moss-cw-"));
    const path = process.platform === "win32" ? `\\\\.\\pipe\\moss-cw-${process.pid}-${Date.now()}` : join(dir, "s.sock");
    const results: string[] = [];
    let finished!: () => void;
    const done = new Promise<void>((r) => { finished = r; });
    const server = Bun.listen({ unix: path, socket: {
      open(s) {
        const w = new ConnWriter(s, 1 << 20);
        void (async () => {
          await Bun.sleep(400); // the client has gone by now
          for (let i = 0; i < 8; i++) {
            try { w.enqueue(new Uint8Array(1 << 16)); results.push("ok"); } catch (e) { results.push(`threw ${(e as { code?: string }).code ?? e}`); }
            await Bun.sleep(50);
          }
          finished();
        })();
      },
      data() {}, close() {}, error() {},
    } });
    const client = Bun.spawn([process.execPath, "-e", `const s = await Bun.connect({ unix: ${JSON.stringify(path)}, socket: { data() {} } }); s.terminate(); process.exit(0)`], { stdout: "ignore", stderr: "ignore" });
    await done;
    await client.exited;
    server.stop(true);
    rmSync(dir, { recursive: true, force: true });
    expect(results).toEqual(Array(8).fill("ok"));
  });
});
