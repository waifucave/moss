// What fills a coding session's context, as its agent last said it at a turn's end or after its conversation was made short: kept beside the
// session (its folder of diffs, which goes along when it moves and goes when it is deleted), so the numbers are there while no agent runs.
// Names and counts alone, never what was read.
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join, sep } from "node:path";
import type { ContextUsage } from "@waifucave/clover-agent-sdk";
import { SessionContextFill, type SessionContextItem } from "@waifucave/moss-protocol";
import { diffDirPath } from "../diffs/store";
import { writeJsonAtomic } from "./atomic-file";

/** The driver's event that carries it to the host; `fill: null`: what was kept no longer holds. */
export const CONTEXT_EVENT = "agent_context";
const ITEMS_MAX = 1_000;
const NAME_MAX = 300;

const file = (home: string, session: string): string => join(diffDirPath(home, session), "context.json");

/** The runtime's answer as it is kept: a path under the person's home written short, long lists cut at their smallest. */
export function fillOf(u: ContextUsage, home = homedir()): SessionContextFill {
  const list = (items: readonly { name: string; tokens: number; server?: string }[]): SessionContextItem[] =>
    [...items].sort((a, b) => b.tokens - a.tokens).slice(0, ITEMS_MAX).map((i) => ({ name: (i.name.startsWith(home + sep) ? `~${i.name.slice(home.length)}` : i.name).slice(0, NAME_MAX), tokens: i.tokens, ...(i.server === undefined ? {} : { server: i.server.slice(0, NAME_MAX) }) }));
  const { mcpTools, deferredMcpTools, memoryFiles, agents, skills } = u.items;
  return {
    window: u.window, tokens: u.tokens, measured: u.counted > 0, parts: { ...u.parts }, deferred: { ...u.deferred },
    items: { mcpTools: list(mcpTools), deferredMcpTools: list(deferredMcpTools), memoryFiles: list(memoryFiles), agents: list(agents), skills: list(skills) },
  };
}

export interface KeptContext { at: number; fill: SessionContextFill }

/** Keeps what the agent said, or forgets what was kept when it said nothing that can be read. */
export function keepContext(home: string, session: string, said: unknown, at: number): void {
  const fill = SessionContextFill.safeParse(said);
  if (!fill.success) return rmSync(file(home, session), { force: true });
  mkdirSync(diffDirPath(home, session), { recursive: true, mode: 0o700 });
  writeJsonAtomic(file(home, session), { at, fill: fill.data }, { mode: 0o600 });
}

/** A session's window, wherever it is asked: what its runtime said, while it runs on the model that was said of (or here nobody knows which);
 *  before that, and for another model, what the catalog says. */
export function windowOf(said: Pick<SessionContextFill, "model" | "window"> | undefined, model: string | undefined, catalog?: (model: string) => number | undefined): number | undefined {
  if (said !== undefined && (model === undefined || said.model === undefined || said.model === model)) return said.window;
  return model === undefined ? undefined : catalog?.(model);
}

export function keptContext(home: string, session: string): KeptContext | undefined {
  try {
    const kept = JSON.parse(readFileSync(file(home, session), "utf8")) as { at?: unknown; fill?: unknown };
    const fill = SessionContextFill.safeParse(kept.fill);
    return fill.success && typeof kept.at === "number" ? { at: kept.at, fill: fill.data } : undefined;
  } catch { return undefined; }
}
