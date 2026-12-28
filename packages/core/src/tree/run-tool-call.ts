// `run_tool`'s name, the inner tool a call of it names, and the attach answer's line (`tree/run-tool.ts`): no imports, so the
// projector and the computer tools read them without the rest.

export const RUN_TOOL_NAME = "run_tool";

/** Whether a call's name is `run_tool`: its plain name, as the model sees it, or its full one on the core tools' server. */
export function isRunTool(name: string): boolean {
  return name === RUN_TOOL_NAME || name === `mcp__moss_core__${RUN_TOOL_NAME}`;
}

/** The tool and its arguments a `run_tool` call names, when it has the shape; undefined otherwise. The ONE reading of the
 *  inner tool, for every place that must see it instead of `run_tool`. */
export function innerOfRunTool(input: unknown): { tool: string; environment?: string; arguments: Record<string, unknown> } | undefined {
  if (input === null || typeof input !== "object" || Array.isArray(input)) return undefined;
  const i = input as Record<string, unknown>;
  // (`environment` is what the field was called before.)
  const environment = i.environment_id ?? i.environment;
  if (typeof i.tool !== "string" || i.tool === "" || (environment !== undefined && (typeof environment !== "string" || environment === ""))) return undefined;
  const args = i.arguments;
  if (args === null || typeof args !== "object" || Array.isArray(args)) return undefined;
  return { tool: i.tool, ...(environment === undefined ? {} : { environment }), arguments: args as Record<string, unknown> };
}

/** A `run_tool` input with the inner tool's arguments replaced (a hook's or a check's rewrite of them). */
export function withInnerArguments(input: unknown, args: Record<string, unknown>): Record<string, unknown> {
  return { ...(input as Record<string, unknown>), arguments: args };
}

/** The one line an attach answer gains when the environment has tools this one lacks (no list of them). */
export function otherToolsLine(environment: string, count: number): string | undefined {
  if (count <= 0) return undefined;
  return `${environment} has ${count} tool${count === 1 ? "" : "s"} this environment doesn't: the tool search finds ${count === 1 ? "it" : "them"} (with ${count === 1 ? "its" : "their"} input schema), and run_tool runs ${count === 1 ? "it" : "them"} there.`;
}

/** A tool's name as a row shows it: its `mcp__<server>__` prefix left off (a server name never holds `__`). */
export function shortToolName(tool: string): string {
  return tool.replace(/^mcp__(?:(?!__).)+__/, "");
}

/** The title a transcript row of a `run_tool` call shows: the inner tool (its declared title when known) "on <Environment>"; none
 *  when the input hasn't the shape. The bot's row (`projector/conversation.ts`) and a coding agent's (`agents/tool-shows.ts`). */
export function runToolRowTitle(input: unknown, titleOf?: (tool: string) => string | undefined): string | undefined {
  const inner = innerOfRunTool(input);
  if (inner === undefined) return undefined;
  const title = titleOf?.(inner.tool) ?? shortToolName(inner.tool);
  return inner.environment === undefined ? title : `${title} on ${inner.environment}`;
}
