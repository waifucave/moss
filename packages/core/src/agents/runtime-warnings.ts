// What the runtime tells the person by itself (`system/informational` of level `warning`: a conversation that can no longer be saved, a saved mode that
// wasn't applied, a hook's own words). It says what it finds at its start each time it starts, and a session's runtime starts often: those are said once.
// A window draws one as a line of its own: a `continuity_warning` of this kind.
import { boundContinuityWarningText } from "../projector/terminal";

export const RUNTIME_NOTICE = "runtime_notice";

/** Windows: the runtime's word on a file rule's spelling, one for each. MOSS sets hundreds of rules, whose spelling it answers for itself. */
const ABOUT_A_RULE = /^The (?:allow|ask|deny) rule [^]* may not hold where it was meant to: /;

/** The words of a warning about the session itself; an agent's own is its call's. */
export function runtimeWarningOf(raw: unknown): string | undefined {
  const m = raw as { type?: unknown; subtype?: unknown; level?: unknown; content?: unknown; parent_tool_use_id?: unknown; prevent_continuation?: unknown } | null;
  if (m?.type !== "system" || m.subtype !== "informational" || m.level !== "warning" || typeof m.content !== "string") return undefined;
  // A turn a hook held: MOSS's own do that too, and tell what there is to tell themselves.
  if (m.prevent_continuation === true) return undefined;
  if (typeof m.parent_tool_use_id === "string" && m.parent_tool_use_id !== "") return undefined;
  const text = m.content.trim();
  return text === "" || ABOUT_A_RULE.test(text) ? undefined : boundContinuityWarningText(text);
}

const KEPT = 64;

/** One session's: whether a warning is said, which one from an earlier start of its runtime isn't. */
export class RuntimeWarnings {
  readonly #before = new Set<string>();
  readonly #now = new Set<string>();

  says(text: string): boolean {
    const again = this.#before.delete(text);
    this.#now.add(text);
    if (this.#now.size > KEPT) this.#now.delete(this.#now.values().next().value!);
    return !again;
  }

  /** The runtime ended. */
  over(): void {
    this.#before.clear();
    for (const t of this.#now) this.#before.add(t);
  }
}
