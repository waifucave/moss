// Which steps' commands still run in the background, so that their lines lead to what they print: `session.tasks` names the step that
// started each. Read when what the session waits on moved or another command's step ended, never on a timer. A command that is over, or one
// nobody names a step for (an older MOSS runs it), is not among them, so no line leads to nothing.
import type { CoreClient } from "@waifucave/moss-plugin-sdk/ui";
import { useEffect, useMemo, useState } from "react";
import type { ConversationItem } from "./types";

/** How long the changes of a busy moment gather before the list is read. */
export const GATHER = { ms: 200 };

/** What moves when a command may have begun or ended: the steps that ran one and are over, and the ends told. */
export const commandMoves = (items: readonly ConversationItem[]): number =>
  items.reduce((n, i) => n + (i.kind === "tool" ? Number(i.call.command !== undefined && i.call.status !== "running" && i.call.status !== "waiting") : Number(i.kind === "task-notification")), 0);

/** By the step's call, the task that runs. `running`: how many commands the session itself counts. */
export function useLiveCommands(core: CoreClient | undefined, session: string, running: number, moves: number): ReadonlyMap<string, string> | undefined {
  const [got, setGot] = useState<{ session: string; live: string } | undefined>(undefined);
  const on = core !== undefined && running > 0;
  useEffect(() => {
    if (!on) return setGot(undefined);
    let live = true;
    const wait = setTimeout(() => void core.call("session.tasks", { id: session }).then((r) => {
      const now = (r as { tasks: { id: string; state: string; output?: boolean; step?: string }[] }).tasks.filter((t) => t.state === "running" && t.output === true && t.step !== undefined);
      const text = JSON.stringify(now.map((t) => [t.step, t.id]));
      if (live) setGot((was) => (was?.session === session && was.live === text ? was : { session, live: text }));
    }).catch(() => { if (live) setGot(undefined); }), GATHER.ms);
    return () => { live = false; clearTimeout(wait); };
  }, [core, session, on, running, moves]);
  const text = on && got?.session === session && got.live !== "[]" ? got.live : undefined;
  return useMemo(() => (text === undefined ? undefined : new Map(JSON.parse(text) as [string, string][])), [text]);
}
