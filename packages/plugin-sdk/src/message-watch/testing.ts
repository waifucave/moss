// A `MessageWatch` with a clock and a service of the test's own (`@waifucave/moss-plugin-sdk/message-watch/testing`): nothing is asked of anybody.
import type { OwnToolAnswer, TriggerCame } from "../api/plugin-api";
import { MessageWatch, type KeptWatch, type MessageSource } from "./index";

export interface Asked { tool: string; input: Record<string, unknown>; at: number }

/** `answer` is the service. `start` a second time is a restart: what was kept is all that is left. */
export function watchWorld<F, M>(source: () => MessageSource<F, M>, answer: (tool: string, input: Record<string, unknown>) => OwnToolAnswer) {
  let now = Date.parse("2026-12-20T09:00:00Z"), disk = "{}";
  let timers: { at: number; fn: () => void }[] = [];
  const asked: Asked[] = [], runs: { routine: string; text: string; at: number; came?: TriggerCame }[] = [], logs: string[] = [];
  const o = { fire: undefined as undefined | ((routine: string) => void) };
  let watch: MessageWatch<F, M>;
  const after = (ms: number, fn: () => void): (() => void) => { const t = { at: now + ms, fn }; timers.push(t); return () => { timers = timers.filter((x) => x !== t); }; };
  const start = (): void => {
    timers = [];
    watch = new MessageWatch<F, M>({
      source: source(), now: () => now, wait: async () => {},
      read: async (tool, input) => { asked.push({ tool, input, at: now }); return answer(tool, input); },
      after,
      fire: async (routine, text, came) => { o.fire?.(routine); runs.push({ routine, text, at: now, ...(came === undefined ? {} : { came }) }); },
      kept: { read: () => JSON.parse(disk) as Record<string, KeptWatch<M>>, write: (all) => { disk = JSON.stringify(all); } },
      log: (line) => logs.push(line),
    });
  };
  start();
  const settle = async (): Promise<void> => { for (let i = 0; i < 60; i++) await Promise.resolve(); };
  /** Time goes on, look by look. */
  const pass = async (ms: number): Promise<void> => {
    const end = now + ms;
    for (;;) {
      await settle();
      const next = timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
      if (next === undefined) break;
      timers = timers.filter((t) => t !== next);
      now = Math.max(now, next.at);
      next.fn();
    }
    now = end;
  };
  /** The computer sleeps so long: nothing runs meanwhile. */
  const skip = (ms: number): void => { now += ms; };
  return { skip, get watch() { return watch; }, asked, runs, logs, o, start, pass, after, now: () => now, disk: () => disk, looks: (tool: string) => asked.filter((a) => a.tool === tool) };
}
export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
