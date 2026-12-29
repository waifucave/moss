// One MOSS call from a short-lived client (the CLI's `autostart disable --stop`, `remove`): connect,
// say hello at protocol version 1 with a role and its token, make one request, close. Works over the
// Unix socket and the Windows pipe alike.
import { ConnWriter, MOSS_PROTOCOL_VERSION, NDJSON_MAX_LINE_BYTES, encodeLine, LineDecoder, METHODS, type MossRole, type WritableSocket } from "@waifucave/moss-protocol";
import { engineEndpoint } from "@waifucave/moss-protocol/rendezvous";

/** What one request may hold while the socket takes it. A socket takes only part of a long line at once; the rest waits here for its drain. Above the engine's own limit for a line, so
 *  that limit is the one that answers. */
export const REQUEST_CAP_BYTES = 16 * 1024 * 1024;

/** The engine drops a connection that sends a longer line, without a word: said here, before it is sent. */
export const REQUEST_TOO_LONG = `That is too long for MOSS: a request can have ${NDJSON_MAX_LINE_BYTES / 1024 / 1024} MB at most`;

/** A request as its line; one the engine would drop the connection for is refused. */
export function requestLine(request: unknown): Uint8Array {
  const line = encodeLine(request);
  if (line.length - 1 > NDJSON_MAX_LINE_BYTES) throw new Error(REQUEST_TOO_LONG);
  return line;
}

/** `greeted`: what the engine answered the hello with (its version among it). */
export async function mossCall(
  endpoint: string,
  hello: { role: MossRole; token: string; clientName: string },
  method: string, params: unknown, timeoutMs = 5_000, greeted?: (hello: unknown) => void,
): Promise<unknown> {
  const decoder = new LineDecoder();
  const pending = new Map<number, { ok(v: unknown): void; fail(e: Error): void }>();
  let writer: ConnWriter | undefined;
  let late = false;
  const over = () => { for (const p of pending.values()) p.fail(new Error(late ? "MOSS did not answer in time" : "MOSS closed the connection")); pending.clear(); };
  const socket = await Bun.connect({ unix: await engineEndpoint(endpoint, { timeoutMs: Math.min(timeoutMs, 5_000) }), socket: {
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
    close() { over(); },
  } });
  writer = new ConnWriter(socket as unknown as WritableSocket, REQUEST_CAP_BYTES, over);
  let next = 1;
  const request = (m: string, p: unknown) => new Promise<unknown>((ok, fail) => {
    const id = next++, line = requestLine({ jsonrpc: "2.0", id, method: m, params: p });
    pending.set(id, { ok, fail });
    writer!.enqueue(line);
  });
  const timer = setTimeout(() => { late = true; socket.end(); }, timeoutMs);
  try {
    const hi = await request(METHODS.hello, { protocolVersion: MOSS_PROTOCOL_VERSION, ...hello });
    greeted?.(hi);
    return await request(method, params);
  } finally {
    clearTimeout(timer);
    socket.end();
  }
}
