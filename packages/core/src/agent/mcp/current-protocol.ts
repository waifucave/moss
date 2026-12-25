// The current MCP protocol (2026-07-28) as MOSS's own client speaks it to a plugin's remote and stdio servers. It has no handshake and
// no session: each request says its version, who asks and what the client can do in its `_meta`, and over HTTP its headers repeat the
// method and the name. A server from before it (2025-11-25 and earlier) is spoken to with `initialize`, as always; which of the two a
// server speaks is asked once, with `server/discover` (the protocol's own probe), and kept for as long as MOSS runs.
//
// What the client says it can do, on each request that may use it: the tasks extension (`io.modelcontextprotocol/tasks`, long work the
// server hands back as a task; `runtime-sdk/turn-loop/connector-tasks.ts`) and questions to the person in a form or as a page to open.
import { showsPages } from "../../mcp-apps/resource";

export const CURRENT_PROTOCOL = "2026-07-28";
export const TASKS_EXTENSION = "io.modelcontextprotocol/tasks";

const META = "io.modelcontextprotocol/";
export const VERSION_META = `${META}protocolVersion`;
/** Where a server of the current protocol introduces itself, on its results. */
export const SERVER_INFO_META = `${META}serverInfo`;

/** The protocol's own error codes: an answer with one of them comes from a server that speaks the current protocol. */
export const HEADER_MISMATCH = -32020;
export const MISSING_CAPABILITY = -32021;
export const UNSUPPORTED_VERSION = -32022;
const OWN_CODES: ReadonlySet<unknown> = new Set([HEADER_MISMATCH, MISSING_CAPABILITY, UNSUPPORTED_VERSION]);
export const isCurrentError = (code: unknown): boolean => OWN_CODES.has(code);

/** `params` with what each request of the current protocol carries. `tasks`: the caller can wait for a task and for the person; `pages`: it can be
 *  shown a tool's page (MCP Apps). */
export function currentParams(params: Record<string, unknown>, client: { name: string; version: string }, { tasks = false, pages = false }: { tasks?: boolean; pages?: boolean } = {}): Record<string, unknown> {
  const extensions = { ...(tasks ? { [TASKS_EXTENSION]: {} } : {}), ...(pages ? showsPages() : {}) };
  const own = typeof params._meta === "object" && params._meta !== null ? params._meta as Record<string, unknown> : {};
  return {
    ...params,
    _meta: {
      ...own,
      [VERSION_META]: CURRENT_PROTOCOL,
      [`${META}clientInfo`]: client,
      [`${META}clientCapabilities`]: { ...(tasks ? { elicitation: { form: {}, url: {} } } : {}), ...(tasks || pages ? { extensions } : {}) },
    },
  };
}

/** Headers of a message beside its body (`x-mcp-header`): on the message itself, where its JSON never shows them. */
export const PARAM_HEADERS = Symbol("mcp param headers");
export type WithParamHeaders = Record<string, unknown> & { [PARAM_HEADERS]?: Readonly<Record<string, string>> };

/** A value as a header may carry it: plain text as it is, anything else in the protocol's Base64 form. */
export function headerValue(value: string): string {
  const plain = /^[\x21-\x7e](?:[\x20-\x7e\t]*[\x21-\x7e])?$/.test(value) && !(value.startsWith("=?base64?") && value.endsWith("?="));
  return plain ? value : `=?base64?${Buffer.from(value.toWellFormed(), "utf8").toString("base64")}?=`;
}

/** What a request's headers repeat of its body, over HTTP; none for a message of the older protocol. */
export function currentHeaders(message: WithParamHeaders): Record<string, string> | undefined {
  const params = message.params as Record<string, unknown> | undefined;
  const version = (params?._meta as Record<string, unknown> | undefined)?.[VERSION_META];
  if (typeof version !== "string" || typeof message.method !== "string") return undefined;
  const name = message.method.startsWith("tasks/") ? params?.taskId : params?.name ?? params?.uri;
  return {
    "mcp-protocol-version": version, "mcp-method": message.method, ...(typeof name === "string" ? { "mcp-name": headerValue(name) } : {}),
    ...message[PARAM_HEADERS],
  };
}

/** Which arguments of a tool go into headers too (`x-mcp-header` in its schema), as paths. `undefined`: the tool names one wrongly, and
 *  the protocol says such a tool isn't offered. */
export function headerParams(schema: unknown): { name: string; path: string[] }[] | undefined {
  const out: { name: string; path: string[] }[] = [];
  const seen = new Set<string>();
  let wrong = false;
  const walk = (node: unknown, path: string[] | undefined, depth: number): void => {
    if (wrong || depth > 32 || typeof node !== "object" || node === null) return;
    if (Array.isArray(node)) return node.forEach((x) => walk(x, undefined, depth + 1));
    const o = node as Record<string, unknown>;
    if (Object.hasOwn(o, "x-mcp-header") && !(path === undefined && typeof o["x-mcp-header"] === "object")) {
      const name = o["x-mcp-header"];
      if (typeof name !== "string" || !/^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,100}$/.test(name) || seen.has(name.toLowerCase()) || path === undefined || path.length === 0 || !["string", "integer", "boolean"].includes(String(o.type))) { wrong = true; return; }
      seen.add(name.toLowerCase());
      out.push({ name, path });
    }
    for (const [key, value] of Object.entries(o)) {
      if (key === "properties" && typeof value === "object" && value !== null && !Array.isArray(value)) for (const [k, v] of Object.entries(value)) walk(v, path === undefined ? undefined : [...path, k], depth + 1);
      else if (key !== "x-mcp-header" && key !== "default" && key !== "enum" && key !== "const" && key !== "examples") walk(value, undefined, depth + 1);
    }
  };
  walk(schema, [], 0);
  return wrong ? undefined : out;
}

/** The headers of one call's arguments. */
export function paramHeaders(schema: unknown, input: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  for (const { name, path } of headerParams(schema) ?? []) {
    let at: unknown = input;
    for (const k of path) at = typeof at === "object" && at !== null && Object.hasOwn(at, k) ? (at as Record<string, unknown>)[k] : undefined;
    if (typeof at === "string" || typeof at === "boolean" || (typeof at === "number" && Number.isSafeInteger(at))) out[`mcp-param-${name.toLowerCase()}`] = headerValue(String(at));
  }
  return out;
}
