// The app's view reaches `ScreenRemote` over the engine's core streams (`streams/hub.ts`), the general byte-stream
// mechanism a plugin's channel uses, never a second carrier: one stream each way, the engine its own end of both
// (`openFromEngine` for the downlink, `openIntoEngine` for the uplink, as a live picture's frames are). The view's two
// watches (`downlink`, `uplink`) name the session; when both are there, the pair is `ScreenRemote.attach`ed as one duplex.
//
// What stands between this and a view in the app is only the plugin API: a component reaches the hub through
// `plugin.layer.watch` and its SDK catalog (`@waifucave/moss-plugin-sdk` API_CALLS), where `screen.downlink` and
// `screen.uplink` would be two watch members served by `ports.downlink` and `ports.uplink`.
import { STREAM_CHUNK_MAX } from "@waifucave/moss-plugin-sdk/streams";
import { encodeStreamFrame } from "../browser/stream";
import type { HostProcess } from "@waifucave/moss-protocol";
import type { LinkStream } from "../contracts/link-transport";
import { ContractError, type Unsubscribe } from "../contracts/common";
import { ENGINE, type EngineStreamOffer, type StreamEvent, type StreamHub } from "../streams/hub";
import type { ScreenRemote } from "./remote";

type Who = { pluginId: string; side: HostProcess | "ui" };

interface Half {
  id: string;
  stop: Unsubscribe;
}

interface Pending {
  down?: Half;
  up?: Half;
  /** What the uplink's reader got before the duplex existed. */
  early: Uint8Array[];
  dataFns: Set<(b: Uint8Array) => void>;
  endFns: Set<(e?: Error) => void>;
  ended: boolean;
  writes: Promise<void>;
  finished: boolean;
  /** The viewer (plugin id, or `@window:<connection>`) of the first half opened: the other half is the same viewer's. */
  viewer?: string;
}

export class RemoteHubPorts {
  private readonly sessions = new Map<string, Pending>();

  constructor(private readonly o: { hub: StreamHub; remote: ScreenRemote }) {
    // A session that ends before its view attached both halves (its attach wait ran out, B stopped it) ends the half that is open,
    // told with an `ended` frame, and leaves nothing of its own behind.
    this.offEnded = o.remote.onEnded((session) => this.sessionEnded(session));
  }

  private readonly offEnded: Unsubscribe;

  /** The ports are torn down (the offer withdrawn): they stop hearing the sessions end. */
  dispose(): void {
    this.offEnded();
  }

  private sessionEnded(session: string): void {
    const p = this.sessions.get(session);
    if (p === undefined || p.finished) return;
    p.finished = true;
    this.sessions.delete(session);
    const hub = this.o.hub;
    if (p.down !== undefined) {
      const id = p.down.id;
      const ended = encodeStreamFrame({ kind: "ended", reason: "stopped", message: "the screen session ended" });
      p.writes = p.writes.then(async () => {
        try {
          await hub.write(id, ENGINE, ended);
          hub.end(id, ENGINE);
        } catch {
          // the stream is over already
        }
      });
    }
    if (p.up !== undefined) {
      try { hub.cancel(p.up.id, ENGINE, "the screen session ended"); } catch { /* over */ }
    }
    p.ended = true;
    for (const fn of [...p.endFns]) fn(undefined);
    p.endFns.clear();
  }

  /** Who may open a session's streams: the app window that started it (a window is `@window:<its connection>`), or a plugin component
   *  of that window that shows the session's `viewer` token (and is the plugin the window named, when it named one); and, once one half
   *  is open, the same viewer for the other half. A wrong token reads as an unknown session: no other window or plugin learns that an
   *  id exists, opens it or takes it over. */
  private check(who: Who, session: string, token: string | undefined, p: Pending): void {
    const secret = this.o.remote.viewerOf(session);
    const owner = this.o.remote.ownerOf(session);
    if (secret === undefined || owner === undefined) throw new ContractError("not_found", "no such screen session");
    if (who.pluginId.startsWith("@window:")) {
      if (`@window:${owner}` !== who.pluginId) throw new ContractError("refused", "this screen session is another window's");
    } else if (token === undefined || token !== secret.token || (secret.plugin !== undefined && secret.plugin !== who.pluginId)) {
      throw new ContractError("not_found", "no such screen session");
    }
    if (p.viewer !== undefined && p.viewer !== who.pluginId) throw new ContractError("refused", "this screen session's other stream is open for another viewer");
  }

  private vet(who: Who, session: string, token: string | undefined, p: Pending): void {
    try {
      this.check(who, session, token, p);
    } catch (e) {
      // A refused open leaves nothing behind for a session that has no half open.
      if (p.down === undefined && p.up === undefined) this.sessions.delete(session);
      throw e;
    }
  }

  /** The view's reader of the session's frames: the engine writes to it. Returns the watch's stop. */
  downlink(who: Who, rest: string, listener: (event: StreamEvent) => void): Unsubscribe {
    const [session = "", token] = rest.split("/");
    const p = this.pending(session);
    this.vet(who, session, token, p);
    if (p.down !== undefined) throw new ContractError("conflict", "this screen session's downlink is already open");
    const half = this.o.hub.openFromEngine({ ...who, listener: (e) => {
      listener(e);
      if (e.type === "aborted") this.over(session, p, new Error(e.reason));
    } }, `screen.remote/${session}`);
    p.viewer ??= who.pluginId;
    p.down = half;
    this.maybeAttach(session, p);
    return () => {
      half.stop();
      this.over(session, p, undefined);
    };
  }

  /** The view's writer of the session's uplink (acks and inputs): the engine reads it. Returns the watch's stop. */
  uplink(who: Who, rest: string, listener: (event: StreamEvent) => void): Unsubscribe {
    const [session = "", token] = rest.split("/");
    const p = this.pending(session);
    this.vet(who, session, token, p);
    if (p.up !== undefined) throw new ContractError("conflict", "this screen session's uplink is already open");
    const half = this.o.hub.openIntoEngine({ ...who, listener }, `screen.remote/${session}/up`, (e) => {
      if (e.type === "chunk") {
        // The engine has the bytes: the writer's window opens again.
        try { this.o.hub.ack(e.id, ENGINE, e.data.length); } catch { /* the stream is over */ }
        if (p.finished) return;
        if (p.dataFns.size === 0) p.early.push(e.data);
        else for (const fn of [...p.dataFns]) fn(e.data);
      } else if (e.type === "end") this.over(session, p, undefined);
      else if (e.type === "aborted") this.over(session, p, new Error(e.reason));
    });
    p.viewer ??= who.pluginId;
    p.up = half;
    this.maybeAttach(session, p);
    return () => {
      half.stop();
      this.over(session, p, undefined);
    };
  }

  private pending(session: string): Pending {
    let p = this.sessions.get(session);
    if (p === undefined) {
      p = { early: [], dataFns: new Set(), endFns: new Set(), ended: false, writes: Promise.resolve(), finished: false };
      this.sessions.set(session, p);
    }
    return p;
  }

  private maybeAttach(session: string, p: Pending): void {
    if (p.down === undefined || p.up === undefined) return;
    const down = p.down;
    const hub = this.o.hub;
    const duplex: LinkStream = {
      id: down.id,
      label: "screen.remote",
      priority: "screenshots",
      write: (chunk) => {
        // Pieces of at most a stream's chunk, one write at a time, in order; resolves once the hub has taken them all.
        const run = p.writes.then(async () => {
          if (p.finished) throw new Error("the view's streams are over");
          for (let at = 0; at < chunk.length; at += STREAM_CHUNK_MAX) await hub.write(down.id, ENGINE, chunk.slice(at, at + STREAM_CHUNK_MAX));
        });
        p.writes = run.catch(() => undefined);
        return run;
      },
      end: () => {
        p.writes = p.writes.then(() => {
          try { hub.end(down.id, ENGINE); } catch { /* already over */ }
        });
        this.over(session, p, undefined, false);
      },
      abort: (reason) => {
        try { hub.cancel(down.id, ENGINE, reason); } catch { /* already over */ }
        this.over(session, p, new Error(reason ?? "aborted"), false);
      },
      onData: (fn) => {
        p.dataFns.add(fn);
        for (const b of p.early.splice(0)) fn(b);
        return () => p.dataFns.delete(fn);
      },
      onEnd: (fn) => {
        if (p.ended) {
          queueMicrotask(() => fn(undefined));
          return () => {};
        }
        p.endFns.add(fn);
        return () => p.endFns.delete(fn);
      },
    };
    try {
      this.o.remote.attach(session, duplex);
    } catch {
      this.over(session, p, new Error("no such screen session"));
    }
  }

  /** The view's streams are over: the duplex's end is told once, and the other half is let go. */
  private over(session: string, p: Pending, error: Error | undefined, tell = true): void {
    if (p.finished) return;
    p.finished = true;
    this.sessions.delete(session);
    if (p.down !== undefined && error !== undefined) {
      try { this.o.hub.cancel(p.down.id, ENGINE, error.message); } catch { /* over */ }
    }
    // The engine reads the uplink: when the session is over it stops reading, whatever the end.
    if (p.up !== undefined) {
      try { this.o.hub.cancel(p.up.id, ENGINE, error?.message ?? "the screen session ended"); } catch { /* over */ }
    }
    p.ended = true;
    if (tell) for (const fn of [...p.endFns]) fn(error);
    p.endFns.clear();
  }
}

/** What the engine offers on the hub for a viewer: the names `screen.remote/<session>`, `from` (B's frames, the viewer reads) and
 *  `into` (the viewer's acks and inputs, the engine reads). A plugin holds the capability `screen.remote` to open one. */
export function screenStreamOffer(ports: RemoteHubPorts): EngineStreamOffer {
  return {
    prefix: "screen.remote/",
    capability: "screen.remote",
    from: (who, session, listener) => ports.downlink(who, session, listener),
    into: (who, session, listener) => ports.uplink(who, session, listener),
  };
}
