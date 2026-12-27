// A bot side on the real bot driver over a runtime the test plays: what the model is given, what it writes and calls, frame by frame. No runtime is started
// and no model asked.
import type { MessageReplyOn } from "@waifucave/moss-protocol";
import { botDriverFactory, type BotDriverDeps } from "../../../runtime-sdk/turn-loop/driver";
import { TOOL_USE_ID_META } from "../../../runtime-sdk/turn-loop/servers";
import { catalogPointDecl } from "../../../../../plugin-sdk/src/catalogs/index";
import { FakeClock } from "../../../contracts/fakes/clock";
import { FakePluginRegistry } from "../../../contracts/fakes/plugin-registry";
import { mainSessionIdFor } from "../../../sessions/ids";
import { conversationPage } from "../../../sessions/conversation-page";
import type { WireEvent } from "../../../sessions/wire";
import { BotProviderConsent } from "../../provider-consent";
import { botManifest, pluginFromFolder, tempDir, writePlugin } from "../../tests/fixtures";
import { createBotSide, type BotSide } from "../../wiring";
import { personMessages } from "../host";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const LUNA = mainSessionIdFor("luna");
export async function until(what: string, ok: () => boolean, ms = 4_000): Promise<void> {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error(`timed out waiting for: ${what}`);
    await new Promise((r) => setTimeout(r, 3));
  }
}

interface Opened { systemPrompt?: unknown; mcpServers?: Record<string, unknown>; hooks?: Record<string, { hooks: ((input: unknown, id: string | undefined, o: { signal: AbortSignal }) => Promise<unknown>)[] }[]>; abortController?: AbortController }

export class Model {
  /** Every input it was given. */
  readonly seen: string[] = [];
  options: Opened = {};
  opened = 0;
  #frames: Record<string, unknown>[] = [];
  #wake: (() => void) | undefined;
  #ended = false;
  #calls = 0;

  readonly query = ((args: { prompt: AsyncIterable<string>; options: Opened }) => {
    this.options = args.options;
    this.opened++;
    this.#ended = false;
    this.#frames = [];
    const self = this;
    const end = (): void => { self.#ended = true; self.#wake?.(); };
    args.options.abortController?.signal.addEventListener("abort", end, { once: true });
    void (async () => { for await (const text of args.prompt) { this.seen.push(text); this.frame({ type: "system", subtype: "init" }); this.stream({ type: "message_start" }); } end(); })();
    const it: AsyncIterator<unknown> & AsyncIterable<unknown> = {
      async next() {
        for (;;) {
          const f = self.#frames.shift();
          if (f !== undefined) return { done: false, value: f };
          if (self.#ended) return { done: true, value: undefined };
          await new Promise<void>((r) => { self.#wake = r; });
        }
      },
      return: async () => ({ done: true, value: undefined }),
      [Symbol.asyncIterator]() { return this; },
    };
    return Object.assign(it, { interrupt: async () => { self.frame({ type: "result", subtype: "success", is_error: false, result: "interrupted", interrupted: true, usage: {} }); }, clearQueuedInput: async () => ({ cleared: 0 }), stopTask: async () => {}, setModel: async () => {} });
  }) as unknown as NonNullable<BotDriverDeps["query"]>;

  frame(f: Record<string, unknown>): void {
    this.#frames.push({ uuid: crypto.randomUUID(), session_id: "s", parent_tool_use_id: null, ...f });
    const w = this.#wake;
    this.#wake = undefined;
    w?.();
  }
  stream(event: Record<string, unknown>): void { this.frame({ type: "stream_event", event }); }

  /** Words in its own turn, as they come and whole. */
  writes(text: string): void {
    this.stream({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
    this.stream({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } });
    this.frame({ type: "assistant", message: { id: crypto.randomUUID(), role: "assistant", model: "m", content: [{ type: "text", text }], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } } });
  }

  /** It begins to write a call; the returned id is for `call`. */
  begins(name: string, json: string, size = 9, index = 1): string {
    const id = `call_${++this.#calls}`;
    this.stream({ type: "content_block_start", index, content_block: { type: "tool_use", id, name, input: {} } });
    for (let i = 0; i < json.length; i += size) this.stream({ type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: json.slice(i, i + size) } });
    return id;
  }

  /** It calls a core tool: what it is answered, and whether the turn ends there. */
  async call(name: string, input: Record<string, unknown>, id = `call_${++this.#calls}`): Promise<{ text: string; isError: boolean; ends: boolean }> {
    this.frame({ type: "assistant", message: { id: crypto.randomUUID(), role: "assistant", model: "m", content: [{ type: "tool_use", id, name, input }], stop_reason: "tool_use", usage: { input_tokens: 1, output_tokens: 1 } } });
    const server = this.options.mcpServers?.["moss_core"] as { instance: { callTool(n: string, a: unknown, x?: unknown): Promise<{ content: { text: string }[]; isError: boolean }> } };
    const r = await server.instance.callTool(name, input, { _meta: { [TOOL_USE_ID_META]: id } });
    const text = r.content[0]!.text;
    let ends = false;
    for (const m of this.options.hooks?.["PostToolUse"] ?? []) for (const h of m.hooks) {
      const out = await h({ hook_event_name: "PostToolUse", tool_name: name, tool_input: input, tool_response: text, tool_use_id: id, session_id: "s", transcript_path: "", cwd: "/" }, id, { signal: new AbortController().signal }) as { continue?: boolean } | undefined;
      if (out?.continue === false) ends = true;
    }
    this.frame({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: text, is_error: r.isError }] } });
    return { text, isError: r.isError, ends };
  }

  ends(text = "", more: Record<string, unknown> = {}): void { this.frame({ type: "result", subtype: "success", is_error: false, result: text, usage: { input_tokens: 1, output_tokens: 1 }, ...more }); }
}

export interface Talk { home: string; clock: FakeClock; model: Model; side: BotSide; live: { type: string; [k: string]: unknown }[]; close(): Promise<void>; page(): WireEvent[]; ended(): number; tell(text: string, answers?: string, on?: MessageReplyOn): Promise<{ seq: number }>; turnOver(n: number): Promise<void> }

export async function talk(o: { home?: string; clock?: FakeClock; model?: Model; way?: "before"; deps?: Partial<BotDriverDeps>; follow?: boolean; botModel?: string; side?: Partial<Parameters<typeof createBotSide>[0]> } = {}): Promise<Talk> {
  const home = o.home ?? tempDir("own-thread-"), clock = o.clock ?? new FakeClock(), model = o.model ?? new Model();
  const luna = writePlugin(tempDir("own-thread-plugins-"), "luna", { "moss.json": botManifest("luna", "Luna", { model: { default: o.botModel ?? "winter-test/calls" } }), "bot/instructions.md": "You are Luna." });
  const registry = new FakePluginRegistry({ catalog: catalogPointDecl, plugins: (await pluginFromFolder(luna)).inputs });
  let side: BotSide | undefined;
  const drivers = botDriverFactory({
    home, query: model.query, spawn: (() => { throw new Error("no runtime in this test"); }) as never, log: () => {}, stopGraceMs: 200,
    canUseTool: () => async (_n, input) => ({ behavior: "allow", updatedInput: input as Record<string, unknown> }), sandbox: () => ({ enabled: false }),
    ...(o.way === "before" ? {} : { messages: personMessages(() => side!) }),
    ...o.deps,
  });
  side = createBotSide({
    home, computer: "Studio", registry, drivers, clock, defaultModel: () => ({ model: "winter-test/calls" }),
    providerConsent: new BotProviderConsent({ grants: { has: () => true, held: () => false, hold: () => {}, lift: () => {}, ensure: async () => ({ allowed: true, by: "grant" }) } }),
    ...o.side,
  });
  await side.start();
  const s = side, live: Talk["live"] = [];
  s.host.onTransient(LUNA, (e) => { live.push(e); });
  if (o.follow === true) s.host.follows(LUNA);
  const ended = () => s.host.history(LUNA).filter((r) => r.type === "turn_ended").length;
  return {
    home, clock, model, side: s, live, ended, close: () => s.close(),
    page: () => { const stands = s.host.standing(LUNA)!; return conversationPage(s.host, LUNA, { limit: 200 }, { kind: "bot", sealed: true, stands, answered: (m) => s.host.message(LUNA, m) }, 200).events; },
    tell: (text, answers, on) => s.host.sendUser(LUNA, { text, device: "d_1", sentAt: clock.now(), clientMessageId: crypto.randomUUID(), ...(answers === undefined ? {} : { answers }), ...(on === undefined ? {} : { answersOn: on }) }),
    turnOver: (n) => until(`turn ${n} to end`, () => ended() >= n),
  };
}
export const logText = (home: string): string => { const f = join(home, "transcripts", `${LUNA}.jsonl`); return existsSync(f) ? readFileSync(f, "utf8") : ""; };
