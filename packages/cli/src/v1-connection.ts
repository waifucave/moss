import { heardHello, LOST, NO_ANSWER } from "./command-failure";
import { REQUEST_CAP_BYTES, requestLine } from "@waifucave/moss-core";
import type { WritableSocket } from "@waifucave/moss-protocol";
import { engineEndpoint } from "@waifucave/moss-protocol/rendezvous";
import type { DeviceConn } from "./device-cli";

/** The held connection over the daemon's socket (or the Windows pipe), said hello as the CLI with this run's token. */
export async function openCliConnection(endpoint: string, token: string, clientName: string, onClose?: () => void): Promise<DeviceConn> {
  const { ConnWriter, MOSS_PROTOCOL_VERSION, encodeLine, LineDecoder, METHODS } = await import("@waifucave/moss-protocol");
  const decoder = new LineDecoder();
  const pending = new Map<number, { ok(v: unknown): void; fail(e: Error): void }>();
  const listeners: ((ev: Record<string, unknown>) => void)[] = [];
  let closed = false;
  const disconnected = Promise.withResolvers<void>();
  const over = () => { closed = true; disconnected.resolve(); for (const p of pending.values()) p.fail(new Error(LOST)); pending.clear(); };
  let writer: InstanceType<typeof ConnWriter> | undefined;
  const socket = await Bun.connect({ unix: await engineEndpoint(endpoint), socket: {
    data(_s, chunk) {
      for (const line of decoder.push(chunk)) {
        const m = JSON.parse(line) as { id?: unknown; method?: string; params?: Record<string, unknown>; result?: unknown; error?: { code: number; message: string } };
        // A request from the daemon (its ping): answered, so the connection stays.
        if (typeof m.method === "string" && m.id !== undefined) { writer?.enqueue(encodeLine({ jsonrpc: "2.0", id: m.id, result: {} })); continue; }
        if (typeof m.method === "string") {
          const ev = (m.params?.["event"] ?? m.params) as Record<string, unknown> | undefined;
          if (ev !== undefined) for (const l of listeners) l(ev);
          continue;
        }
        const p = typeof m.id === "number" ? pending.get(m.id) : undefined;
        if (!p) continue;
        pending.delete(m.id as number);
        if (m.error) p.fail(Object.assign(new Error(m.error.message), { code: m.error.code })); else p.ok(m.result);
      }
    },
    drain() { writer?.onDrain(); },
    close() { closed = true; onClose?.(); over(); },
  } });
  // A socket takes only part of a long line at once: the writer keeps the rest for its drain.
  writer = new ConnWriter(socket as unknown as WritableSocket, REQUEST_CAP_BYTES, over);
  let next = 1;
  const request = <T>(method: string, params?: unknown) => new Promise<T>((ok, fail) => {
    if (closed) return fail(new Error(LOST));
    const id = next++, line = requestLine({ jsonrpc: "2.0", id, method, params });
    const timer = setTimeout(() => {
      pending.delete(id);
      fail(new Error(NO_ANSWER));
    }, 30_000);
    pending.set(id, { ok(v) { clearTimeout(timer); ok(v as T); }, fail(e) { clearTimeout(timer); fail(e); } });
    writer!.enqueue(line);
  });
  try { heardHello(await request(METHODS.hello, { protocolVersion: MOSS_PROTOCOL_VERSION, role: "cli", token, clientName, features: [] })); }
  catch (err) { socket.end(); throw err; }
  return { request, disconnected: disconnected.promise, onEvent: (fn) => { listeners.push(fn); }, close: () => socket.end() };
}
