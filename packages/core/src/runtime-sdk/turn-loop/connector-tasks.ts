// Long work of a connector (a plugin's MCP server) that outlives its call: the tasks extension of the current MCP protocol
// (`io.modelcontextprotocol/tasks`). A server may answer a call with a task instead of a result; the engine then holds it:
//
// * the agent hears at once that it runs in the background, and at its end what came of it, as a finished background command does
//   (`from: "task"`): it folds into a running turn or starts one;
// * the engine asks the server how it stands, at the server's own pace, and less and less often the longer it runs;
// * it stands in the session's background tasks with what the server says of it, and a stop;
// * a question of the server's is an ordinary question in the session (a form), or a card whose yes opens a page; nobody's turn waits
//   on it. A server may ask one before it answers a call at all: the call is then held the same way and sent again with the answers.
//
// What must outlast a restart is one small file, `<home>/run/connector-tasks.json` (0600, in the folder no bot reads): for each running
// task its session, plugin, server, task id and start, nothing else. An entry goes once its end was told or its session is gone. A
// task's id lets whoever has it read and stop the work, so it is treated like a key: it is never logged, shown, or put into an error;
// what the agent and the person see is a name made from it. A held call that isn't a task yet is not kept: the agent is told it was lost.
import { createHash } from "node:crypto";
import type { SessionView } from "@waifucave/moss-protocol";
import type { ApprovalDecision, ApprovalRequest } from "../../contracts/approval-broker";
import type { McpResult } from "../../computers/mcp";
import type { DurableSessionHost } from "../../sessions/durable-host";
import { readJson, writeJsonAtomic } from "../../sessions/atomic-file";
import { clip } from "../../bots/open-questions";
import { questionKeys } from "../../bots/questions";
import { formQuestions, type FormQuestion } from "./connector-form";
import { nameInLine } from "../../approvals/title-name";

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** How often a server that names no pace is asked, and the bounds of the pace it names. */
const POLL_MS = 5_000, POLL_MIN_MS = 1_000, POLL_MAX_MS = 10 * 60_000;
/** The longer it runs the rarer it is asked: a twentieth of its age, at most. */
const AGE_SHARE = 20;
/** How long a connector may be missing (its plugin still starting, switched off) before its task is given up. */
const MISSING_MS = 10 * 60_000;
const RESULT_MAX = 100_000;
/** The most tasks held at once, and in the file. */
const HELD_MAX = 200;
export const CONNECTOR_CALL_PREFIX = "connector-";

export interface HeldTask { session: string; plugin: string; server: string; task: string; startedAt: number }

export interface ConnectorTasksDeps {
  file: string;
  now(): number;
  host(): Pick<DurableSessionHost, "get" | "list" | "deliver" | "recordCore" | "openQuestions" | "taskStarted" | "taskEnded" | "runsNowHere" | "watch"> & Partial<Pick<DurableSessionHost, "settled" | "unsure" | "whenRead">> | undefined;
  /** One request to the connector for this session. */
  ask(o: { plugin: string; server: string; session: string; method: string; params: Record<string, unknown> }): Promise<unknown>;
  nameOf(plugin: string): string;
  /** A card in the session; its id, or undefined when none can be shown. */
  card(req: ApprovalRequest, answered: (d: ApprovalDecision) => void): string | undefined;
  withdraw(card: string): void;
  /** Opens a page in the person's browser. */
  openPage(session: string, url: string): Promise<void>;
  log?(line: string): void;
  /** A test's clock for the waits. */
  wait?(ms: number, run: () => void): () => void;
}

interface Asked {
  /** The questions put to the person, by the card (`callId`) they are on. */
  cards: Map<string, { questions: FormQuestion[]; answers?: Record<string, string> }>;
  open?: string;
}

interface Held extends HeldTask {
  /** The name the agent and the person see. */
  id: string;
  /** A call the server hasn't answered yet: what to send again, with the server's own note. */
  call?: { params: Record<string, unknown>; state?: string };
  pollMs: number;
  expiresAt?: number;
  note?: string;
  failingSince?: number;
  tries: number;
  asked: Map<string, Asked>;
  /** The server's requests that were answered. */
  answered: Set<string>;
  responses: Record<string, unknown>;
  cancel?: () => void;
  end?: { status: "completed" | "failed" | "stopped"; text: string };
  gone?: true;
}

const nameFor = (plugin: string, server: string, task: string): string => `${CONNECTOR_CALL_PREFIX}${createHash("sha256").update(JSON.stringify([plugin, server, task])).digest("hex").slice(0, 16)}`;
const keyFor = (key: string): string => createHash("sha256").update(key).digest("hex").slice(0, 12);
const oneLine = (text: string, max: number): string => clip(text.replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu, " ").trim(), max);
/** A server's words with the task's id taken out, should it have put it there. */
const without = (text: string, task: string): string => (task === "" ? text : text.replaceAll(task, "…"));

export class ConnectorTasks {
  readonly #held = new Map<string, Held>();
  readonly #o: ConnectorTasksDeps;
  #closed = false;
  #restored = false;
  #calls = 0;
  #off: (() => void) | undefined;

  constructor(o: ConnectorTasksDeps) {
    this.#o = o;
  }

  /** Whether a call of this session may be answered later. */
  holds(session: string): boolean {
    const kind = this.#o.host()?.get(session)?.kind;
    return !this.#closed && this.#held.size < HELD_MAX && (kind === "bot" || kind === "coding" || kind === "agent");
  }

  /** A call the server answered with a task, or with a question first. What the agent reads now. */
  hold(o: { session: string; plugin: string; server: string; params: Record<string, unknown>; result: Record<string, unknown> }): McpResult {
    const name = this.#o.nameOf(o.plugin);
    const task = o.result.resultType === "task" && typeof o.result.taskId === "string" && o.result.taskId !== "" && o.result.taskId.length <= 4_096 ? o.result.taskId : undefined;
    if (task === undefined && o.result.resultType !== "input_required") return { content: [{ type: "text", text: `${name} answered with something MOSS can't read.` }], isError: true };
    const h: Held = {
      session: o.session, plugin: o.plugin, server: o.server, task: task ?? "", startedAt: this.#o.now(),
      id: task === undefined ? `${CONNECTOR_CALL_PREFIX}call-${this.#o.now().toString(36)}-${++this.#calls}` : nameFor(o.plugin, o.server, task),
      pollMs: POLL_MS, tries: 0, asked: new Map(), answered: new Set(), responses: {}, ...(task === undefined ? { call: { params: o.params } } : {}),
    };
    if (this.#held.has(h.id)) return this.#said(h);
    this.#begin(h);
    if (task === undefined) {
      this.#asks(h, o.result);
      this.#later(h, POLL_MS);
    }
    else {
      this.#save();
      this.#take(h, o.result);
    }
    return this.#said(h);
  }

  #said(h: Held): McpResult {
    const name = this.#o.nameOf(h.plugin);
    return { content: [{ type: "text", text: h.call !== undefined
      ? `${name} asked the person something first; MOSS shows it to them. This call goes on by itself as background task ${h.id} once they answer, and you'll be told what came of it. Don't call it again for this. Carry on with what doesn't depend on it, or end your turn.`
      : `${name} works on this in the background as task ${h.id}. You'll be told when it ends. Don't call it again for this. Carry on with what doesn't depend on it, or end your turn.` }] };
  }

  /** The tasks of sessions that can't be read now: kept on the drive. */
  readonly #unread = new Map<string, Held>();

  /** After a start, once the sessions are up: the tasks that ran go on, and a question nothing waits for any more is closed. */
  restore(): void {
    const host = this.#o.host();
    if (host === undefined || this.#restored) return;
    this.#restored = true;
    const file = readJson(this.#o.file);
    const listed = isObject(file) && file.v === 1 && Array.isArray(file.tasks) ? file.tasks.slice(0, HELD_MAX) : [];
    for (const t of listed) {
      if (!isObject(t) || ![t.session, t.plugin, t.server, t.task].every((x) => typeof x === "string" && x !== "") || typeof t.startedAt !== "number" || !Number.isFinite(t.startedAt)) continue;
      const kept = t as unknown as HeldTask;
      const h: Held = { session: kept.session, plugin: kept.plugin, server: kept.server, task: kept.task, startedAt: kept.startedAt, id: nameFor(kept.plugin, kept.server, kept.task), pollMs: POLL_MS, tries: 0, asked: new Map(), answered: new Set(), responses: {} };
      if (this.#held.has(h.id)) continue;
      const begin = (): void => {
        if (this.#closed) return;
        this.#unread.delete(h.id);
        if (host.get(h.session) === undefined) { void this.#cancelThere(h); return; }
        this.#begin(h);
        this.#later(h, POLL_MIN_MS);
      };
      // (Its session can't be read now: the task goes on where it runs, and is taken up again with the session.)
      if (host.unsure?.(h.session) === true && host.whenRead !== undefined) { this.#unread.set(h.id, h); host.whenRead(h.session, () => { begin(); this.#save(); }); } else begin();
    }
    this.#save();
    for (const v of host.list()) {
      for (const q of host.openQuestions(v.id)) {
        if (!q.callId.startsWith(`${CONNECTOR_CALL_PREFIX}call-`)) continue;
        this.#close(v.id, q.callId);
        void host.deliver(v.id, { from: "task", task: q.callId, status: "failed", text: "MOSS started again before the person answered, so this call is lost. Make it again if it is still needed.", deliveryId: `connector-lost:${q.callId}` }).catch(() => undefined);
      }
    }
  }

  close(): void {
    this.#closed = true;
    this.#off?.();
    for (const h of this.#held.values()) h.cancel?.();
  }

  #save(): void {
    const tasks = [...this.#held.values(), ...this.#unread.values()].filter((h) => h.task !== "").map(({ session, plugin, server, task, startedAt }): HeldTask => ({ session, plugin, server, task, startedAt }));
    try {
      writeJsonAtomic(this.#o.file, { v: 1, tasks }, { mode: 0o600 });
    } catch (err) {
      this.#o.log?.(`connector tasks: the running ones couldn't be written down (${(err as { code?: string } | null)?.code ?? "error"})`);
    }
  }

  #begin(h: Held): void {
    this.#held.set(h.id, h);
    this.#off ??= this.#o.host()?.watch((v) => { if (v.status === "stopped" || v.status === "failed") this.#left(v.id); });
    this.#o.host()?.taskStarted(h.session, h.id, {
      title: oneLine(this.#o.nameOf(h.plugin), 200) || "Connector", kind: "command", connector: true, startedAt: h.startedAt,
      note: () => h.note, read: () => h.note ?? "", stop: () => this.stop(h.id),
    });
  }

  /** The person's stop. */
  async stop(id: string): Promise<void> {
    const h = this.#held.get(id);
    if (h === undefined || h.end !== undefined) return;
    void this.#cancelThere(h);
    this.#finish(h, "stopped", "The person stopped it.");
  }

  /** The bot's own stop (`TaskStop`): it reads the answer at once and is told nothing more. Null for any other task. */
  stopFor(session: string, id: string): { text: string; isError: boolean } | null {
    const h = this.#held.get(id);
    if (h === undefined || h.session !== session || h.end !== undefined) return null;
    void this.#cancelThere(h);
    this.#drop(h);
    return { text: `${this.#o.nameOf(h.plugin)} was asked to stop, and what it still does isn't waited for.`, isError: false };
  }

  /** Its session was stopped or deleted: nobody is left to tell. */
  #left(session: string): void {
    for (const h of [...this.#held.values()]) {
      if (h.session !== session) continue;
      void this.#cancelThere(h);
      this.#drop(h);
    }
  }

  /** Asks the server to stop; it may finish all the same, and nobody waits for that. */
  async #cancelThere(h: HeldTask): Promise<void> {
    if (h.task === "") return;
    await this.#o.ask({ plugin: h.plugin, server: h.server, session: h.session, method: "tasks/cancel", params: { taskId: h.task } }).catch(() => undefined);
  }

  #later(h: Held, ms: number): void {
    if (this.#closed || h.gone === true) return;
    h.cancel?.();
    const run = () => { h.cancel = undefined; void this.#look(h).catch(() => { this.#o.log?.(`connector tasks: ${h.id} couldn't be looked at`); h.tries++; this.#later(h, this.#pace(h)); }); };
    if (this.#o.wait !== undefined) { h.cancel = this.#o.wait(ms, run); return; }
    const t = setTimeout(run, ms);
    (t as { unref?: () => void }).unref?.();
    h.cancel = () => clearTimeout(t);
  }

  /** The pace: the server's, and rarer the longer it runs or can't be reached. */
  #pace(h: Held): number {
    const age = Math.max(0, this.#o.now() - h.startedAt);
    const slow = Math.min(age / AGE_SHARE, POLL_MAX_MS);
    return Math.min(POLL_MAX_MS, Math.max(h.pollMs * 2 ** Math.min(h.tries, 10), slow));
  }

  async #look(h: Held): Promise<void> {
    if (this.#closed || h.gone === true) return;
    const host = this.#o.host();
    // The sessions aren't up yet, or are going down: that says nothing about this one.
    if (host === undefined) return this.#later(h, this.#pace(h));
    const view = host.get(h.session);
    // Its session is deleted, or the person stopped it: nobody is left to tell. (A restart leaves a session at rest, never stopped.)
    if (view === undefined || view.status === "stopped" || view.status === "failed") return this.#left(h.session);
    if (h.end !== undefined) return this.#tell(h);
    if (h.call !== undefined) {
      for (const asked of h.asked.values()) this.#standing(h, asked);
      return this.#later(h, POLL_MS);
    }
    let got: unknown;
    try {
      got = await this.#o.ask({ plugin: h.plugin, server: h.server, session: h.session, method: "tasks/get", params: { taskId: h.task } });
    } catch (err) {
      return this.#missed(h, err);
    }
    if (h.gone === true || h.end !== undefined) return;
    h.failingSince = undefined;
    h.tries = 0;
    this.#take(h, isObject(got) ? got : {});
  }

  #missed(h: Held, err: unknown): void {
    if (h.gone === true || h.end !== undefined) return;
    const e = err as { code?: unknown; detail?: { rpc?: unknown } };
    const name = this.#o.nameOf(h.plugin);
    const now = this.#o.now();
    h.failingSince ??= now;
    h.tries++;
    // The server answered that it knows no such task, or no tasks at all.
    if (e.detail?.rpc === -32602 || e.detail?.rpc === -32601) return this.#finish(h, "failed", `${name} doesn't know this task any more, so how it ended can't be said.`);
    if (e.code === "not_installed" && now - h.failingSince > MISSING_MS) return this.#finish(h, "failed", `${name} is removed or switched off, so how this ended can't be said.`);
    if (h.expiresAt !== undefined && now > h.expiresAt && now - h.failingSince > MISSING_MS) return this.#finish(h, "failed", `${name} couldn't be reached until the task's time was over, so how it ended can't be said.`);
    h.note = e.code === "refused" ? "Waits for your sign-in" : "Can't be reached now";
    this.#later(h, this.#pace(h));
  }

  /** What the server says of a task now. */
  #take(h: Held, t: Record<string, unknown>): void {
    const name = this.#o.nameOf(h.plugin);
    if (typeof t.pollIntervalMs === "number" && t.pollIntervalMs > 0) h.pollMs = Math.min(POLL_MAX_MS, Math.max(POLL_MIN_MS, t.pollIntervalMs));
    const created = typeof t.createdAt === "string" ? Date.parse(t.createdAt) : NaN;
    h.expiresAt = typeof t.ttlMs === "number" ? (Number.isFinite(created) ? created : h.startedAt) + t.ttlMs : undefined;
    const message = typeof t.statusMessage === "string" ? without(t.statusMessage, h.task) : "";
    h.note = oneLine(message, 200) || undefined;
    switch (t.status) {
      case "completed": {
        const r = isObject(t.result) ? t.result : {};
        return this.#finish(h, r.isError === true ? "failed" : "completed", without(resultText(r), h.task));
      }
      case "failed": {
        const why = isObject(t.error) && typeof t.error.message === "string" ? t.error.message : message;
        return this.#finish(h, "failed", `${name} couldn't finish it${why === "" ? "." : `: ${without(clip(why, 2_000), h.task)}`}`);
      }
      case "cancelled":
        return this.#finish(h, "stopped", `${name} stopped it${message === "" ? "." : `: ${clip(message, 2_000)}`}`);
      case "input_required":
        this.#asks(h, t);
        break;
      default:
    }
    this.#later(h, this.#pace(h));
  }

  // ---- questions ---------------------------------------------------------------------------------------------------

  /** Puts the server's new requests to the person. */
  #asks(h: Held, from: Record<string, unknown>): void {
    if (h.call !== undefined) h.call.state = typeof from.requestState === "string" ? from.requestState : undefined;
    const requests = isObject(from.inputRequests) ? Object.entries(from.inputRequests).slice(0, 8) : [];
    for (const [key, raw] of requests) {
      const put = h.asked.get(key);
      if (put !== undefined) { this.#standing(h, put); continue; }
      if (h.answered.has(key)) continue;
      const params = isObject(raw) && raw.method === "elicitation/create" && isObject(raw.params) ? raw.params : undefined;
      const asked: Asked = { cards: new Map() };
      h.asked.set(key, asked);
      if (params === undefined) { this.#respond(h, key, { action: "decline" }); continue; }
      if (params.mode === "url") this.#page(h, key, asked, params);
      else this.#form(h, key, asked, params);
    }
    // A server that only wants its call again, with its own note.
    if (h.call !== undefined && h.asked.size === 0) this.#again(h);
  }

  /** A coding session's questions are closed when its turn is stopped, and this one isn't the turn's: what still waits is put again. */
  #standing(h: Held, asked: Asked): void {
    const host = this.#o.host();
    if (host === undefined || !host.runsNowHere(h.session)) return;
    const open = new Set(host.openQuestions(h.session).map((q) => q.callId));
    for (const [callId, c] of asked.cards) if (c.answers === undefined && !open.has(callId)) this.#put(h, callId, c.questions);
  }

  #put(h: Held, callId: string, questions: readonly FormQuestion[]): void {
    this.#o.host()?.recordCore(h.session, { type: "question_asked", callId, questions: questions.map(({ question, header, options, multiSelect, placeholder }) => ({ question, header, options, multiSelect, ...(placeholder === undefined ? {} : { placeholder }) })) });
  }

  #form(h: Held, key: string, asked: Asked, params: Record<string, unknown>): void {
    const host = this.#o.host();
    const name = this.#o.nameOf(h.plugin);
    const all = formQuestions(oneLine(name, 80), typeof params.message === "string" ? without(params.message, h.task) : "", params.requestedSchema);
    // Another environment runs the conversation now, and only that one writes in it: a task's question waits until it is back.
    if (host !== undefined && !host.runsNowHere(h.session)) {
      if (h.call !== undefined) return this.#respond(h, key, { action: "cancel" });
      h.asked.delete(key);
      h.note = "Has a question: answered where it was started";
      return;
    }
    if (host === undefined || all.length === 0) return this.#respond(h, key, all.length === 0 && host !== undefined ? { action: "accept", content: {} } : { action: "cancel" });
    const open = new Set(host.openQuestions(h.session).map((q) => q.callId));
    for (let i = 0; i * 4 < all.length; i++) {
      const callId = `${h.id}-${keyFor(key)}-${i}`;
      const questions = all.slice(i * 4, i * 4 + 4);
      asked.cards.set(callId, { questions });
      // After a restart a bot's question still stands.
      if (!open.has(callId)) this.#put(h, callId, questions);
    }
  }

  #page(h: Held, key: string, asked: Asked, params: Record<string, unknown>): void {
    const url = typeof params.url === "string" && URL.canParse(params.url) ? new URL(params.url) : undefined;
    const view = this.#o.host()?.get(h.session);
    if (url === undefined || url.protocol !== "https:" || url.username !== "" || url.password !== "" || params.url!.toString().length > 4_096 || view === undefined) return this.#respond(h, key, { action: "decline" });
    const card = this.#o.card(linkCard(view, this.#o.nameOf(h.plugin), url, typeof params.message === "string" ? without(params.message, h.task) : ""), (d) => {
      asked.open = undefined;
      if (h.gone === true || h.end !== undefined) return;
      if (d.by !== "card") {
        // Taken away unanswered (its session's turn was stopped): a task's is put again, a held call goes on without.
        if (h.call !== undefined) return this.#respond(h, key, { action: "cancel" });
        h.asked.delete(key);
        return;
      }
      if (!d.allowed) return this.#respond(h, key, { action: "decline" });
      this.#o.openPage(h.session, url.toString()).then(() => this.#respond(h, key, { action: "accept" }), () => this.#respond(h, key, { action: "cancel" }));
    });
    if (card === undefined) return this.#respond(h, key, { action: "cancel" });
    asked.open = card;
  }

  /** The person's answer to a question of a connector's; undefined for any other question. */
  answer(session: string, callId: string, given: { answers: Record<string, string>; skipped: boolean }): { ok: true } | { ok: false; code: "not_found" | "invalid"; message: string } | undefined {
    if (!callId.startsWith(CONNECTOR_CALL_PREFIX)) return undefined;
    for (const h of this.#held.values()) {
      if (h.session !== session) continue;
      for (const [key, asked] of h.asked) {
        const card = asked.cards.get(callId);
        if (card === undefined || card.answers !== undefined) continue;
        if (!given.skipped && Object.keys(given.answers).length === 0) return { ok: false, code: "invalid", message: "the question needs an answer, or to be skipped" };
        const keys = questionKeys(card.questions.map((q) => q.question), Object.keys(given.answers));
        if (!keys.ok) return { ok: false, code: "invalid", message: `the question ${keys.message}` };
        const answers = given.skipped ? {} : Object.fromEntries(Object.entries(given.answers).map(([k, v]) => [keys.of.get(k)!, v]));
        this.#o.host()?.recordCore(session, { type: "question_resolved", callId, answers, by: "user", ...(given.skipped ? { skipped: true } : {}) });
        if (given.skipped) {
          for (const [other, c] of asked.cards) if (other !== callId && c.answers === undefined) this.#close(session, other);
          this.#respond(h, key, { action: "decline" });
          return { ok: true };
        }
        card.answers = answers;
        const cards = [...asked.cards.values()];
        if (cards.every((c) => c.answers !== undefined)) {
          const content: Record<string, unknown> = {};
          for (const c of cards) for (const q of c.questions) {
            const v = q.read(c.answers![q.question]);
            if (v !== undefined) content[q.field] = v;
          }
          this.#respond(h, key, { action: "accept", content });
        }
        return { ok: true };
      }
    }
    if (this.#o.host()?.openQuestions(session).some((q) => q.callId === callId) === true) this.#close(session, callId);
    return { ok: false, code: "not_found", message: "The connector doesn't wait for this answer any more." };
  }

  #close(session: string, callId: string): void {
    try { this.#o.host()?.recordCore(session, { type: "question_resolved", callId, answers: {}, by: "aborted" }); } catch { /* its session is gone */ }
  }

  #respond(h: Held, key: string, response: Record<string, unknown>): void {
    h.asked.delete(key);
    h.answered.add(key);
    h.responses[key] = response;
    if (h.call !== undefined) {
      // A call is sent again whole, with every answer.
      if (h.asked.size === 0) this.#onceKept(h, () => this.#again(h));
      return;
    }
    this.#onceKept(h, () => void this.#update(h, key, 0));
  }

  /** The person's answer goes on once the drive holds it. */
  #onceKept(h: Held, send: () => void): void {
    const kept = this.#o.host()?.settled?.(h.session);
    if (kept === undefined) return send();
    void kept.then((held) => { if (held && h.gone !== true) send(); });
  }

  async #update(h: Held, key: string, tries: number): Promise<void> {
    if (h.gone === true || h.end !== undefined || this.#closed) return;
    try {
      await this.#o.ask({ plugin: h.plugin, server: h.server, session: h.session, method: "tasks/update", params: { taskId: h.task, inputResponses: { [key]: h.responses[key] } } });
      delete h.responses[key];
      this.#later(h, POLL_MIN_MS);
    } catch (err) {
      // It will say the question is still open: it is then asked again. An answer that couldn't be sent is tried a few times first.
      if (tries < 4) { const t = setTimeout(() => void this.#update(h, key, tries + 1), 2_000 * 2 ** tries); (t as { unref?: () => void }).unref?.(); return; }
      delete h.responses[key];
      h.answered.delete(key);
      this.#missed(h, err);
    }
  }

  /** Sends a held call again with the answers. */
  #again(h: Held): void {
    const { params, state } = h.call!;
    const inputResponses = h.responses;
    h.responses = {};
    h.answered.clear();
    void this.#o.ask({ plugin: h.plugin, server: h.server, session: h.session, method: "tools/call", params: { ...params, ...(Object.keys(inputResponses).length === 0 ? {} : { inputResponses }), ...(state === undefined ? {} : { requestState: state }) } }).then((r) => {
      if (h.gone === true || h.end !== undefined) return;
      const got = isObject(r) ? r : {};
      if (got.resultType === "input_required") {
        // A server that asks for its call again and again without a question is let go.
        if (++h.tries > 20) return this.#finish(h, "failed", `${this.#o.nameOf(h.plugin)} never answered the call.`);
        return this.#asks(h, got);
      }
      if (got.resultType === "task" && typeof got.taskId === "string" && got.taskId !== "") {
        h.call = undefined;
        h.task = got.taskId;
        h.tries = 0;
        this.#save();
        return this.#take(h, got);
      }
      this.#finish(h, got.isError === true ? "failed" : "completed", resultText(got));
    }, (err: unknown) => {
      if (h.gone !== true && h.end === undefined) this.#finish(h, "failed", err instanceof Error ? clip(err.message, 2_000) : "The call failed.");
    });
  }

  // ---- the end -----------------------------------------------------------------------------------------------------

  #finish(h: Held, status: "completed" | "failed" | "stopped", text: string): void {
    if (h.end !== undefined || h.gone === true) return;
    h.end = { status, text: text.trim() === "" ? (status === "completed" ? "It finished and gave nothing back." : "It gave no reason.") : text };
    this.#letGo(h);
    this.#o.host()?.taskEnded(h.session, h.id, status === "failed", status === "stopped");
    this.#tell(h);
  }

  /** Its questions and cards go. */
  #letGo(h: Held): void {
    for (const asked of h.asked.values()) {
      for (const [callId, c] of asked.cards) if (c.answers === undefined) this.#close(h.session, callId);
      if (asked.open !== undefined) this.#o.withdraw(asked.open);
    }
    h.asked.clear();
  }

  /** Tells the agent; tried again while the session can't take it. */
  #tell(h: Held): void {
    const host = this.#o.host();
    if (host === undefined || h.end === undefined) return this.#later(h, POLL_MS);
    void host.deliver(h.session, { from: "task", task: h.id, status: h.end.status, text: `${this.#o.nameOf(h.plugin)}: ${h.end.text}`, deliveryId: `connector-task:${h.id}` }).then(() => this.#drop(h), (err: unknown) => {
      if ((err as { code?: unknown } | null)?.code === "not_found") return this.#drop(h);
      h.tries++;
      this.#later(h, this.#pace(h));
    });
  }

  #drop(h: Held): void {
    if (h.gone === true) return;
    h.gone = true;
    h.cancel?.();
    this.#letGo(h);
    this.#o.host()?.taskEnded(h.session, h.id, h.end?.status === "failed", h.end?.status === "stopped");
    this.#held.delete(h.id);
    if (h.task !== "") this.#save();
  }
}

/** A call's result as the text its agent reads. */
function resultText(r: Record<string, unknown>): string {
  const parts = (Array.isArray(r.content) ? r.content : []).flatMap((c) => {
    if (!isObject(c)) return [];
    if (c.type === "text" && typeof c.text === "string") return [c.text];
    if (c.type === "resource_link" && typeof c.uri === "string") return [`${typeof c.name === "string" ? `${c.name}: ` : ""}${c.uri}`];
    if (c.type === "resource" && isObject(c.resource) && typeof c.resource.text === "string") return [c.resource.text];
    return typeof c.type === "string" ? [`[${c.type.slice(0, 40)}, not shown here]`] : [];
  });
  return clip(parts.length > 0 ? parts.join("\n") : r.structuredContent === undefined ? "" : JSON.stringify(r.structuredContent), RESULT_MAX);
}

/** A page the connector wants the person to open: its site is named, and only the yes opens it. */
export function linkCard(view: Pick<SessionView, "id" | "bot">, name: string, url: URL, message: string): ApprovalRequest {
  return {
    kind: "elicitation", session: view.id, ...(view.bot === undefined ? {} : { bot: view.bot }), origin: "user", computers: [], effect: "other",
    fields: {
      title: { type: "text", text: "Open this page?" },
      what: { type: "text", text: "A connector asks you to go on in your browser." },
      host: { type: "text", text: url.host },
      source: { type: "rows", rows: [{ label: "Connector", value: name, name: true }, ...(message === "" ? [] : [{ label: "It says", value: oneLine(message, 300) }])] },
    },
    words: { title: "Open a page?", does: `open a page of ${nameInLine(name) ?? "a connector"} in your browser` },
    options: [{ id: "decline", kind: "deny", label: "Not now" }, { id: "open", kind: "approve", label: "Open" }],
  };
}

