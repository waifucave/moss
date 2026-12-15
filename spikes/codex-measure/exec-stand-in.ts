// A stand-in exec-server on loopback (Codex's public exec-server protocol: JSON-RPC, one message per websocket
// message; `initialize`, `initialized`, then process and filesystem calls). It logs every call's method.
//   deny:    answers `initialize` and `environment/info` far enough, refuses every other request. Whatever still works
//            in Codex then did not need the environment.
//   forward: relays both ways, verbatim, to a real `codex exec-server` listening elsewhere, logging what passes.
//            `switchTo` moves every connection to another real exec-server mid-session (it replays the handshake the
//            client already made, swallowing the answer); `dropOn` ends a connection abruptly on a given call.
// Measurement only. Raw messages are kept for the artifact with `params.env` values redacted (a runner's environment).
import { pathToFileURL } from "node:url";

export interface ExecLogEntry {
  at: number;
  dir: "c2s" | "s2c";
  method?: string;
  id?: number | string;
  error?: boolean;
  note?: string;
  /** Which upstream served it (forward mode): the label given to `switchTo` or "A". */
  target?: string;
  /** Which client connection (1, 2…). */
  conn?: number;
}

export interface RawMessage { at: number; dir: "c2s" | "s2c"; conn: number; target?: string; text: string }

export interface DropRule {
  method: string;
  /** Close before forwarding (the call never reaches the upstream), or `afterMs` after forwarding it. */
  before: boolean;
  afterMs?: number;
  /** Forward the call, but never pass its answer back to the client before the connection is dropped. */
  holdAnswer?: boolean;
}

export interface ExecStandIn {
  url: string;
  log: ExecLogEntry[];
  raw: RawMessage[];
  /** When each client connection opened. */
  opens: number[];
  /** What happened to the rules and switches: times and kinds only. */
  events: { at: number; what: string }[];
  readonly connections: number;
  switchTo(upstream: string, label: string): void;
  dropOn(rule: DropRule): void;
  /** Rewrites the `result` of the upstream's answers to these methods (forward mode): the stand-in saying something else. */
  rewrite(map: Record<string, (result: Record<string, unknown>) => Record<string, unknown>>): void;
  stop(): void;
}

const redact = (raw: string): string => {
  try {
    const m = JSON.parse(raw) as { params?: { env?: Record<string, unknown> } };
    if (m.params?.env && typeof m.params.env === "object") m.params.env = Object.fromEntries(Object.keys(m.params.env).map((k) => [k, "<redacted>"]));
    return JSON.stringify(m);
  } catch { return raw; }
};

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

const SWITCH_ID = "stand-in-switch";

export function startExecStandIn(o: { mode: "deny" | "forward"; upstream?: string; cwd: string }): ExecStandIn {
  const log: ExecLogEntry[] = [];
  const raw: RawMessage[] = [];
  const opens: number[] = [];
  const events: ExecStandIn["events"] = [];
  const rules: (DropRule & { fired: boolean })[] = [];
  let label = "A";
  let upstream = o.upstream;
  let rewrites: Record<string, (result: Record<string, unknown>) => Record<string, unknown>> = {};
  type Data = { holdId?: number | string; pending: Map<number | string, string>; up?: WebSocket; queue: string[]; conn: number; label: string; init?: string; initialized?: string; swapping: boolean };
  const sockets = new Set<Bun.ServerWebSocket<Data>>();
  const env = { shell: { name: "bash", path: "/bin/bash" }, executorVersion: "0.0.0", cwd: pathToFileURL(o.cwd).href };
  const note = (what: string) => events.push({ at: Date.now(), what });
  const keep = (ws: Bun.ServerWebSocket<Data>, dir: RawMessage["dir"], text: string) => {
    if (raw.length < 600) raw.push({ at: Date.now(), dir, conn: ws.data.conn, ...(o.mode === "forward" ? { target: ws.data.label } : {}), text: redact(text).slice(0, 4000) });
  };
  const connect = (ws: Bun.ServerWebSocket<Data>, url: string, replay: boolean) => {
    const up = new WebSocket(url);
    ws.data.up = up;
    ws.data.label = label;
    up.onopen = () => {
      if (replay && ws.data.init) { up.send(ws.data.init.replace(/"id":(?:"[^"]*"|\d+)/, `"id":"${SWITCH_ID}"`)); if (ws.data.initialized) up.send(ws.data.initialized); }
      ws.data.swapping = false;
      for (const q of ws.data.queue.splice(0)) up.send(q);
    };
    up.onmessage = (e) => {
      let s = String(e.data);
      if (ws.data.up !== up) return;
      if (s.includes(`"${SWITCH_ID}"`)) { note(`handshake replayed to ${ws.data.label}`); return; }
      let parsed: { id?: number | string; result?: Record<string, unknown> } | undefined;
      try { parsed = JSON.parse(s); } catch { /* not json */ }
      if (parsed?.id !== undefined && ws.data.holdId !== undefined && parsed.id === ws.data.holdId) {
        log.push({ at: Date.now(), dir: "s2c", id: parsed.id, note: "answer held back", conn: ws.data.conn });
        return;
      }
      const method = parsed?.id === undefined ? undefined : ws.data.pending.get(parsed.id);
      if (method && parsed?.result && rewrites[method]) {
        parsed.result = rewrites[method]!(parsed.result);
        s = JSON.stringify(parsed);
        note(`rewrote the answer to ${method}`);
      }
      log.push({ ...describeMessage(s, "s2c"), target: ws.data.label, conn: ws.data.conn });
      keep(ws, "s2c", s);
      ws.send(s);
    };
    up.onclose = () => { if (ws.data.up === up && !ws.data.swapping) { try { ws.close(); } catch { /* gone */ } } };
    up.onerror = () => { log.push({ at: Date.now(), dir: "s2c", note: "upstream error", conn: ws.data.conn }); };
  };
  const server = Bun.serve<Data>({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req, srv) {
      return srv.upgrade(req, { data: { queue: [], conn: 0, label, swapping: false, pending: new Map() } }) ? undefined : new Response("stand-in exec-server", { status: 426 });
    },
    websocket: {
      open(ws) {
        ws.data.conn = opens.length + 1;
        opens.push(Date.now());
        sockets.add(ws);
        if (o.mode === "forward") connect(ws, upstream!, false);
      },
      message(ws, message) {
        const s = typeof message === "string" ? message : Buffer.from(message).toString("utf8");
        const entry = { ...describeMessage(s, "c2s"), ...(o.mode === "forward" ? { target: ws.data.label } : {}), conn: ws.data.conn };
        log.push(entry);
        keep(ws, "c2s", s);
        if (entry.id !== undefined && entry.method) ws.data.pending.set(entry.id, entry.method);
        if (entry.method === "initialize" && !ws.data.init) ws.data.init = s;
        if (entry.method === "initialized") ws.data.initialized = s;
        const rule = rules.find((r) => !r.fired && r.method === entry.method);
        if (rule) {
          rule.fired = true;
          if (rule.before) {
            note(`dropped the connection before forwarding ${rule.method}`);
            ws.data.up?.close();
            ws.terminate();
            return;
          }
          if (rule.holdAnswer && entry.id !== undefined) ws.data.holdId = entry.id;
          setTimeout(() => { note(`dropped the connection ${rule.afterMs ?? 0} ms after ${rule.method}${rule.holdAnswer ? " (its answer held back)" : ""}`); ws.data.up?.close(); ws.terminate(); }, rule.afterMs ?? 0);
        }
        if (o.mode === "forward") {
          const up = ws.data.up!;
          if (!ws.data.swapping && up.readyState === WebSocket.OPEN) up.send(s); else ws.data.queue.push(s);
          return;
        }
        if (entry.id === undefined || entry.method === undefined) return; // a notification: nothing to answer
        const reply = entry.method === "initialize"
          ? { jsonrpc: "2.0", id: entry.id, result: { sessionId: "00000000-0000-4000-8000-000000000001", environmentInfo: env } }
          : entry.method === "environment/info"
            ? { jsonrpc: "2.0", id: entry.id, result: env }
            : { jsonrpc: "2.0", id: entry.id, error: { code: -32601, message: "stand-in: not served" } };
        const text = JSON.stringify(reply);
        log.push({ ...describeMessage(text, "s2c"), conn: ws.data.conn });
        keep(ws, "s2c", text);
        ws.send(text);
      },
      close(ws) { sockets.delete(ws); try { ws.data.up?.close(); } catch { /* gone */ } },
    },
  });
  return {
    url: `ws://127.0.0.1:${server.port}`, log, raw, opens, events,
    get connections() { return opens.length; },
    switchTo(to, as) {
      upstream = to;
      label = as;
      note(`switched to ${as}`);
      for (const ws of sockets) {
        const old = ws.data.up;
        ws.data.swapping = true;
        connect(ws, to, true);
        try { old?.close(); } catch { /* gone */ }
      }
    },
    dropOn(rule) { rules.push({ ...rule, fired: false }); },
    rewrite(map) { rewrites = map; },
    stop: () => void server.stop(true),
  };
}
