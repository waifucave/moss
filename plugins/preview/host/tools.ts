// A small MCP server on the plugin SDK's in-process transport (`HostModule.mcp`): `initialize`, `ping`, `tools/list`
// and `tools/call`. A tool's own failure is a result with `isError`; only an unknown method or tool is a JSON-RPC error.
// Each `tools/call` is handled inside the transport's `onmessage`, so the plugin API calls it makes act for the calling
// session (the files it may read, and `ui.send`'s caller).
import type { McpServerTransport, HostPluginApi } from "@waifucave/moss-plugin-sdk";
import type { PreviewHost } from "./index";

type ToolResult = { content: ({ type: "text"; text: string } | { type: "image"; data: string; mimeType: string })[]; isError?: boolean };
const string = { type: "string" };
const number = { type: "number" };
const frame = { frameWidth: { type: "integer", minimum: 1 }, frameHeight: { type: "integer", minimum: 1 } };
function tool(name: string, description: string, fields: Record<string, unknown> = {}) {
  const properties = name === "PreviewDevices" ? {} : { udid: string, ...fields };
  return { name, description, inputSchema: { type: "object", properties, required: Object.keys(properties), additionalProperties: false } };
}
export const tools = [
  tool("PreviewDevices", "List available iOS simulators with their UDIDs and boot state."),
  tool("PreviewBoot", "Start a stopped iOS simulator and wait until ready."),
  tool("PreviewInstall", "Install a Simulator build using its absolute .app path on this Mac.", { path: string }),
  tool("PreviewLaunch", "Launch an installed app by bundle identifier.", { bundle: string }),
  tool("PreviewScreenshot", "Read the current simulator screen as a PNG with pixel dimensions."),
  tool("PreviewTap", "Tap a pixel in a PreviewScreenshot. Include the screenshot dimensions in pixels.", { ...frame, x: number, y: number }),
  tool("PreviewSwipe", "Swipe between two pixels in a PreviewScreenshot. Include the screenshot dimensions in pixels.", { ...frame, fromX: number, fromY: number, toX: number, toY: number }),
  tool("PreviewType", "Type plain US-ASCII text into the focused simulator field.", { text: string }),
  tool("PreviewKey", "Press a navigation key, Enter, Escape, Tab or Backspace.", { code: string }),
];

export async function runPreview(host: PreviewHost, caller: HostPluginApi["tools"], name: string, a: unknown): Promise<ToolResult> {
  const text = (value: string): ToolResult => ({ content: [{ type: "text", text: value }] });
  if (name === "PreviewDevices") return text(JSON.stringify(await host.devices()));
  if (name === "PreviewScreenshot") {
    const { data, width, height } = await host.screenshot(a);
    return { content: [{ type: "text", text: JSON.stringify({ frameWidth: width, frameHeight: height }) }, { type: "image", data, mimeType: "image/png" }] };
  }
  const commands = { PreviewInstall: "install", PreviewLaunch: "launch", PreviewTap: "tap", PreviewSwipe: "swipe", PreviewType: "type", PreviewKey: "key" } as const;
  const invoke = async () => {
    if (name === "PreviewBoot") {
      if (!caller) throw new Error("A coding session is required to boot a simulator.");
      return host.boot(a, (await caller.currentCaller()).sessionId);
    }
    if (!Object.hasOwn(commands, name)) throw new Error("Unknown simulator command");
    const command = commands[name as keyof typeof commands];
    if (command !== "install" && command !== "launch") {
      const state = await host.fetchTool();
      if (state.kind !== "ready") throw new Error(state.kind === "mac-only" ? "Simulator input requires an Apple silicon Mac." : state.error ?? "Simulator input is unavailable.");
    }
    return host[command](a);
  };
  const result = await invoke();
  return result.ok ? text("Done") : { ...text(result.message), isError: true };
}

export async function servePreview(transport: McpServerTransport, host: PreviewHost, caller: HostPluginApi["tools"]) {
  return serveMcp(transport, { name: "preview", version: "0.1.0", tools, call: (name, args) => runPreview(host, caller, name, args) });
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
