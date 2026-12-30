/** The same next step for a path, an old call with a target, a tab or a tool found by search. */
export function attachFirst(name: string): string {
  return `That is on ${name}. Call attach_environment with ${name} first.`;
}

/** The tools whose call runs where the session is attached and has no field for an environment: the runtime's own shell and file tools. */
const NO_ENVIRONMENT_FIELD: ReadonlySet<string> = new Set(["Bash", "PowerShell", "Monitor", "Read", "Write", "Edit", "Glob", "Grep", "NotebookEdit", "apply_patch"]);

/** Why a call to one of them that names an environment in a field is refused, or undefined. The runtime reads no such field, so the call would run
 *  where the session is without a word. `next`: what to do instead, given what the field says. */
export function environmentFieldRefusal(tool: string, input: unknown, next?: (named: string) => string): string | undefined {
  if (!NO_ENVIRONMENT_FIELD.has(tool) || input === null || typeof input !== "object") return undefined;
  for (const field of ["computer", "environment_id", "environment"]) {
    const v = (input as Record<string, unknown>)[field];
    if (v === undefined || v === null || v === "") continue;
    const what = typeof v === "string" && next !== undefined ? `${next(v.trim())} ` : "";
    return `Nothing ran: no call names an environment in a field. ${what}Make the call without ${field}.`;
  }
  return undefined;
}

/** Keep old calls readable without advertising a target in the model's schema. */
export function withoutTarget(schema: Record<string, unknown>): Record<string, unknown> {
  const { environment_id: _old, ...properties } = schema.properties as Record<string, unknown>;
  return { ...schema, properties };
}
