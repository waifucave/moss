// The app window's door to the engine's named streams (protocol `screen.ts`, "The app window's door"): `stream.open`, `stream.write`,
// `stream.ack`, `stream.end`, `stream.cancel`, and the `stream.event` notifications that carry what the engine writes. The window is
// the person's own connection, so an offer's capability (a plugin's gate) doesn't apply; the hub's flow control does: a reading window
// acknowledges, a writing window's write is answered when the hub has room. Each window is its own endpoint (`@window:<conn>`), so
// one window can't touch another's streams, and a window's closing ends the streams it opened.
import { STREAM_EVENT_NOTIFICATION, ERR } from "@waifucave/moss-protocol";
import { ContractError } from "../contracts/common";
import { MossRpcError, type MossConn, type MossHandler } from "../ipc/moss";
import type { StreamEvent, StreamHub } from "./hub";

const b64 = (b: Uint8Array): string => Buffer.from(b.buffer, b.byteOffset, b.byteLength).toString("base64");

export function streamWindowHandlers(o: { hub: StreamHub }): Record<string, MossHandler> {
  const who = (conn: MossConn) => ({ pluginId: `@window:${conn.connId}`, side: "ui" as const });
  /** The hub's id for a stream, and which end the window is. */
  const own = (conn: MossConn, id: string): "reader" | "writer" => {
    const kind = conn.follows.has(`stream:r:${id}`) ? "reader" : conn.follows.has(`stream:w:${id}`) ? "writer" : undefined;
    if (kind === undefined) throw new MossRpcError(ERR.NOT_FOUND, "no such stream of this window's");
    return kind;
  };
  const wrap = async <T>(work: () => Promise<T> | T): Promise<T> => {
    try {
      return await work();
    } catch (e) {
      if (e instanceof ContractError) throw new MossRpcError(e.code === "not_found" ? ERR.NOT_FOUND : ERR.INVALID_REQUEST, e.message, { code: e.code });
      throw e;
    }
  };
  return {
    "stream.open": (conn, raw) => wrap(() => {
      const p = raw as { name: string; dir: "from" | "into" };
      const found = o.hub.offerFor(p.name);
      if (found === undefined) throw new ContractError("not_found", `no stream named "${p.name}" is offered`);
      const open = p.dir === "from" ? found.offer.from : found.offer.into;
      if (open === undefined) throw new ContractError("not_found", `the stream "${p.name}" isn't offered ${p.dir === "from" ? "to read" : "to write"}`);
      let id: string | undefined;
      // Events wait until the reply that names the stream has gone out (a later turn of the event loop), so a window never hears a
      // `stream.event` for an id it hasn't been given.
      let ready = false;
      const held: StreamEvent[] = [];
      setImmediate(() => {
        ready = true;
        for (const e of held.splice(0)) listener(e);
      });
      const listener = (e: StreamEvent): void => {
        if (!ready) {
          if (e.type === "chunk" || e.type === "end" || e.type === "aborted") held.push(e);
          else if (id === undefined && (e.type === "opened" || e.type === "open")) id = e.id;
          return;
        }
        if ((e.type === "opened" || e.type === "open") && id === undefined) id = e.id;
        if (id === undefined) return;
        if (e.type === "chunk") conn.notify(STREAM_EVENT_NOTIFICATION, { stream: id, type: "chunk", data: b64(e.data) });
        else if (e.type === "end") {
          conn.notify(STREAM_EVENT_NOTIFICATION, { stream: id, type: "end" });
          conn.follows.delete(`stream:r:${id}`);
        } else if (e.type === "aborted") {
          conn.notify(STREAM_EVENT_NOTIFICATION, { stream: id, type: "aborted", reason: e.reason });
          conn.follows.delete(`stream:r:${id}`);
          conn.follows.delete(`stream:w:${id}`);
        }
      };
      const stop = open.call(found.offer, who(conn), found.rest, listener);
      if (id === undefined) {
        stop();
        throw new ContractError("failed", "the stream didn't open");
      }
      conn.follows.set(p.dir === "from" ? `stream:r:${id}` : `stream:w:${id}`, stop);
      return { stream: id };
    }),
    "stream.write": (conn, raw) => wrap(async () => {
      const p = raw as { stream: string; data: string };
      if (own(conn, p.stream) !== "writer") throw new ContractError("refused", "this window reads that stream, it doesn't write it");
      const bytes = new Uint8Array(Buffer.from(p.data, "base64"));
      await o.hub.write(p.stream, who(conn), bytes);
      return { ok: true as const };
    }),
    "stream.ack": (conn, raw) => wrap(() => {
      const p = raw as { stream: string; bytes: number };
      if (own(conn, p.stream) !== "reader") throw new ContractError("refused", "this window writes that stream, it doesn't read it");
      o.hub.ack(p.stream, who(conn), p.bytes);
      return { ok: true as const };
    }),
    "stream.end": (conn, raw) => wrap(() => {
      const p = raw as { stream: string };
      if (own(conn, p.stream) !== "writer") throw new ContractError("refused", "this window reads that stream, it doesn't write it");
      o.hub.end(p.stream, who(conn));
      return { ok: true as const };
    }),
    "stream.cancel": (conn, raw) => wrap(() => {
      const p = raw as { stream: string; reason?: string };
      const kind = own(conn, p.stream);
      o.hub.cancel(p.stream, who(conn), p.reason);
      const stop = conn.follows.get(kind === "reader" ? `stream:r:${p.stream}` : `stream:w:${p.stream}`);
      conn.follows.delete(`stream:r:${p.stream}`);
      conn.follows.delete(`stream:w:${p.stream}`);
      stop?.();
      return { ok: true as const };
    }),
  };
}
