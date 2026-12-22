import { engineEndpoint } from "@waifucave/moss-protocol/rendezvous";
import type { DeviceConn } from "./device-cli";

/** The held connection over the daemon's socket (or the Windows pipe), said hello as the CLI with this run's token. */
export async function openCliConnection(endpoint: string, token: string, clientName: string, onClose?: () => void): Promise<DeviceConn> {
  const { MOSS_PROTOCOL_VERSION, encodeLine, LineDecoder, METHODS } = await import("@waifucave/moss-protocol");
  const decoder = new LineDecoder();
  const pending = new Map<number, { ok(v: unknown): void; fail(e: Error): void }>();
  const listeners: ((ev: Record<string, unknown>) => void)[] = [];
  let closed = false;
  const socket = await Bun.connect({ unix: await engineEndpoint(endpoint), socket: {
    data(s, chunk) {
      for (const line of decoder.push(chunk)) {
        const m = JSON.parse(line) as { id?: unknown; method?: string; params?: Record<string, unknown>; result?: unknown; error?: { code: number; message: string } };
        // A request from the daemon (its ping): answered, so the connection stays.
        if (typeof m.method === "string" && m.id !== undefined) { s.write(encodeLine({ jsonrpc: "2.0", id: m.id, result: {} })); continue; }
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
    close() { closed = true; onClose?.(); for (const p of pending.values()) p.fail(new Error("MOSS closed the connection")); pending.clear(); },
  } });
  let next = 1;
  const request = <T>(method: string, params?: unknown) => new Promise<T>((ok, fail) => {
    if (closed) return fail(new Error("MOSS closed the connection"));
    const id = next++;
    const timer = setTimeout(() => {
      pending.delete(id);
      fail(new Error("MOSS did not answer in time"));
    }, 30_000);
    pending.set(id, { ok(v) { clearTimeout(timer); ok(v as T); }, fail(e) { clearTimeout(timer); fail(e); } });
    socket.write(encodeLine({ jsonrpc: "2.0", id, method, params }));
  });
  try { await request(METHODS.hello, { protocolVersion: MOSS_PROTOCOL_VERSION, role: "cli", token, clientName, features: [] }); }
  catch (err) { socket.end(); throw err; }
  return { request, onEvent: (fn) => { listeners.push(fn); }, close: () => socket.end() };
}
