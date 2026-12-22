// Test support: two computers on the in-memory wire where one can be killed and started again, for rows about what the
// other side sees when a computer's engine goes and comes back before the other side has noticed it gone.
//
// `killable` stands for a process that died without a word: from `kill()` on, nothing it writes reaches the peer, nothing
// the peer writes reaches it, and it closes nothing the peer could hear. The in-memory network has no such cut of its own
// (`partition` is heard by both ends, `mute` holds back the new process's traffic too, and closing an endpoint tells the
// peer), so the old process is a wrapper around the endpoint and the new process takes the endpoint over as it is.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LinkView } from "@waifucave/moss-protocol";
import type { Clock } from "../../contracts/clock";
import type { Unsubscribe } from "../../contracts/common";
import { FileDeviceRegistry } from "../../devices/registry";
import type { DeviceKey } from "../../identity/device-key";
import { MemoryNetwork, type MemoryEndpoint } from "../memory-wire";
import { makeDeviceKey, recordFor } from "../testing";
import { MossLinkTransport, type LinkTransportOptions } from "../transport";
import { type DialOptions, type DialTarget, type WireConn, type WireEndpoint, WireOffline, type WireStream } from "../wire";

export interface KillableEndpoint extends WireEndpoint {
  /** The process behind this endpoint is gone: its connections go silent, and nothing it does is heard. */
  kill(): void;
  readonly dead: boolean;
}

export function killable(inner: WireEndpoint): KillableEndpoint {
  let dead = false;
  const stream = (ws: WireStream): WireStream => ({
    priority: ws.priority,
    write: (chunk) => (dead ? Promise.resolve() : ws.write(chunk)),
    finish: () => { if (!dead) ws.finish(); },
    reset: (code) => { if (!dead) ws.reset(code); },
    onData: (fn) => ws.onData((chunk) => (dead ? undefined : fn(chunk))),
    onFin: (fn) => ws.onFin(() => { if (!dead) fn(); }),
    onReset: (fn) => ws.onReset((code) => { if (!dead) fn(code); }),
    ...(ws.setWindow === undefined ? {} : { setWindow: (bytes: number) => ws.setWindow!(bytes) }),
  });
  // A stream opened by a dead process: its writes are taken and go nowhere.
  const nowhere = (priority: number): WireStream => ({
    priority, write: () => Promise.resolve(), finish: () => undefined, reset: () => undefined,
    onData: () => () => undefined, onFin: () => () => undefined, onReset: () => () => undefined,
  });
  const conn = (c: WireConn): WireConn => ({
    id: c.id, peerKey: c.peerKey, alpn: c.alpn, outbound: c.outbound, closed: c.closed,
    path: () => c.path(),
    onPath: (fn) => c.onPath(fn),
    openStream: (priority, opts) => (dead ? nowhere(priority) : stream(c.openStream(priority, opts))),
    onStream: (fn) => c.onStream((ws) => { if (!dead) fn(stream(ws)); }),
    close: (code, reason) => { if (!dead) c.close(code, reason); },
  });
  return {
    publicKey: inner.publicKey,
    get dead() { return dead; },
    kill() { dead = true; },
    dial: async (target: DialTarget, opts: DialOptions) => {
      if (dead) throw new WireOffline("this process is gone");
      return conn(await inner.dial(target, opts));
    },
    onIncoming: (alpn, fn): Unsubscribe => inner.onIncoming(alpn, (c) => fn(conn(c))),
    networkChanged: () => { if (!dead) inner.networkChanged(); },
    // A dead process closes nothing; the endpoint it shared is closed by whoever owns it now.
    close: () => (dead ? Promise.resolve() : inner.close()),
  };
}

export interface RestartableComputer {
  key: DeviceKey;
  id: string;
  registry: FileDeviceRegistry;
  /** The transport of the process that is running now. */
  readonly transport: MossLinkTransport;
  /** The running process dies without a word; no other one starts. */
  kill(): void;
  /** The running process dies without a word and a new one starts on the same key, home and endpoint; `opts` are the new
   *  transport's own options (`startMark: null` plays a build that sends no mark). */
  restart(opts?: Partial<LinkTransportOptions>): MossLinkTransport;
}

export interface KillPair {
  net: MemoryNetwork;
  /** The computer that stays up and watches. */
  observer: { key: DeviceKey; id: string; registry: FileDeviceRegistry; transport: MossLinkTransport };
  /** The computer that is killed and started again. */
  other: RestartableComputer;
  /** What the observer's transport said of its link to `other`, in order. */
  views: LinkView[];
  close(): Promise<void>;
}

/** Two paired computers on one memory network, `observer` and `other`; `other` can be killed and started again. */
export async function killPair(clock: Clock, o: { observer?: Partial<LinkTransportOptions>; other?: Partial<LinkTransportOptions> } = {}): Promise<KillPair> {
  const net = new MemoryNetwork();
  const ko = await makeDeviceKey();
  const kx = await makeDeviceKey();
  const open = (k: DeviceKey, name: string) => FileDeviceRegistry.open({ home: mkdtempSync(join(tmpdir(), "moss-h-restart-")), key: k, clock, self: { name } });
  const ro = await open(ko, "observer");
  const rx = await open(kx, "other");
  await ro.add(recordFor(kx, "other"), { via: "terminal" });
  await rx.add(recordFor(ko, "observer"), { via: "terminal" });
  const keys = new Map([[ko.id, ko.publicKey], [kx.id, kx.publicKey]]);
  const directory = { target: (id: string): DialTarget | undefined => { const k = keys.get(id); return k ? { key: k, relay: "https://relay.test/" } : undefined; } };
  const observer = new MossLinkTransport({ self: ko.id, wire: net.endpoint(ko.publicKey), registry: ro, directory, clock, ...o.observer });
  const inner: MemoryEndpoint = net.endpoint(kx.publicKey);
  let wire = killable(inner);
  let current = new MossLinkTransport({ self: kx.id, wire, registry: rx, directory, clock, ...o.other });
  const everyone = [observer, current];
  const views: LinkView[] = [];
  observer.watch((v) => { if (v.peer === kx.id) views.push(v); });
  const other: RestartableComputer = {
    key: kx, id: kx.id, registry: rx,
    get transport() { return current; },
    kill() { wire.kill(); },
    restart(opts = {}) {
      wire.kill();
      wire = killable(inner);
      current = new MossLinkTransport({ self: kx.id, wire, registry: rx, directory, clock, ...o.other, ...opts });
      everyone.push(current);
      return current;
    },
  };
  return {
    net, observer: { key: ko, id: ko.id, registry: ro, transport: observer }, other, views,
    async close() {
      for (const t of everyone) await t.close();
    },
  };
}
