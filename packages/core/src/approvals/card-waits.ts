// While a card for one call waits for the person, the script that made the call isn't running out of time: the runtime's script tool stops its
// clock for a card it shows itself (a permission request), and is told here of every other one: a card raised before the call runs (a
// hook's), by the tool as it runs, by the process it runs in (`thisCall`), or by the environment the call went to, which this one shows for it (`tree/judge.ts`). In memory.
import { AsyncLocalStorage } from "node:async_hooks";
import type { Options } from "@waifucave/clover-agent-sdk";

type Tell = (open: boolean) => void;
const calls = new AsyncLocalStorage<Tell>();

/** Waits for a card's answer; the call it is for, if one is known, hears that it opened and, however it ends, that it closed. */
export async function whileCardWaits<T>(wait: () => Promise<T>): Promise<T> {
  const tell = calls.getStore();
  const say = (open: boolean): void => { try { tell?.(open); } catch { /* a notice never fails the call */ } };
  say(true);
  try { return await wait(); } finally { say(false); }
}

/** The call this runs under now, kept for what happens for it later in another place's name: a message from another process (a plugin's, a
 *  server's) starts with no call of its own. */
export function thisCall(): Call {
  const tell = calls.getStore();
  return callOf(tell === undefined ? [] : [tell]);
}

/** Runs something under a call (or several: `eachOf`): a card raised in it is theirs. */
export interface Call { <T>(run: () => T): T; readonly tells: readonly Tell[] }

function callOf(tells: readonly Tell[]): Call {
  const one: Tell = (open) => { for (const tell of tells) try { tell(open); } catch { /* a notice never fails the call */ } };
  return Object.assign(<T>(run: () => T): T => (tells.length === 0 ? run() : calls.run(one, run)), { tells });
}

/** For a card that may be any of these calls': every one of them hears of it. */
export function eachOf(of: Iterable<Call>): Call {
  return callOf([...of].flatMap((c) => c.tells));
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
