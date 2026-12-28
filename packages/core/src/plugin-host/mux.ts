// A plugin-host process's own work (spec §5.2): one worker per plugin it was given, behind the one link to the daemon.
// It forwards the daemon's calls to the worker of the plugin they name, and the workers' calls to the daemon, stamping
// each API call with the plugin of the worker it came from (review S3), never the plugin the call names. A worker that
// dies, or doesn't answer the heartbeat for 30 seconds, is ended and reported (`pluginHost.state`); the daemon applies
// the crash rules. What a worker writes to its console becomes its plugin's log lines (`pluginHost.log`).
import { checkRunFiles, type RunFileCheck } from "./run-file";
import { HEARTBEAT_TIMEOUT_MS } from "../contracts/plugin-host";
import { paused, sample, type WaitClock } from "../clock/running-time";
import { ContractError } from "../contracts/common";
import { portPeer, type RpcPeer } from "./link";
import { headOverLimit, type HeaderPairs } from "./fetch-wire";
import type { StartParams } from "./runtime";

/** A worker the process started for one plugin. */
export interface WorkerHandle {
  peer: RpcPeer;
  terminate(): void;
  /** The worker ended on its own (an uncaught error, an exit). */
  onExit(fn: (reason: string) => void): void;
}

export interface HostMuxOptions {
  daemon: RpcPeer;
  spawnWorker(params: StartParams): WorkerHandle;
  /** How often the heartbeat runs; a worker that misses it for `HEARTBEAT_TIMEOUT_MS` is ended. */
  heartbeatMs?: number;
  clock?: WaitClock;
}

export class HostMux {
  readonly #o: HostMuxOptions;
  readonly #workers = new Map<string, { w: WorkerHandle; lastSeen: number; ending?: boolean }>();
  readonly #callOwner = new Map<string, string>();
  readonly #channelOwner = new Map<string, string>();
  /** Each open `net.fetch` by its id: the worker whose plugin opened it (fetch-wire.ts). Its body messages go only to
   *  that worker, and only that worker's messages reach the daemon for it, stamped with its plugin. */
  readonly #fetchOwner = new Map<string, string>();
  /** The plugin whose worker opened each socket. */
  readonly #socketOwner = new Map<string, string>();
  readonly #stopHeartbeat: () => void;

  constructor(o: HostMuxOptions) {
    this.#o = o;
    const d = o.daemon;
    const to = (pluginId: string) => {
      const w = this.#workers.get(pluginId);
      if (w === undefined) throw new ContractError("plugin_stopped", `${pluginId} isn't running here`);
      return w.w.peer;
    };
    // The cheapest answer a host process gives with no plugin loaded: that it's up, on which Bun, with how many workers
    // (lane M's compiled-core probe).
    d.handle("pluginHost.ping", () => ({ ok: true, bun: Bun.version, workers: this.#workers.size }));
    d.handle("pluginHost.start", async (x: StartParams) => {
      if (!this.#workers.has(x.pluginId)) this.#spawn(x);
      try {
        return await to(x.pluginId).request("pluginHost.start", x);
      } catch (err) {
        this.#end(x.pluginId);
        throw err;
      }
    });
    d.handle("pluginHost.stop", async (x: { pluginId: string }) => {
      const w = this.#workers.get(x.pluginId);
      if (w === undefined) return { ok: true };
      w.ending = true;
      try {
        await w.w.peer.request("pluginHost.stop", x);
      } finally {
        this.#end(x.pluginId);
      }
      return { ok: true };
    });
    d.handle("pluginHost.invoke", async (x: { callId: string; pluginId: string }) => {
      this.#callOwner.set(x.callId, x.pluginId);
      try {
        return await to(x.pluginId).request("pluginHost.invoke", x);
      } finally {
        this.#callOwner.delete(x.callId);
      }
    });
    for (const m of ["pluginHost.cancel", "pluginHost.feed"]) {
      d.handle(m, (x: { callId: string }) => {
        const owner = this.#callOwner.get(x.callId);
        if (owner !== undefined) this.#workers.get(owner)?.w.peer.notify(m, x);
        return { ok: true };
      });
    }
    d.handle("pluginHost.deliver", (x: { pluginId: string }) => this.#workers.get(x.pluginId)?.w.peer.notify("pluginHost.deliver", x));
    d.handle("pluginHost.mcpOpen", (x: { pluginId: string; channel: string }) => {
      this.#channelOwner.set(x.channel, x.pluginId);
      return to(x.pluginId).request("pluginHost.mcpOpen", x);
    });
    for (const m of ["pluginHost.mcpMessage", "pluginHost.mcpClose"]) {
      d.handle(m, (x: { channel: string }) => {
        const owner = this.#channelOwner.get(x.channel);
        if (owner !== undefined) this.#workers.get(owner)?.w.peer.notify(m, x);
        if (m === "pluginHost.mcpClose") this.#channelOwner.delete(x.channel);
      });
    }
    // A fetch's response body and upload credit, to the worker whose plugin opened it; the body's last message ends it.
    for (const m of ["pluginHost.fetchBody", "pluginHost.fetchSendCredit"]) {
      d.handle(m, (x: { fetchId: string; end?: boolean; error?: unknown }) => {
        const owner = this.#fetchOwner.get(x.fetchId);
        if (owner !== undefined) this.#workers.get(owner)?.w.peer.notify(m, x);
        if (m === "pluginHost.fetchBody" && (x.end === true || x.error !== undefined)) this.#fetchOwner.delete(x.fetchId);
      });
    }
    // A socket's messages and its end, to the worker whose plugin opened it; its end is its last.
    for (const m of ["pluginHost.socketMessage", "pluginHost.socketSent", "pluginHost.socketClosed"]) {
      d.handle(m, (x: { socketId: string }) => {
        const owner = this.#socketOwner.get(x.socketId);
        if (owner !== undefined) this.#workers.get(owner)?.w.peer.notify(m, x);
        if (m === "pluginHost.socketClosed") this.#socketOwner.delete(x.socketId);
      });
    }
    const every = o.heartbeatMs ?? 10_000, clock = o.clock;
    let last = sample(clock);
    const beat = () => {
      const now = sample(clock);
      const resumed = paused(last, now, every);
      last = now;
      this.#heartbeat(now.mono, resumed);
    };
    if (clock) {
      const tick = () => { timer = clock.setTimeout(tick, every); beat(); };
      let timer = clock.setTimeout(tick, every);
      this.#stopHeartbeat = () => clock.clearTimeout(timer);
    } else {
      const timer = setInterval(beat, every);
      (timer as { unref?: () => void }).unref?.();
      this.#stopHeartbeat = () => clearInterval(timer);
    }
    d.onClose(() => this.close());
  }

  close(): void {
    this.#stopHeartbeat();
    for (const id of [...this.#workers.keys()]) this.#end(id);
  }

  #spawn(x: StartParams): void {
    const w = this.#o.spawnWorker(x);
    const entry: { w: WorkerHandle; lastSeen: number; ending?: boolean } = { w, lastSeen: sample(this.#o.clock).mono };
    this.#workers.set(x.pluginId, entry);
    const d = this.#o.daemon;
    const pluginId = x.pluginId;
    // The worker's calls go to the daemon as its plugin's, whatever they say (S3).
    for (const m of ["pluginHost.api", "pluginHost.unwatch"]) {
      w.peer.handle(m, (p: Record<string, unknown>) => d.request(m, { ...p, pluginId }));
    }
    // A plugin's `net.fetch`: its head as its plugin's (S3); an id another worker's fetch holds is refused here (the
    // daemon refuses it too, and enforces every limit: this process runs the plugins' code and is trusted for none).
    w.peer.handle("pluginHost.fetch", async (p: { fetchId: string; url?: unknown; headers?: unknown; body?: unknown }) => {
      // Over a limit, it fails here: forwarded, it could be a line past the link's limit, which ends the link and every
      // plugin of this process with it. (The daemon enforces the same limits itself.)
      const over = typeof p.url === "string" && Array.isArray(p.headers) ? headOverLimit({ url: p.url, headers: p.headers as HeaderPairs, ...(p.body instanceof Uint8Array ? { body: p.body } : {}) }) : "a fetch's head is malformed";
      if (over !== undefined) throw new ContractError("invalid", over);
      const held = this.#fetchOwner.get(p.fetchId);
      if (held !== undefined) throw new ContractError("refused", "a fetch with this id is open");
      this.#fetchOwner.set(p.fetchId, pluginId);
      try {
        const head = (await d.request("pluginHost.fetch", { ...p, pluginId })) as { body?: boolean };
        if (head?.body !== true && this.#fetchOwner.get(p.fetchId) === pluginId) this.#fetchOwner.delete(p.fetchId);
        return head;
      } catch (err) {
        if (this.#fetchOwner.get(p.fetchId) === pluginId) this.#fetchOwner.delete(p.fetchId);
        throw err;
      }
    });
    for (const m of ["pluginHost.fetchSend", "pluginHost.fetchCredit", "pluginHost.fetchCancel"]) {
      w.peer.handle(m, (p: { fetchId: string }) => {
        if (this.#fetchOwner.get(p.fetchId) !== pluginId) return;
        d.notify(m, { ...p, pluginId });
        if (m === "pluginHost.fetchCancel") this.#fetchOwner.delete(p.fetchId);
      });
    }
    // A plugin's `net.socket`, held to its worker as its fetches are.
    w.peer.handle("pluginHost.socketOpen", async (p: { socketId: string; url?: unknown; headers?: unknown }) => {
      const over = typeof p.url === "string" && Array.isArray(p.headers) ? headOverLimit({ url: p.url, headers: p.headers as HeaderPairs }, "socket") : "a socket's head is malformed";
      if (over !== undefined) throw new ContractError("invalid", over);
      if (this.#socketOwner.has(p.socketId)) throw new ContractError("refused", "a socket with this id is open");
      this.#socketOwner.set(p.socketId, pluginId);
      try {
        return await d.request("pluginHost.socketOpen", { ...p, pluginId });
      } catch (err) {
        if (this.#socketOwner.get(p.socketId) === pluginId) this.#socketOwner.delete(p.socketId);
        throw err;
      }
    });
    for (const m of ["pluginHost.socketSend", "pluginHost.socketRead", "pluginHost.socketClose"]) {
      w.peer.handle(m, (p: { socketId: string }) => {
        if (this.#socketOwner.get(p.socketId) === pluginId) d.notify(m, { ...p, pluginId });
      });
    }
    // A stream's chunk only for a call made to this worker's plugin (#322's review): never another plugin's call id.
    w.peer.handle("pluginHost.chunk", (p: { callId?: unknown }) => {
      if (typeof p?.callId === "string" && this.#callOwner.get(p.callId) === pluginId) d.notify("pluginHost.chunk", p);
    });
    for (const m of ["pluginHost.mcpMessage", "pluginHost.mcpClose"]) {
      w.peer.handle(m, (p: { channel: string }) => {
        if (this.#channelOwner.get(p.channel) === pluginId) d.notify(m, p);
      });
    }
    w.peer.handle("log", (p: { line: string }) => d.notify("pluginHost.log", { pluginId, lines: [String(p.line).slice(0, 4000)] }));
    w.onExit((reason) => {
      if (this.#workers.get(pluginId)?.w !== w) return;
      const ending = entry.ending === true;
      this.#end(pluginId);
      if (!ending) d.notify("pluginHost.state", { pluginId, state: "crashed", reason: reason.slice(0, 2000) });
    });
  }

  #end(pluginId: string): void {
    const e = this.#workers.get(pluginId);
    if (e === undefined) return;
    this.#workers.delete(pluginId);
    for (const [c, owner] of this.#callOwner) if (owner === pluginId) this.#callOwner.delete(c);
    for (const [c, owner] of this.#channelOwner) if (owner === pluginId) this.#channelOwner.delete(c);
    // Its sockets close with it.
    for (const [s, owner] of this.#socketOwner) {
      if (owner !== pluginId) continue;
      this.#socketOwner.delete(s);
      this.#o.daemon.notify("pluginHost.socketClose", { pluginId, socketId: s });
    }
    // Its fetches end with it: the daemon aborts each upstream.
    for (const [f, owner] of this.#fetchOwner) {
      if (owner !== pluginId) continue;
      this.#fetchOwner.delete(f);
      this.#o.daemon.notify("pluginHost.fetchCancel", { pluginId, fetchId: f });
    }
    e.w.peer.close();
    e.w.terminate();
  }

  #heartbeat(now: number, resumed: boolean): void {
    for (const [pluginId, e] of this.#workers) {
      // Start a fresh response window for every worker before judging silence.
      if (resumed) e.lastSeen = now;
      if (now - e.lastSeen > HEARTBEAT_TIMEOUT_MS) {
        this.#end(pluginId);
        this.#o.daemon.notify("pluginHost.state", { pluginId, state: "heartbeat-missed", reason: `no answer to the heartbeat for ${Math.round(HEARTBEAT_TIMEOUT_MS / 1000)} seconds` });
        continue;
      }
      void e.w.peer.request("ping", null).then(() => void (e.lastSeen = sample(this.#o.clock).mono), () => {});
    }
  }
}

/** A Bun worker for one plugin, running `worker-main.ts`. */
export function bunWorker(computer: string, entry = new URL("./worker-main.ts", import.meta.url).href, checks: readonly RunFileCheck[] = []): (x: StartParams) => WorkerHandle {
  return (x) => {
    // The worker bundle, the guard it preloads and the bunfig hold what MOSS wrote, checked before EACH worker: a
    // plugin's worker could have rewritten them since the last (#312's review, S1). A refusal fails this start only.
    checkRunFiles(checks, `plugin ${x.pluginId}'s worker`);
    // `mossPluginRoot`: the folder the load guard pins this worker to (a host thread's guard requires it, and drops
    // it before the worker starts); never another plugin's.
    const worker = new Worker(entry, { workerData: { computer }, mossPluginRoot: x.root ?? x.folder } as WorkerOptions);
    const exits: ((reason: string) => void)[] = [];
    worker.addEventListener("error", (e) => {
      for (const fn of exits) fn(`the worker failed: ${(e as ErrorEvent).message ?? "an error"}`);
    });
    worker.addEventListener("close", () => {
      for (const fn of exits) fn("the worker exited");
    });
    return {
      peer: portPeer(worker as unknown as Parameters<typeof portPeer>[0]),
      terminate: () => worker.terminate(),
      onExit: (fn) => void exits.push(fn),
    };
  };
}
