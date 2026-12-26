// A session an agent proposes (`Sessions`, do propose): a record in its own session's conversation (`session_proposal`), so it stands where it was made,
// is there after a restart, goes along when the session moves, and is seen from every environment and phone. The person starts it or sets it aside.
//
// * **Started where the session is kept** (`session.answerProposal`, through the one door): two presses, or one on each device, start one session.
// * **The person's own start**: they read the whole task and pressed. The new session is theirs, as one from the start page.
// * **One open at a time** in a session, and the agent's turn never waits for it. Its agent is told nothing; it sees what became of one when it lists.
import { z } from "zod";
import { SESSIONS_METHODS, SessionProposalEvent, SESSION_PROPOSAL_EVENT } from "@waifucave/moss-protocol";
import { randomUUID } from "node:crypto";
import type { SessionStart } from "../agents/bridge/sessions";
import { ContractError } from "../contracts/common";
import type { SessionRecord } from "../contracts/session-host";
import { handler, type MethodHandler } from "../rpc/handler";
import { requirePairedPhone, type PhoneMay } from "../rpc/phone-door";
import type { DurableSessionHost } from "./durable-host";

const Body = SessionProposalEvent.omit({ seq: true, sessionId: true, ts: true });
type Body = z.output<typeof Body>;
/** What was proposed, and what became of it. */
export type Proposal = Body & { task: string };
const PAGE = 1_000;

export class SessionProposals {
  readonly #starting = new Map<string, Promise<{ session?: string }>>();
  constructor(private readonly o: {
    /** (None until the sessions are up.) */
    host(): Pick<DurableSessionHost, "history" | "recordCore"> | undefined;
    start(p: SessionStart, task: string): Promise<{ session: string }>;
  }) {}

  #host() {
    const host = this.o.host();
    if (host === undefined) throw new ContractError("refused", "MOSS isn't ready for this yet. Try again in a moment.");
    return host;
  }

  /** Every proposal of a session's agent, the oldest first. */
  of(id: string): Proposal[] {
    const out = new Map<string, Proposal>();
    for (let after = -1; ;) {
      const page: readonly SessionRecord[] = this.#host().history(id, { afterSeq: after, limit: PAGE, written: true });
      for (const r of page) {
        const event = (r as { type: string; event?: { type?: unknown } }).event;
        if (r.type !== "driver" || event?.type !== SESSION_PROPOSAL_EVENT) continue;
        const p = Body.safeParse(event);
        if (!p.success) continue;
        const had = out.get(p.data.proposal);
        if (had === undefined ? p.data.task !== undefined : had.state === "open") out.set(p.data.proposal, { ...had, ...p.data } as Proposal);
      }
      if (page.length < PAGE) return [...out.values()];
      after = page.at(-1)!.seq;
    }
  }

  propose(id: string, start: SessionStart & { title: string }, task: string): { refused: string } | undefined {
    const open = this.of(id).find((p) => p.state === "open");
    if (open !== undefined) return { refused: `You proposed a session already (${JSON.stringify(open.title)}), and the user hasn't decided on it yet.` };
    const { root, computer: _computer, worktree, title, copyOf, ...with_ } = start;
    this.#record(id, { type: SESSION_PROPOSAL_EVENT, threadId: id, proposal: randomUUID(), state: "open", title, task, root, ...with_, ...(worktree === undefined ? {} : { worktree: true }), ...(copyOf === undefined ? {} : { conversation: true }) });
    return undefined;
  }

  async answer(id: string, proposal: string, start: boolean): Promise<{ session?: string }> {
    const key = `${id}/${proposal}`, going = this.#starting.get(key);
    if (going !== undefined) return going;
    const p = this.of(id).find((x) => x.proposal === proposal);
    if (p === undefined) throw new ContractError("not_found", "That session isn't proposed here any more.");
    // Decided already, here or on another device: what became of it.
    if (p.state !== "open") return p.session === undefined ? {} : { session: p.session };
    const end = (state: "started" | "dismissed", session?: string) => { this.#record(id, { type: SESSION_PROPOSAL_EVENT, threadId: id, proposal, state, title: p.title, ...(session === undefined ? {} : { session }) }); return session === undefined ? {} : { session }; };
    if (!start) return end("dismissed");
    const { backend, root } = p, computer = /^home\/([^/]+)/.exec(root ?? "")?.[1];
    if (backend === undefined || root === undefined || computer === undefined) throw new ContractError("invalid", "This proposal doesn't say where to work.");
    const run = this.o.start({
      backend, root, computer, ...(p.model === undefined ? {} : { model: p.model }), ...(p.effort === undefined ? {} : { effort: p.effort }), ...(p.worktree === undefined ? {} : { worktree: {} }), title: p.title,
      // (The conversation as it is at the press.)
      ...(p.conversation === undefined ? {} : { copyOf: id }),
    }, p.task).then((r) => end("started", r.session)).finally(() => this.#starting.delete(key));
    this.#starting.set(key, run);
    return run;
  }

  #record(id: string, body: Body): void { this.#host().recordCore(id, body); }
}

export function proposalMethods(proposals: SessionProposals, phoneMay: PhoneMay | undefined): Record<string, MethodHandler> {
  return {
    [SESSIONS_METHODS.sessionAnswerProposal.name]: handler(SESSIONS_METHODS.sessionAnswerProposal, async ({ id, proposal, start }, ctx) => {
      if (ctx.caller.kind !== "user") throw new ContractError("refused", "only the person decides on a proposed session");
      if (start) requirePairedPhone(ctx.caller, phoneMay, "start a session");
      return proposals.answer(id, proposal, start);
    }),
  };
}
