// The steps of a session's agent, from its log: every tool call with its state, and how many failed. Read forward once and
// kept up from there, so a long session is read whole only the first time its steps are asked for; the newest are kept.
import type { SessionTaskStep } from "@waifucave/moss-protocol";
import type { SessionRecord } from "../../contracts/session-host";
import { SUBAGENT_ENDED_EVENT } from "../subagent-ended";

export const STEPS_KEPT = 200;
const PAGE = 500;
const SESSIONS_KEPT = 200;

interface Group { failed: number; count: number; steps: SessionTaskStep[] }
interface Read { upto: number; own: Group; under: Map<string, Group>; open: Map<string, { group: Group; step: SessionTaskStep; /** Of an agent in the background, by the call that sent it off. */ away?: string }>; busy?: Promise<void> }

export interface StepLog {
  history(id: string, opts: { afterSeq: number; limit: number }): readonly SessionRecord[];
  length(id: string): number;
}

const group = (): Group => ({ failed: 0, count: 0, steps: [] });
const str = (v: unknown): string | undefined => (typeof v === "string" && v !== "" ? v : undefined);

export class StepReader {
  readonly #reads = new Map<string, Read>();
  constructor(private readonly log: StepLog) {}

  /** The agent's own steps, or with `under` those of one subagent inside it (by the call that started it). */
  async of(session: string, under?: string): Promise<{ failed: number; count: number; steps: readonly SessionTaskStep[] }> {
    let r = this.#reads.get(session);
    // A log that was cut back (a copy that forked) is read again.
    if (r === undefined || r.upto > this.log.length(session)) r = { upto: 0, own: group(), under: new Map(), open: new Map() };
    this.#reads.delete(session);
    this.#reads.set(session, r);
    while (this.#reads.size > SESSIONS_KEPT) this.#reads.delete(this.#reads.keys().next().value!);
    const read = r;
    read.busy = (read.busy ?? Promise.resolve()).then(() => this.#catchUp(session, read));
    await read.busy;
    return under === undefined ? read.own : (read.under.get(under) ?? group());
  }

  async #catchUp(session: string, r: Read): Promise<void> {
    for (;;) {
      const page = this.log.history(session, { afterSeq: r.upto - 1, limit: PAGE });
      if (page.length === 0) return;
      for (const rec of page) this.#take(r, rec);
      r.upto += page.length;
      if (page.length < PAGE) return;
      await new Promise<void>((done) => { setTimeout(done, 0); });
    }
  }

  #take(r: Read, rec: SessionRecord): void {
    // A turn's end closes what it left open: nothing is still running after it but agents in the background, whose steps end with them.
    if (rec.type === "turn_ended") {
      for (const [id, o] of r.open) if (o.away === undefined) this.#close(r, id, rec.ts, false);
      return;
    }
    if (rec.type !== "driver") return;
    const e = rec.event;
    if (e.type === SUBAGENT_ENDED_EVENT) {
      for (const [id, o] of r.open) if (o.away !== undefined && o.away === e["id"]) this.#close(r, id, rec.ts, false);
      return;
    }
    const agent = e.type === "agent_tool_call";
    if (agent || e.type === "tool_call") {
      const id = str(agent ? e["id"] : e["callId"]);
      if (id === undefined || r.open.has(id)) return;
      const under = str(e["subagent"]);
      let g = r.own;
      if (under !== undefined) {
        g = r.under.get(under) ?? group();
        r.under.set(under, g);
      }
      const title = str(e["displayTitle"]) ?? str(agent ? e["title"] : e["name"]) ?? "Step";
      const step: SessionTaskStep = { id: id.slice(0, 128), title: title.split("\n")[0]!.slice(0, 300), state: "running", startedAt: rec.ts };
      g.count++;
      g.steps.push(step);
      if (g.steps.length > STEPS_KEPT) g.steps.shift();
      r.open.set(id, { group: g, step, ...(e["away"] === true && under !== undefined ? { away: under } : {}) });
      if (agent && (e["status"] === "completed" || e["status"] === "failed")) this.#close(r, id, rec.ts, e["status"] === "failed");
      return;
    }
    if (e.type === "agent_tool_call_update" && (e["status"] === "completed" || e["status"] === "failed")) this.#close(r, str(e["id"]), rec.ts, e["status"] === "failed" && e["closedByMoss"] !== true);
    else if (e.type === "tool_result") this.#close(r, str(e["callId"]), rec.ts, e["isError"] === true && e["interrupted"] !== true);
  }

  #close(r: Read, id: string | undefined, at: number, failed: boolean): void {
    const o = id === undefined ? undefined : r.open.get(id);
    if (o === undefined) return;
    r.open.delete(id!);
    o.step.state = failed ? "failed" : "done";
    o.step.endedAt = at;
    if (failed) o.group.failed++;
  }
}
