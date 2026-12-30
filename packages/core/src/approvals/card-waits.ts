// While a card for one call waits for the person, the script that made the call isn't running out of time: the runtime's script tool stops its
// clock for a card it shows itself (a permission request), and is told here of every other one: a card raised before the call runs (a
// hook's), by the tool as it runs, by the process it runs in (`thisCall`), or by the environment the call went to, which this one shows for it (`tree/judge.ts`). In memory.
import { AsyncLocalStorage } from "node:async_hooks";
import type { Options } from "@waifucave/clover-agent-sdk";

type Tell = (open: boolean) => void;
const calls = new AsyncLocalStorage<Tell>();
const sayTo = (tell: Tell | undefined, open: boolean): void => { try { tell?.(open); } catch { /* a notice never fails the call */ } };

/** Waits for a card's answer; the call it is for, if one is known, hears that it opened and, however it ends, that it closed. */
export async function whileCardWaits<T>(wait: () => Promise<T>): Promise<T> {
  const tell = calls.getStore();
  sayTo(tell, true);
  try { return await wait(); } finally { sayTo(tell, false); }
}

/** The call this runs under now, kept for what happens for it later in another place's name: a message from another process (a plugin's, a
 *  server's) starts with no call of its own. */
export function thisCall(): <T>(run: () => T) => T {
  const tell = calls.getStore();
  return tell === undefined ? (run) => run() : (run) => calls.run(tell, run);
}

/** The calls that run in another place now (on a server, on another environment), by whom they are for. A card raised for one of them there says at
 *  the most whose it is, not which call's: it holds all of theirs that aren't over, each until the card goes or that call is over. */
export class OpenCalls {
  readonly #open = new Map<string, Set<{ tell: Tell | undefined; held: Set<object> }>>();

  /** The call this runs under is open there until `over`. */
  begin(whose: string): { over(): void } {
    const call = { tell: calls.getStore(), held: new Set<object>() };
    let of = this.#open.get(whose);
    if (of === undefined) this.#open.set(whose, of = new Set());
    of.add(call);
    return {
      over: () => {
        if (of.delete(call) && of.size === 0 && this.#open.get(whose) === of) this.#open.delete(whose);
        for (const _ of call.held) sayTo(call.tell, false);
        call.held.clear();
      },
    };
  }

  /** A card for them shows, until what this gives is called. */
  hold(whose: string): () => void {
    const card = {}, open = [...this.#open.get(whose) ?? []];
    for (const call of open) { call.held.add(card); sayTo(call.tell, true); }
    return () => { for (const call of open) if (call.held.delete(card)) sayTo(call.tell, false); };
  }

  /** Runs something whose cards are for them. */
  under<T>(whose: string, run: () => T): T {
    const up: (() => void)[] = [];
    return calls.run((open) => { if (open) up.push(this.hold(whose)); else up.pop()?.(); }, run);
  }
}

type Called = (name: string, args: Record<string, unknown>, extra?: { _meta?: Record<string, unknown> }) => unknown;

/** Session options whose hooks before a call and whose in-process tools run under that call's id: `tell` hears of the cards they wait on. */
export function withCardWaits<O extends Pick<Options, "hooks" | "mcpServers">>(options: O, callIdOf: (extra: { _meta?: Record<string, unknown> } | undefined) => string | undefined, tell: (callId: string, open: boolean) => void): O {
  const under = <T>(callId: string | undefined, run: () => T): T => (callId === undefined || callId === "" ? run() : calls.run((open) => tell(callId, open), run));
  const before = options.hooks?.PreToolUse;
  const servers = Object.entries(options.mcpServers ?? {}).map(([name, server]) => {
    const own = (server as { instance?: { callTool?: Called } }).instance;
    if (own === undefined || typeof own.callTool !== "function") return [name, server] as const;
    const callTool: Called = (tool, args, extra) => under(callIdOf(extra), () => own.callTool!(tool, args, extra));
    return [name, { ...server, instance: Object.assign(Object.create(own) as object, { callTool }) }] as const;
  });
  return {
    ...options,
    ...(before === undefined ? {} : { hooks: { ...options.hooks, PreToolUse: before.map((m) => ({ ...m, hooks: m.hooks.map((fn): typeof fn => (input, id, opts) =>
      under((input as { tool_use_id?: string }).tool_use_id ?? id, () => fn(input, id, opts))) })) } }),
    ...(options.mcpServers === undefined ? {} : { mcpServers: Object.fromEntries(servers) as Options["mcpServers"] }),
  };
}
