// Short labels for the steps in sight whose line would be a raw command or the start of what an agent was told: the row that draws one says
// so, the labels are asked for together, and a label then stands where the agent's own few words for a step do.
import { tooLong, useWorkLabels } from "@waifucave/moss-plugin-sdk/work-labels";
import type { CoreClient } from "@waifucave/moss-plugin-sdk/ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { sendsAgent } from "./tool-phrases";
import type { ToolCall } from "./types";

export interface StepLabels {
  /** By the call's id. */
  labels: ReadonlyMap<string, string>;
  /** These calls are drawn now; what comes back says they no longer are. */
  want(calls: readonly string[]): () => void;
}

/** A step whose words are raw: a command its agent gave none for, or an agent sent off with more than a line holds. */
export const isRaw = (call: ToolCall): boolean =>
  call.children === undefined && call.about === undefined && call.command !== undefined ? tooLong(call.command.trim()) : sendsAgent(call) && tooLong(call.detail ?? "");

/** The step in its label's words. The command itself stays in its opened row, and an agent's step says that it is one. */
export function labelled(call: ToolCall, labels: ReadonlyMap<string, string> | undefined): ToolCall {
  const label = labels?.get(call.callId);
  return label === undefined ? call : sendsAgent(call) ? { ...call, detail: label } : { ...call, about: label };
}

/** The labels of the steps the rows ask for. */
export function useStepLabels(core: CoreClient | undefined, session: string): StepLabels {
  const drawn = useRef(new Map<string, number>());
  const [names, setNames] = useState<readonly string[]>([]);
  const told = useRef(false), live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  // Rows come and go many at a time: told once, after them all.
  const tell = useCallback(() => {
    if (told.current) return;
    told.current = true;
    queueMicrotask(() => { told.current = false; if (live.current) setNames([...drawn.current.keys()].map((c) => `call:${c}`)); });
  }, []);
  const want = useCallback((calls: readonly string[]) => {
    for (const c of calls) drawn.current.set(c, (drawn.current.get(c) ?? 0) + 1);
    tell();
    return () => {
      for (const c of calls) { const n = drawn.current.get(c)! - 1; if (n > 0) drawn.current.set(c, n); else drawn.current.delete(c); }
      tell();
    };
  }, [tell]);
  const by = useWorkLabels(core, session, names);
  return useMemo(() => ({ labels: new Map([...by].map(([k, v]) => [k.slice("call:".length), v] as const)), want }), [by, want]);
}
