// A small MCP server on the plugin SDK's in-process transport (`HostModule.mcp`): `initialize`, `ping`, `tools/list`
// and `tools/call`. A tool's own failure is a result with `isError`; only an unknown method or tool is a JSON-RPC error.
// Each `tools/call` is handled inside the transport's `onmessage`, so the plugin API calls it makes act for the calling
// session (the files it may read, and `ui.send`'s caller).
//
// One tool, `Simulator`, with its verb in `do`. An engine that is updated starts anew and lists its tools again to every session, and it refuses a name
// that isn't listed before it reaches a plugin: the nine names this tool had before need no answer here.
import type { McpServerTransport, HostPluginApi } from "@waifucave/moss-plugin-sdk";
import { Refusal, type Args, type Content, type Simulators } from "./simulator";

type ToolResult = { content: Content[]; isError?: boolean };
type Field = { type: string; enum?: readonly string[]; description?: string; items?: unknown; maximum?: number; minimum?: number };

export const DO = ["list", "start", "stop", "open", "read", "picture", "tap", "swipe", "path", "type", "key", "button", "rotate", "appearance", "link"] as const;
const FIELDS: Record<keyof Args, Field> = {
  do: { type: "string", enum: DO },
  simulator: { type: "string", description: "Its id (the first 8 characters do) or its name. Without it: the one this session uses, or the only one running." },
  name: { type: "string", description: "The name of one element, as read gives it. For read, tap, swipe and type." },
  kind: { type: "string", description: "The element's kind, when several have the name." },
  x: { type: "number" },
  y: { type: "number" },
  toX: { type: "number" },
  toY: { type: "number" },
  value: { type: "string", description: "What the verb takes: see each verb." },
  hold: { type: "number", minimum: 0, maximum: 10, description: "Seconds: a long press with tap, a wait before the finger moves with swipe, a long press of a button." },
  times: { type: "integer", minimum: 1, maximum: 50, description: "How often, with tap, key and button: 2 is a double tap." },
  clear: { type: "boolean", description: "With type: empty the field first." },
  paths: { type: "array", description: "With path: one or two fingers, each a list of [x, y] or [x, y, ms from the start].", items: { type: "array", items: { type: "array", items: { type: "number" } } } },
  from: { type: "integer", minimum: 0, description: "Go on in a list that was cut." },
  take: { type: "boolean", description: "Use a simulator another session is using." },
  then: { type: "string", enum: ["read", "picture"], description: "Answer with the screen as well, once it has come to rest." },
};

const DESCRIPTION = `Uses an iOS simulator on this Mac: reads its screen as text, touches it and types. do is one of:
- list, start, stop: the simulators. start without simulator picks a stopped iPhone.
- open: value is the full path of a built .app (installs and opens it) or a bundle id. link: opens the link in value.
- read: every element on the screen, a line each: kind, "name", = value, x,y of its top left corner, width x height, states. An open keyboard is one line. With name, that element and what is in it; with x and y, what is there.
- picture: the screen as a picture, one pixel for each point; value "full" for all pixels. For colors and looks; use read to find things.
- tap: a name, or x and y. The name has to fit exactly one element. swipe: value up, down, left or right is the way the finger goes, or toX and toY; from a name, x and y, or the middle. path: any way of one or two fingers.
- type: the text in value, into the focused field or the one named. key: such as "Enter" or "cmd+a". button: home, lock, volume-up, volume-down, action, apps, keyboard, notifications.
- rotate: portrait, landscape-left, landscape-right, upside-down. appearance: light, dark.
Places are points of the screen as it is seen. Give then: "read" with an action to see what it did without another call.`;

export const tools = [{ name: "Simulator", description: DESCRIPTION, inputSchema: { type: "object", properties: FIELDS, required: ["do"], additionalProperties: false } }];

/** The call's fields, or one sentence that says which is wrong. */
export function argsOf(raw: unknown): Args {
  const a = typeof raw === "object" && raw !== null ? raw as Record<string, unknown> : {};
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(a)) {
    if (v === undefined || v === null) continue;
    if (!Object.hasOwn(FIELDS, key)) throw new Refusal(`Simulator has no field ${JSON.stringify(key.slice(0, 64))}. It takes ${Object.keys(FIELDS).join(", ")}.`);
    const f = FIELDS[key as keyof Args];
    const right = f.type === "array" ? Array.isArray(v) && v.every((w) => Array.isArray(w) && w.every((p) => Array.isArray(p) && p.every((n) => typeof n === "number")))
      : f.type === "integer" ? Number.isInteger(v) : f.type === "number" ? typeof v === "number" && Number.isFinite(v) : typeof v === f.type;
    if (!right) throw new Refusal(`${key} takes ${f.type === "array" ? "one or two lists of [x, y] or [x, y, ms]" : f.type === "integer" ? "a whole number" : f.type === "boolean" ? "true or false" : `a ${f.type === "number" ? "number" : "text"}`}.`);
    if (f.enum !== undefined && !f.enum.includes(v as string)) throw new Refusal(`${key} takes one of: ${f.enum.join(", ")}.`);
    if (typeof v === "number" && ((f.minimum !== undefined && v < f.minimum) || (f.maximum !== undefined && v > f.maximum))) throw new Refusal(`${key} takes ${f.minimum}${f.maximum === undefined ? " or more" : ` to ${f.maximum}`}.`);
    out[key] = v;
  }
  if (out.do === undefined) throw new Refusal(`Simulator takes do, one of: ${DO.join(", ")}.`);
  return out as unknown as Args;
}

export async function runSimulator(simulators: Simulators, caller: HostPluginApi["tools"], raw: unknown): Promise<ToolResult> {
  try {
    const args = argsOf(raw);
    if (!caller) throw new Refusal("Simulator is used from a session.");
    return { content: await simulators.call(args, (await caller.currentCaller()).sessionId) };
  } catch (err) {
    return { content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }], isError: true };
  }
}

export async function serveSimulator(transport: McpServerTransport, simulators: Simulators, caller: HostPluginApi["tools"]) {
  return serveMcp(transport, { name: "preview", version: "0.2.0", tools, call: (_name, args) => runSimulator(simulators, caller, args) });
}

export const PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"] as const;

type Id = string | number;
const isId = (v: unknown): v is Id => typeof v === "string" || (typeof v === "number" && Number.isFinite(v));

export async function serveMcp(transport: McpServerTransport, o: { name: string; version: string; instructions?: string; tools: typeof tools; call(name: string, args: unknown): Promise<ToolResult> }): Promise<void> {
  const reply = (id: Id, body: { result: unknown } | { error: { code: number; message: string } }) => void transport.send({ jsonrpc: "2.0", id, ...body }).catch(() => {});
  transport.onmessage = (m) => {
    const method = typeof m.method === "string" ? m.method : undefined;
    const params = (m.params !== null && typeof m.params === "object" ? m.params : {}) as Record<string, unknown>;
    if (!isId(m.id)) return;
    const id = m.id;
    switch (method) {
      case "initialize": {
        const asked = typeof params.protocolVersion === "string" ? params.protocolVersion : undefined;
        const version = asked !== undefined && (PROTOCOL_VERSIONS as readonly string[]).includes(asked) ? asked : PROTOCOL_VERSIONS[0];
        reply(id, { result: { protocolVersion: version, capabilities: { tools: {} }, serverInfo: { name: o.name, version: o.version }, ...(o.instructions === undefined ? {} : { instructions: o.instructions }) } });
        return;
      }
      case "ping":
        reply(id, { result: {} });
        return;
      case "tools/list":
        reply(id, { result: { tools: o.tools } });
        return;
      case "tools/call": {
        const name = typeof params.name === "string" ? params.name : "";
        if (!o.tools.some((t) => t.name === name)) {
          reply(id, { error: { code: -32602, message: `unknown tool: ${name.slice(0, 64)}` } });
          return;
        }
        void o.call(name, params.arguments ?? {}).then(
          (result) => reply(id, { result }),
          (err: unknown) => reply(id, { result: { content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }], isError: true } }),
        );
        return;
      }
      default:
        reply(id, { error: { code: -32601, message: `unknown method: ${(method ?? "(none)").slice(0, 64)}` } });
    }
  };
  await transport.start();
}
