// What an agent a session sent off does belongs to the turn that sent it: the call that did is kept while the act is judged and run, so the safety reviewer,
// here or on the environment the act goes to, is told what that turn had been asked (`daemon-parts.ts`'s `askedOf`), not what the session was told since.
import { AsyncLocalStorage } from "node:async_hooks";

const acting = new AsyncLocalStorage<{ session: string; by: string }>();
/** Runs an act of `session`'s agent sent off by the call (or, of many at once, the task) `by`; undefined: the act is the session's own. */
export const underSentOff = <T>(session: string, by: string | undefined, run: () => T): T => (by === undefined ? run() : acting.run({ session, by }, run));
/** What sent off the agent of `session` whose act this is; undefined: the act is the session's own. */
export function sentOffNow(session: string): string | undefined {
  const now = acting.getStore();
  return now?.session === session ? now.by : undefined;
}

type Called = (name: string, args: Record<string, unknown>, extra?: { _meta?: Record<string, unknown> }) => unknown;
/** An in-process server whose calls run under the agent that made them, by `of`. */
export function sentOffServer<S>(server: S, session: string, of: (extra: { _meta?: Record<string, unknown> } | undefined) => string | undefined): S {
  const own = (server as { instance?: { callTool?: Called } }).instance;
  if (own === undefined || typeof own.callTool !== "function") return server;
  const callTool: Called = (name, args, extra) => underSentOff(session, of(extra), () => own.callTool!(name, args, extra));
  return { ...server, instance: Object.assign(Object.create(own) as object, { callTool }) };
}
