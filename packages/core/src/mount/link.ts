// THE ENGINE'S END OF ONE MOUNT'S LINK (protocol `mount.ts`; lane XC's engine slice 2). Transport-free: it is fed the
// bytes one connection brings and writes its answers through `send`, so the same code serves Form A (a socketpair end
// handed down on Linux) and Form B (the listening channel on macOS, `channel.ts`); WHO may be on the other end is the
// transport's to decide before a byte reaches here.
//
// What this carries of the contract:
//   * HELLO FIRST. Nothing but `mount.hello` is answered before one is accepted; anything else: EACCES, then closed.
//     The token is compared timing-safe on buffers of equal length (both 64 hex characters by the schema; anything
//     else is refused before the compare), with `MOUNT_PROTOCOL`'s major. A wrong token or protocol: the error, then
//     closed. The token is SPENT at the first hello, right or wrong: a second hello on the link is refused, and this
//     object never accepts one again (the channel refuses every later connection too).
//   * CONCURRENT ANSWERS, matched by id: each request runs on its own; one slow request never holds the others back.
//   * THE DEADLINE: every request is answered within `deadlineMs` of being read; a call still running then is
//     ABANDONED (its signal aborted, `ETIMEDOUT` answered, its late result dropped: it may still complete on the holder,
//     and the helper never retries).
//   * ERRORS as `MountErrorData`: a `MountError`'s errno, a `ContractError` by `mountErrnoOf`, anything else EIO, with
//     a short message that never carries the thrown text of an unknown error.
//   * A LOST LINK ends the mount: `closed` settles, once, with why (the channel's close, a hello refused, `end`).
import { createHash, timingSafeEqual } from "node:crypto";
import { encodeLine, LineDecoder, MOUNT_CACHE, MOUNT_DEADLINE, MOUNT_INFLIGHT, MOUNT_IO_MAX, MOUNT_METHODS, MOUNT_NOTIFICATIONS, MOUNT_PROTOCOL, mountErrnoOf, type MountErrno, type MountMethod } from "@waifucave/moss-protocol";
import { ContractError } from "../contracts/common";
import { mountTrace, mountTraceOn } from "./trace";
import { point as passed } from "../loop-watch";

/** A refusal in the contract's shape, thrown by a request's handler. */
export class MountError extends Error {
  constructor(readonly errno: MountErrno, message: string) { super(message); }
}

/** What hello answers besides the limits: this mount's facts, read when the hello comes. */
export interface MountFacts {
  mountId: string;
  computer: string;
  writable: boolean;
  watch: "mount" | "subtrees" | "none";
}

/** The requests after hello: answered by the holder's `tree.*` code (slice 3); `signal` aborts at the deadline. */
export type MountRequests = (method: Exclude<MountMethod, "mount.hello">, params: Record<string, unknown>, signal: AbortSignal) => Promise<unknown>;

export interface MountLinkOptions {
  /** 64 lower-case hex characters: the mount's one-time token. */
  token: string;
  /** The OS and mechanism the helper must name in its hello. */
  expect: { os: "linux" | "macos" | "windows"; mechanism: "fuse" | "nfs3" | "winfsp" };
  facts: () => MountFacts;
  handle: MountRequests;
  send: (bytes: Uint8Array) => void;
  /** Closes the connection (the transport's). */
  close: () => void;
  deadlineMs?: number;
  /** Tests: the helper's cache lifetimes the hello names, in place of the contract's `MOUNT_CACHE` (a row shortens them to see an age run out). */
  cache?: { attrTtlMs: number; entryTtlMs: number; negativeTtlMs: number; watchedMaxMs: number };
  /** Told once the hello is accepted. */
  onHello?: () => void;
}

const TOKEN = /^[0-9a-f]{64}$/;

export class MountLink {
  readonly #o: MountLinkOptions;
  readonly #decoder = new LineDecoder();
  #spent = false;
  #hello = false;
  #closedWhy: string | undefined;
  #settle!: (why: string) => void;
  /** Settles once, with why, when the link is gone. */
  readonly closed = new Promise<string>((r) => { this.#settle = r; });
  readonly #inflight = new Set<AbortController>();

  constructor(o: MountLinkOptions) {
    if (!TOKEN.test(o.token)) throw new Error("a mount token is 64 lower-case hex characters");
    this.#o = o;
  }

  get helloed(): boolean { return this.#hello; }

  /** Bytes from the connection. */
  receive(chunk: Uint8Array): void {
    if (this.#closedWhy !== undefined) return;
    // A loop-watch point when bytes come after a quiet quarter second (not one per chunk: the ring keeps the command's own).
    const now = Date.now();
    if (now - this.#lastReceiptPoint >= 250) passed("live folder link: bytes from the helper");
    this.#lastReceiptPoint = now;
    // Measured only (the trace seam): when the first chunk of the line now coming arrived, and how many chunks it took.
    const r0 = mountTraceOn ? performance.now() : 0;
    if (mountTraceOn && this.#lineFrom === undefined) { this.#lineFrom = r0; this.#lineChunks = 0; }
    if (mountTraceOn) this.#lineChunks++;
    let lines: string[];
    try { lines = this.#decoder.push(chunk); } catch { this.lost("the helper sent a line too long"); return; }
    for (const line of lines) {
      if (this.#closedWhy !== undefined) return;
      const p0 = mountTraceOn ? performance.now() : 0;
      let msg: { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown };
      try { msg = JSON.parse(line); } catch { this.lost("the helper sent what isn't JSON"); return; }
      const id = msg?.id;
      if ((typeof id !== "number" && typeof id !== "string") || typeof msg.method !== "string") {
        // A notification or a reply: the helper sends neither. Ignored, never answered.
        continue;
      }
      if (mountTraceOn && (msg.method === "mount.write" || msg.method === "mount.read")) {
        this.#got = { assemble: r0 - (this.#lineFrom ?? r0), chunks: this.#lineChunks, push: p0 - r0, parse: performance.now() - p0 };
      }
      this.#request(id, msg.method, msg.params);
    }
    // A line ended in this chunk: the next line's first chunk is the next one (a chunk that ends one line and starts the
    // next counts the next from here, close enough for a measurement).
    if (mountTraceOn && lines.length > 0) this.#lineFrom = undefined;
  }

  /** When bytes last came (the loop-watch point above). */
  #lastReceiptPoint = 0;
  /** Measured only (the trace seam): the line now coming, and what the last `mount.write` read cost before its request. */
  #lineFrom: number | undefined;
  #lineChunks = 0;
  #got: { assemble: number; chunks: number; push: number; parse: number } | undefined;

  /** A notification to the helper (`mount.invalidate`, `mount.writable`, …). */
  notify<K extends keyof typeof MOUNT_NOTIFICATIONS>(method: K, params: unknown): void {
    if (this.#closedWhy !== undefined || !this.#hello) return;
    const parsed = MOUNT_NOTIFICATIONS[method].safeParse(params);
    if (!parsed.success) throw new Error(`${method}: params don't fit the contract`);
    this.#o.send(encodeLine({ jsonrpc: "2.0", method, params: parsed.data }));
  }

  /** The engine ends the mount: `mount.end`, then closed; `keepOpen`: left open for the helper to unmount (it may
   *  still ask while it does), closed by `lost` when it has exited. */
  end(reason: string, keepOpen = false): void {
    if (this.#closedWhy !== undefined) return;
    if (this.#hello) this.#o.send(encodeLine({ jsonrpc: "2.0", method: "mount.end", params: { reason: reason.slice(0, 500) } }));
    if (!keepOpen) this.lost(reason);
  }

  /** The connection is gone (the transport says so), or this side closes it. */
  lost(why: string): void {
    if (this.#closedWhy !== undefined) return;
    this.#closedWhy = why;
    for (const a of this.#inflight) a.abort();
    this.#inflight.clear();
    try { this.#o.close(); } catch { /* already gone */ }
    this.#settle(why);
  }

  #reply(id: number | string, result: unknown): void {
    if (this.#closedWhy !== undefined) return;
    this.#o.send(encodeLine({ jsonrpc: "2.0", id, result }));
  }

  #refuse(id: number | string, errno: MountErrno, message: string): void {
    if (this.#closedWhy !== undefined) return;
    const m = message.slice(0, 1000);
    this.#o.send(encodeLine({ jsonrpc: "2.0", id, error: { code: -32000, message: m, data: { errno, message: m } } }));
  }

  #request(id: number | string, method: string, params: unknown): void {
    if (method === "mount.hello") return this.#helloRequest(id, params);
    if (!this.#hello) {
      this.#refuse(id, "EACCES", "hello first");
      this.lost("the helper asked before its hello");
      return;
    }
    const spec = (MOUNT_METHODS as Record<string, { params: { safeParse(v: unknown): { success: boolean; data?: unknown } } } | undefined>)[method];
    if (spec === undefined) return this.#refuse(id, "ENOTSUP", `no such request: ${method.slice(0, 64)}`);
    const s0 = mountTraceOn ? performance.now() : 0;
    const parsed = spec.params.safeParse(params);
    if (!parsed.success) return this.#refuse(id, "EINVAL", `${method}: params don't fit the contract`);
    const got = mountTraceOn && (method === "mount.write" || method === "mount.read") ? { ...(this.#got ?? { assemble: 0, chunks: 0, push: 0, parse: 0 }), schema: performance.now() - s0 } : undefined;
    this.#got = undefined;
    // The hello announced `inflight`: past it a request is refused at once (a helper that keeps under it never sees this).
    if (this.#inflight.size >= MOUNT_INFLIGHT) return this.#refuse(id, "EAGAIN", `${method}: more than ${MOUNT_INFLIGHT} requests in flight`);
    const abort = new AbortController();
    this.#inflight.add(abort);
    const t0 = Date.now();
    if (mountTraceOn) mountTrace(`engine got #${id} ${method} (in flight ${this.#inflight.size})`);
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      // Abandoned, not cancelled: the call may still complete on the holder; its result is dropped.
      abort.abort();
      this.#inflight.delete(abort);
      if (mountTraceOn) mountTrace(`engine #${id} ${method} ETIMEDOUT after ${Date.now() - t0} ms`);
      this.#refuse(id, "ETIMEDOUT", `${method}: no answer within ${this.#o.deadlineMs ?? MOUNT_DEADLINE.engineMs} ms`);
    }, this.#o.deadlineMs ?? MOUNT_DEADLINE.engineMs);
    void (async () => {
      let ok = true;
      let out: unknown;
      const h0 = mountTraceOn ? performance.now() : 0;
      try { out = await this.#o.handle(method as Exclude<MountMethod, "mount.hello">, parsed.data as Record<string, unknown>, abort.signal); }
      catch (e) { ok = false; out = e; }
      if (done) return;
      done = true;
      clearTimeout(timer);
      this.#inflight.delete(abort);
      if (mountTraceOn) mountTrace(`engine #${id} ${method} answered after ${Date.now() - t0} ms: ${ok ? "ok" : out instanceof MountError ? out.errno : out instanceof ContractError ? out.code : "EIO"}`);
      if (got !== undefined && ok) {
        // Measured only: one mount.write (or mount.read) split on this side (ms): its line's chunks arriving, the decoder,
        // JSON.parse, the contract's schema, the handler whole, and the answer's line made and handed to the pipe (a read's
        // megabyte rides in that answer).
        const handled = performance.now() - h0;
        const a0 = performance.now();
        this.#reply(id, out);
        mountTrace(`split ${method === "mount.read" ? "engineRead" : "engineWrite"}: assemble ${got.assemble.toFixed(3)}, chunks ${got.chunks}, push ${got.push.toFixed(3)}, parse ${got.parse.toFixed(3)}, schema ${got.schema.toFixed(3)}, handle ${handled.toFixed(3)}, reply ${(performance.now() - a0).toFixed(3)}`);
        return;
      }
      if (ok) return this.#reply(id, out);
      if (out instanceof MountError) return this.#refuse(id, out.errno, out.message);
      if (out instanceof ContractError) return this.#refuse(id, mountErrnoOf(out.code, out.detail as { errno?: unknown } | undefined), out.message);
      this.#refuse(id, "EIO", `${method} failed`);
    })();
  }

  #helloRequest(id: number | string, params: unknown): void {
    if (this.#spent) {
      this.#refuse(id, "EACCES", "this link's token was already used");
      this.lost("a second hello");
      return;
    }
    this.#spent = true;
    const parsed = MOUNT_METHODS["mount.hello"].params.safeParse(params);
    if (!parsed.success) {
      this.#refuse(id, "EINVAL", "mount.hello: params don't fit the contract");
      this.lost("a malformed hello");
      return;
    }
    const p = parsed.data;
    if (!tokenMatches(p.token, this.#o.token)) {
      this.#refuse(id, "EACCES", "not the helper this mount was made for");
      this.lost("a hello with a wrong token");
      return;
    }
    if (p.protocol.major !== MOUNT_PROTOCOL.major) {
      this.#refuse(id, "ENOTSUP", `mount protocol ${MOUNT_PROTOCOL.major}.x only`);
      this.lost("a hello of another protocol");
      return;
    }
    if (p.os !== this.#o.expect.os || p.mechanism !== this.#o.expect.mechanism) {
      this.#refuse(id, "EINVAL", `this mount is ${this.#o.expect.mechanism} on ${this.#o.expect.os}`);
      this.lost("a hello for another kind of mount");
      return;
    }
    this.#hello = true;
    const f = this.#o.facts();
    this.#reply(id, {
      mountId: f.mountId, computer: f.computer, writable: f.writable, watch: f.watch,
      deadlineMs: this.#o.deadlineMs ?? MOUNT_DEADLINE.engineMs, ioMax: MOUNT_IO_MAX,
      cache: this.#o.cache ?? { attrTtlMs: MOUNT_CACHE.attrTtlMs, entryTtlMs: MOUNT_CACHE.entryTtlMs, negativeTtlMs: MOUNT_CACHE.negativeTtlMs, watchedMaxMs: MOUNT_CACHE.watchedMaxMs },
      inflight: MOUNT_INFLIGHT,
    });
    this.#o.onHello?.();
  }
}

/** Timing-safe: both sides hashed to 32 bytes first, so the compare is always on equal lengths and says nothing of
 *  where two tokens differ; both must also be the contract's form. */
export function tokenMatches(given: string, expected: string): boolean {
  if (!TOKEN.test(given) || !TOKEN.test(expected)) return false;
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}
