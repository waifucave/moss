// Another maker's agent that misbehaves, written by the row that needs it: a real process speaking ACP by hand, in a coding session of the
// person's own over the real host, driver and client. `on` holds its answers by method; `say`, `update` and `ask` talk to MOSS; `first(name)` is
// true once per session folder, for one that behaves when it is started again.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { WELL_BEHAVED_QUIRKS } from "../../contracts/fakes/agent-backend";
import type { AgentQuirks } from "../../contracts/agent-backend";
import type { TurnEnd } from "../../contracts/session-host";
import { AcpAgentBackend, type AcpBackendOptions } from "../backend";
import { FAKE_PROTECTED, waitFor, World, type WorldOptions } from "./world";

const DEVICE = "d".repeat(16);

const program = (body: string, notes: string): string => `
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
if (process.argv.includes("--version")) { console.log("fake-agent 1.0.0"); process.exit(0); }
const note = (what) => appendFileSync(${JSON.stringify(notes)}, JSON.stringify(what) + "\\n");
note({ pid: process.pid });
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\\n");
const update = (u) => send({ method: "session/update", params: { sessionId: "s1", update: u } });
const say = (text) => update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
const first = (name) => { const f = ${JSON.stringify(notes)} + "." + name; if (existsSync(f)) return false; writeFileSync(f, ""); return true; };
const waits = new Map();
const ask = (method, params) => new Promise((r) => { const id = "a" + waits.size; waits.set(id, r); send({ id, method, params }); });
const on = {
  initialize: () => ({ protocolVersion: 1, agentCapabilities: { loadSession: true } }),
  "session/new": () => ({ sessionId: "s1" }), "session/load": () => ({}),
  "session/prompt": () => { say("done"); return { stopReason: "end_turn" }; },
};
${body}
let buf = "";
process.stdin.on("end", () => process.exit(0));
process.stdin.on("data", (c) => {
  buf += c;
  for (let i; (i = buf.indexOf("\\n")) >= 0;) {
    const m = JSON.parse(buf.slice(0, i));
    buf = buf.slice(i + 1);
    if (m.method === undefined) { waits.get(m.id)?.(m.result ?? m.error); continue; }
    note({ method: m.method, params: m.params });
    void (async () => {
      try {
        if (on[m.method] === undefined) { if (m.id !== undefined) send({ id: m.id, error: { code: -32601, message: "no " + m.method } }); return; }
        const result = await on[m.method](m.params, m.id);
        if (m.id !== undefined && result !== undefined) send({ id: m.id, result });
      } catch (err) { send({ id: m.id, error: { code: err.code ?? -32603, message: err.message } }); }
    })();
  }
});
`;

export interface OddWorld {
  world: World;
  id: string;
  send(text: string): Promise<unknown>;
  /** The person's Stop. */
  stop(): Promise<void>;
  ends(): TurnEnd[];
  /** Waits for the end of the nth turn, the host's clock going on meanwhile. */
  ended(n: number): Promise<void>;
  events(): { type: string; [key: string]: unknown }[];
  said(): string[];
  /** What MOSS told the person beside the agent's words. */
  told(): string[];
  /** Every process it was started as, and each request it got. */
  pids(): number[];
  asked(method: string): { [key: string]: unknown }[];
  /** What it wrote down itself (`note({ name: … })`). */
  noted(name: string): unknown[];
  alive(pid: number): boolean;
  close(): Promise<void>;
}

export async function oddWorld(body: string, o: WorldOptions & { odd?: Partial<AgentQuirks>; backend?: Partial<AcpBackendOptions>; model?: string; effort?: string } = {}): Promise<OddWorld> {
  const { odd, backend, model, effort, ...rest } = o;
  let notes = "";
  const world = new World({
    durableHost: true, warmStart: false, ...rest,
    extraBackends: (wire, w) => {
      const file = join(w.root, "odd-agent.mjs");
      notes = join(w.root, "odd-agent.ndjson");
      writeFileSync(notes, "");
      writeFileSync(file, program(body, notes));
      const quirks = { ...WELL_BEHAVED_QUIRKS, ...odd, launch: { ...WELL_BEHAVED_QUIRKS.launch, identity: { versionArgs: ["--version"], versionPattern: "^fake-agent (\\d+\\.\\d+\\.\\d+)$" }, versions: ">=1.0.0" } };
      return [new AcpAgentBackend({
        id: "odd", pluginId: "moss/agent-odd", name: "Odd", quirks, clock: w.clock, wire,
        command: { program: process.execPath, prefixArgs: [file], acpArgs: ["acp"] },
        admissions: { odd: { macos: FAKE_PROTECTED, linux: FAKE_PROTECTED, windows: FAKE_PROTECTED } },
        ...(rest.held === true ? { opensOn: () => "none" as const } : {}),
        ...backend,
      })];
    },
  });
  const id = (await world.manager.start({ caller: { kind: "user", device: DEVICE, clientMessageId: "m0" }, backend: "odd", prompt: "", root: "home/Studio/project1", ...(model === undefined ? {} : { model }), ...(effort === undefined ? {} : { effort }) })).sessionId;
  const noted = () => readFileSync(notes, "utf8").split("\n").slice(0, -1).map((l) => JSON.parse(l) as { [key: string]: unknown });
  const events = () => world.host.history(id).flatMap((r) => (r.type === "driver" ? [r.event as { type: string; [key: string]: unknown }] : []));
  const texts = (type: string) => events().flatMap((e) => (e.type === type ? [String(e["text"] ?? e["message"])] : []));
  let sent = 0;
  const self: OddWorld = {
    world, id, events,
    send: (text) => world.host.sendUser(id, { text, device: DEVICE, clientMessageId: `m${++sent}`, sentAt: world.clock.now() }),
    stop: () => (world.host as unknown as { interrupt(id: string, o: { by: "user" }): Promise<void> }).interrupt(id, { by: "user" }),
    ends: () => world.host.history(id).flatMap((r) => (r.type === "turn_ended" ? [r.end] : [])),
    ended: async (n) => { await waitFor(() => { world.clock.advance(100); return self.ends().length >= n || undefined; }, `the end of turn ${n}`); },
    said: () => texts("agent_text"),
    told: () => [...texts("agent_notice"), ...texts("agent_error")],
    pids: () => noted().flatMap((n) => (typeof n["pid"] === "number" ? [n["pid"]] : [])),
    asked: (method) => noted().filter((n) => n["method"] === method).map((n) => n["params"] as { [key: string]: unknown }),
    noted: (name) => noted().flatMap((n) => (n[name] === undefined ? [] : [n[name]])),
    alive: (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } },
    close: () => world.close(),
  };
  return self;
}
