// One MOSS call from a short-lived client (the CLI's `autostart disable --stop`, `remove`): connect,
// say hello at protocol version 1 with a role and its token, make one request, close. Works over the
// Unix socket and the Windows pipe alike.
import { ConnWriter, MOSS_PROTOCOL_VERSION, encodeLine, LineDecoder, METHODS, type MossRole, type WritableSocket } from "@waifucave/moss-protocol";
import { engineEndpoint } from "@waifucave/moss-protocol/rendezvous";

/** What one request may hold while the socket takes it. A socket takes only part of a long line at once; the rest waits here for its drain. Above the engine's own limit for a line, so
 *  that limit is the one that answers. */
export const REQUEST_CAP_BYTES = 16 * 1024 * 1024;

export async function mossCall(
  endpoint: string,
  hello: { role: MossRole; token: string; clientName: string },
  method: string, params: unknown, timeoutMs = 5_000,
): Promise<unknown> {
  const decoder = new LineDecoder();
  const pending = new Map<number, { ok(v: unknown): void; fail(e: Error): void }>();
  let writer: ConnWriter | undefined;
  let late = false;
  const socket = await Bun.connect({ unix: await engineEndpoint(endpoint), socket: {
    data(_s, chunk) {
      for (const line of decoder.push(chunk)) {
        const m = JSON.parse(line) as { id?: unknown; result?: unknown; error?: { code: number; message: string } };
        const p = typeof m.id === "number" ? pending.get(m.id) : undefined;
        if (!p) continue;
        pending.delete(m.id as number);
        if (m.error) p.fail(Object.assign(new Error(m.error.message), { code: m.error.code })); else p.ok(m.result);
      }
    },
    drain() { writer?.onDrain(); },
    close() { for (const p of pending.values()) p.fail(new Error(late ? "MOSS did not answer in time" : "the daemon closed the connection")); pending.clear(); },
  } });
  writer = new ConnWriter(socket as unknown as WritableSocket, REQUEST_CAP_BYTES);
  let next = 1;
  const request = (m: string, p: unknown) => new Promise<unknown>((ok, fail) => {
    const id = next++;
    pending.set(id, { ok, fail });
    writer!.enqueue(encodeLine({ jsonrpc: "2.0", id, method: m, params: p }));
  });
  const timer = setTimeout(() => { late = true; socket.end(); }, timeoutMs);
  try {
    await request(METHODS.hello, { protocolVersion: MOSS_PROTOCOL_VERSION, ...hello });
    return await request(method, params);
  } finally {
    clearTimeout(timer);
    socket.end();
  }
}
