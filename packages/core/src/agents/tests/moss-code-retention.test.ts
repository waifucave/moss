// MOSS's coding agent on Claude Opus 5.6, for an organisation that allows no data retention (`model-retention.ts`): the real runtime against a stand-in
// for Anthropic's address that refuses Opus 5.6 as the API does (https://platform.claude.com/docs/en/api/errors#data-retention-required).
import { afterEach, expect, test } from "bun:test";
import type { Options, SpawnClaudeCodeProcess } from "@waifucave/clover-agent-sdk";
import { MOSS_CODE_ID, MossCodeBackend } from "../moss-code/backend";
import { botChildFor } from "../bot-child";
import { DATA_RETENTION_TEXT } from "../../model-retention";
import { failureWords } from "../../projector/failure-words";
import { buildCoreBrand } from "../../runtime-sdk/brand";
import { runtimeModelId } from "../../runtime-sdk/model-tag";
import { describeWithEmbeddedRuntime } from "../../../test/helpers/embedded-runtime";
import { waitFor, World } from "./world";

const NEW = "anthropic/claude-opus-5-6", OLD = "anthropic/claude-opus-5-5";
let world: World | undefined;
let server: ReturnType<typeof Bun.serve> | undefined;
afterEach(async () => { await world?.close(); world = undefined; await server?.stop(true); server = undefined; });

/** Anthropic's address for that organisation: Opus 5.6 refused, anything else answered with the model's name. */
function anthropic(): { url: string; asked: string[] } {
  const asked: string[] = [];
  server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(req) {
      const { model } = (await req.json()) as { model: string };
      asked.push(model);
      if (model === "claude-opus-5-6") return Response.json({ type: "error", error: { type: "invalid_request_error", message: "In order to access this model, your organization or workspace must have data retention enabled." } }, { status: 400 });
      const events: [string, object][] = [
        ["message_start", { message: { id: "msg_1", type: "message", role: "assistant", model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 5, output_tokens: 1 } } }],
        ["content_block_start", { index: 0, content_block: { type: "text", text: "" } }],
        ["content_block_delta", { index: 0, delta: { type: "text_delta", text: `from ${model}` } }],
        ["content_block_stop", { index: 0 }],
        ["message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 5 } }],
        ["message_stop", {}],
      ];
      return new Response(events.map(([type, d]) => `event: ${type}\ndata: ${JSON.stringify({ type, ...d })}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
    },
  });
  return { url: `http://127.0.0.1:${server.port}`, asked };
}

function make(spawn: SpawnClaudeCodeProcess, url: string, o: { defaultModel: () => string; waits: (session: string, asks: boolean) => boolean }): World {
  world = new World({
    durableHost: true,
    bridgeServerName: "moss_testbridge",
    extraBackends: (wire, self) => [new MossCodeBackend({
      clock: { now: () => Date.now() } as never, wire, defaultModel: o.defaultModel, sandboxReady: () => true, home: self.mossHome,
      retention: { waits: (x) => o.waits(x.session, x.asks) }, readRules: () => undefined,
      botChild: botChildFor({ mossHome: self.mossHome, userHome: self.userHome, pathFolders: () => [] }),
      baseOptions: (x) => ({ brand: buildCoreBrand(undefined, self.mossHome), model: x.model, cwd: x.cwd, env: { PATH: "/usr/bin:/bin", MOSS_HOME: self.mossHome }, spawnClaudeCodeProcess: spawn, settingSources: [] }),
      fillProvider: (model, options: Options) => {
        options.model = runtimeModelId(model);
        options.provider = { providerId: "anthropic", authRef: { kind: "inline", value: "dummy" }, connection: { baseUrl: url, endpointOrigin: "user", local: true } } as never;
      },
      pause: { mayAct: () => true },
    })],
  });
  return world;
}

const start = async (w: World, prompt: string, model?: string) => (await w.manager.start({
  caller: { kind: "user", device: "d_user", clientMessageId: crypto.randomUUID() }, backend: MOSS_CODE_ID, root: "home/Studio/project1", prompt, ...(model === undefined ? {} : { model }),
})).sessionId;
const ends = (w: World, id: string) => w.host.history(id).flatMap((r) => (r.type === "turn_ended" ? [r.end] : []));

describeWithEmbeddedRuntime("MOSS's coding agent and a model that needs data retention", (spawn) => {
  test("on the default: the message waits for the answer, and is answered by the default as it is then", async () => {
    const api = anthropic();
    let dflt = NEW;
    const w = make(spawn, api.url, { defaultModel: () => dflt, waits: (_s, asks) => { dflt = OLD; return asks; } });
    const id = await start(w, "hello");
    await waitFor(() => ends(w, id).some((e) => e.reason === "end_turn"), "the answer");
    expect(ends(w, id)).toEqual([{ reason: "interrupted", held: true }, expect.objectContaining({ reason: "end_turn", text: "from claude-opus-5-5" })]);
  }, 60_000);

  test("a session with Opus 5.6 as its own model keeps it, and says what is wrong and which model works", async () => {
    const api = anthropic();
    let offered = 0;
    const w = make(spawn, api.url, { defaultModel: () => OLD, waits: () => { offered++; return true; } });
    const id = await start(w, "hello", NEW);
    await waitFor(() => ends(w, id).length === 1, "the refused turn");
    expect(ends(w, id)[0]).toEqual({ reason: "failed", failure: "error", text: DATA_RETENTION_TEXT, said: failureWords("data_retention") });
    expect([offered, w.host.get(id)!.model]).toEqual([0, NEW]);
  }, 60_000);
});
