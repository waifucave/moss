// A stand-in exec-server on loopback (Codex's public exec-server protocol: JSON-RPC, one message per websocket
// message; `initialize`, `initialized`, then process and filesystem calls). It logs every call's method.
//   deny:    answers `initialize` and `environment/info` far enough, refuses every other request. Whatever still works
//            in Codex then did not need the environment.
//   forward: relays both ways, verbatim, to a real `codex exec-server` listening elsewhere, logging what passes.
// Measurement only. A log line carries a time, a direction, a method and an id; for `process/start` the command's
// first word (the runner is a CI machine; nothing here is a user's).
import { pathToFileURL } from "node:url";

export interface ExecLogEntry {
  at: number;
  dir: "c2s" | "s2c";
  method?: string;
  id?: number | string;
  error?: boolean;
  note?: string;
}

export interface ExecStandIn {
  url: string;
  log: ExecLogEntry[];
  connections: number;
  stop(): void;
}

export function describeMessage(raw: string, dir: ExecLogEntry["dir"], at = Date.now()): ExecLogEntry {
  try {
    const m = JSON.parse(raw) as { id?: number | string; method?: string; error?: unknown; params?: { argv?: unknown } };
    const argv = Array.isArray(m.params?.argv) ? (m.params!.argv as unknown[]) : undefined;
    const note = m.method === "process/start" && argv ? String(argv.at(-1) ?? "").slice(0, 80) : undefined;
    return { at, dir, ...(m.method ? { method: m.method } : {}), ...(m.id !== undefined ? { id: m.id } : {}), ...(m.error ? { error: true } : {}), ...(note ? { note } : {}) };
  } catch {
    return { at, dir, note: "not json" };
  }
}

export function startExecStandIn(o: { mode: "deny" | "forward"; upstream?: string; cwd: string }): ExecStandIn {
  const log: ExecLogEntry[] = [];
  const state = { connections: 0 };
  type Data = { up?: WebSocket; queue: string[] };
  const env = { shell: { name: "bash", path: "/bin/bash" }, executorVersion: "0.0.0", cwd: pathToFileURL(o.cwd).href };
  const server = Bun.serve<Data>({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req, srv) {
      return srv.upgrade(req, { data: { queue: [] } }) ? undefined : new Response("stand-in exec-server", { status: 426 });
    },
    websocket: {
      open(ws) {
        state.connections++;
        if (o.mode !== "forward") return;
        const up = new WebSocket(o.upstream!);
        ws.data.up = up;
        up.onopen = () => { for (const q of ws.data.queue.splice(0)) up.send(q); };
        up.onmessage = (e) => { const s = String(e.data); log.push(describeMessage(s, "s2c")); ws.send(s); };
        up.onclose = () => { try { ws.close(); } catch { /* gone */ } };
        up.onerror = () => { log.push({ at: Date.now(), dir: "s2c", note: "upstream error" }); };
      },
      message(ws, message) {
        const s = typeof message === "string" ? message : Buffer.from(message).toString("utf8");
        const entry = describeMessage(s, "c2s");
        log.push(entry);
        if (o.mode === "forward") {
          const up = ws.data.up!;
          if (up.readyState === WebSocket.OPEN) up.send(s); else ws.data.queue.push(s);
          return;
        }
        if (entry.id === undefined || entry.method === undefined) return; // a notification: nothing to answer
        const reply = entry.method === "initialize"
          ? { jsonrpc: "2.0", id: entry.id, result: { sessionId: "00000000-0000-4000-8000-000000000001", environmentInfo: env } }
          : entry.method === "environment/info"
            ? { jsonrpc: "2.0", id: entry.id, result: env }
            : { jsonrpc: "2.0", id: entry.id, error: { code: -32601, message: "stand-in: not served" } };
        log.push(describeMessage(JSON.stringify(reply), "s2c"));
        ws.send(JSON.stringify(reply));
      },
      close(ws) { try { ws.data.up?.close(); } catch { /* gone */ } },
    },
  });
  return { url: `ws://127.0.0.1:${server.port}`, log, get connections() { return state.connections; }, stop: () => void server.stop(true) };
}
