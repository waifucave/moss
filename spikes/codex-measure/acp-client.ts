// A minimal ACP client over a child's stdio (NDJSON JSON-RPC): enough to start Codex's adapter the way MOSS does
// (initialize, session/new with a stdio MCP server, session/prompt), allow every permission it asks, and refuse the
// rest of what the agent may ask of a client. Measurement only.
import { spawn, type ChildProcess } from "node:child_process";

export interface AcpOptions {
  command: string;
  args: string[];
  env: Record<string, string>;
  cwd: string;
  onLine?: (dir: "in" | "out" | "err", text: string) => void;
}

export class AcpClient {
  readonly child: ChildProcess;
  readonly updates: { at: number; method: string; params: unknown }[] = [];
  /** The permission requests the agent made, and when (every one is allowed). */
  readonly permissions: { at: number; params: unknown }[] = [];
  readonly exited: Promise<number | null>;
  #next = 1;
  #pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  #buf = "";

  constructor(private readonly o: AcpOptions) {
    this.child = spawn(o.command, o.args, { cwd: o.cwd, env: o.env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    this.child.stdout!.setEncoding("utf8");
    this.child.stdout!.on("data", (c: string) => this.#data(c));
    this.child.stderr!.setEncoding("utf8");
    this.child.stderr!.on("data", (c: string) => o.onLine?.("err", c));
    this.exited = new Promise((r) => this.child.on("exit", (code) => { this.#failAll(new Error(`the agent exited (${code})`)); r(code); }));
    this.child.on("error", (e) => this.#failAll(e));
  }

  #failAll(e: Error): void {
    for (const p of this.#pending.values()) p.reject(e);
    this.#pending.clear();
  }

  #data(c: string): void {
    this.#buf += c;
    for (let i = this.#buf.indexOf("\n"); i >= 0; i = this.#buf.indexOf("\n")) {
      const line = this.#buf.slice(0, i).trim();
      this.#buf = this.#buf.slice(i + 1);
      if (line) this.#line(line);
    }
  }

  #send(msg: unknown): void {
    const s = JSON.stringify(msg);
    this.o.onLine?.("out", s);
    this.child.stdin!.write(`${s}\n`);
  }

  #line(line: string): void {
    this.o.onLine?.("in", line);
    let m: { id?: number | string; method?: string; params?: Record<string, unknown>; result?: unknown; error?: { code: number; message: string } };
    try { m = JSON.parse(line); } catch { return; }
    if (m.method === undefined && m.id !== undefined) {
      const p = this.#pending.get(m.id as number);
      if (!p) return;
      this.#pending.delete(m.id as number);
      if (m.error) p.reject(Object.assign(new Error(m.error.message), { code: m.error.code })); else p.resolve(m.result);
      return;
    }
    if (m.method !== undefined && m.id === undefined) { this.updates.push({ at: Date.now(), method: m.method, params: m.params }); return; }
    if (m.method !== undefined && m.id !== undefined) {
      if (m.method === "session/request_permission") {
        this.permissions.push({ at: Date.now(), params: m.params });
        const opts = ((m.params?.options as { optionId: string; kind?: string }[] | undefined) ?? []);
        const pick = opts.find((x) => x.kind === "allow_always") ?? opts.find((x) => x.kind === "allow_once") ?? opts[0];
        this.#send({ jsonrpc: "2.0", id: m.id, result: { outcome: pick ? { outcome: "selected", optionId: pick.optionId } : { outcome: "cancelled" } } });
      } else {
        this.#send({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "the stand-in client serves nothing" } });
      }
    }
  }

  /** A notification to the agent (no answer): `session/cancel`. */
  notify(method: string, params: unknown): void {
    this.#send({ jsonrpc: "2.0", method, params });
  }

  request(method: string, params: unknown, timeoutMs = 60_000): Promise<unknown> {
    const id = this.#next++;
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { this.#pending.delete(id); reject(new Error(`${method}: no answer within ${timeoutMs} ms`)); }, timeoutMs);
      this.#pending.set(id, { resolve: (v) => { clearTimeout(t); resolve(v); }, reject: (e) => { clearTimeout(t); reject(e); } });
      this.#send({ jsonrpc: "2.0", id, method, params });
    });
  }

  close(): void {
    try { this.child.stdin!.end(); } catch { /* gone */ }
    try { this.child.kill(); } catch { /* gone */ }
  }
}
