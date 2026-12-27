// A connector's page (MCP Apps) in a bot's message, for both phones' harnesses (Android's is apps/android/engine/e2e/engine.ts): the acceptance run's
// connector, asked over MCP as any is, and the engine's own service of pages, message, doors and delivery. Only the bot's model is played: told
// "show me the page" it calls the connector's Press and sends the person what that drew. What the page's button tells the bot comes back as a turn.
import { join, resolve } from "node:path";
import { mcpAppFixture, PRESS_WORDS } from "../../../../scripts/acceptance/mcp-app-fixture";

const core = join(resolve(import.meta.dir, "../../../.."), "packages/core");
const { pageResult } = await import(join(core, "src/mcp-apps/bridge")) as typeof import("../../../../packages/core/src/mcp-apps/bridge");
type Pages = Pick<import("../../../../packages/core/src/mcp-apps/service").McpAppsService, "bind" | "sent">;
type Say = (session: string, m: { text: string; page: { callId: string; from: string } }) => Promise<unknown>;

export const SHOW_THE_PAGE = "show me the page";

export class ConnectorPageHarness {
  readonly #app = mcpAppFixture({ name: "walks", tools: "app" });
  #mcp: string | undefined;
  #n = 0;
  #told = 0;

  async #ask<T>(method: string, params: Record<string, unknown>): Promise<T> {
    if (this.#mcp === undefined && method !== "initialize") {
      await this.#ask("initialize", { protocolVersion: "2025-06-18", clientInfo: { name: "harness", version: "1" }, capabilities: { extensions: { "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] } } } });
    }
    const r = await fetch(this.#app.url, { method: "POST", headers: { "content-type": "application/json", ...(this.#mcp === undefined ? {} : { "mcp-session-id": this.#mcp }) }, body: JSON.stringify({ jsonrpc: "2.0", id: ++this.#n, method, params }) });
    this.#mcp ??= r.headers.get("mcp-session-id") ?? undefined;
    const m = await r.json() as { result?: T; error?: { message: string } };
    if (m.result === undefined) throw new Error(`${method}: ${m.error?.message ?? r.status}`);
    return m.result;
  }

  /** A turn of a bot of the harness's, when it is about the page; false: it is another turn. */
  async turn(input: { from?: string; text?: string }, o: { session: string; pages: Pages; say: Say; record(e: { type: string; [k: string]: unknown }): void }): Promise<boolean> {
    if (input.from === "plugin" && String(input.text).includes(PRESS_WORDS)) { this.#told += 1; return true; }
    if (String(input.text ?? "").trim() !== SHOW_THE_PAGE) return false;
    const { tools } = await this.#ask<{ tools: { name: string; _meta?: { ui?: { resourceUri?: string } } }[] }>("tools/list", {}), resourceUri = tools.find((t) => t.name === "Press")!._meta!.ui!.resourceUri!;
    const callId = `harness_page_${++this.#n}`, drawn = await this.#ask<{ content: { type: string; text: string }[] }>("tools/call", { name: "Press", arguments: {} });
    o.record({ type: "tool_call", threadId: "main", callId, name: "mcp__walks__Press", argsJson: "{}" });
    const app = o.pages.bind(o.session, callId, {
      pluginId: "walks", server: "walks", tool: "Press", resourceUri, input: {}, result: pageResult(drawn.content, false), hears: true,
      listTools: async () => tools,
      readResource: async (uri) => (await this.#ask<{ contents: { uri: string; mimeType?: string; text?: string }[] }>("resources/read", { uri })).contents,
      approve: async () => ({ allowed: false, message: "this page calls no tool" }), callTool: async () => { throw new Error("this page calls no tool"); },
    });
    o.record({ type: "tool_result", threadId: "main", callId, output: drawn.content[0]!.text, isError: false, app });
    const from = await o.pages.sent(o.session, callId);
    if (from === undefined) throw new Error("the engine has no such page");
    await o.say(o.session, { text: "Here is the page.", page: { callId, from } });
    return true;
  }

  /** How often its button told the bot something. */
  told(): number { return this.#told; }
  stop(): void { this.#app.stop(); }
}
