// A provider that can't be reached (no internet, a server that is down): MOSS's coding agent asks it again by itself, and whoever has the session open
// is told. The real runtime against an address nobody answers at, then one that does. (clover-sdk 0.0.143 tells the first time at once and keeps the others
// back until the provider answered, `retryEvents` in its Anthropic adapter: once it tells them as they come, this row can ask for more than one.)
import { afterEach, expect, test } from "bun:test";
import type { Options, SpawnClaudeCodeProcess } from "@waifucave/clover-agent-sdk";
import { MOSS_CODE_ID, MossCodeBackend } from "../moss-code/backend";
import { botChildFor } from "../bot-child";
import { buildCoreBrand } from "../../runtime-sdk/brand";
import { runtimeModelId } from "../../runtime-sdk/model-tag";
import { describeWithEmbeddedRuntime } from "../../../test/helpers/embedded-runtime";
import { waitFor, World } from "./world";

let world: World | undefined;
let server: ReturnType<typeof Bun.serve> | undefined;
afterEach(async () => { await world?.close(); world = undefined; await server?.stop(true); server = undefined; });

const serve = (port: number) => (server = Bun.serve({
  hostname: "127.0.0.1", port,
  fetch() {
    const events: [string, object][] = [
      ["message_start", { message: { id: "msg_1", type: "message", role: "assistant", model: "m", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 5, output_tokens: 1 } } }],
      ["content_block_start", { index: 0, content_block: { type: "text", text: "" } }],
      ["content_block_delta", { index: 0, delta: { type: "text_delta", text: "It answers." } }],
      ["content_block_stop", { index: 0 }],
      ["message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 5 } }],
      ["message_stop", {}],
    ];
    return new Response(events.map(([type, d]) => `event: ${type}\ndata: ${JSON.stringify({ type, ...d })}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
  },
}));

function make(spawn: SpawnClaudeCodeProcess, url: string): World {
  return world = new World({
    durableHost: true,
    bridgeServerName: "moss_testbridge",
    extraBackends: (wire, self) => [new MossCodeBackend({
      clock: { now: () => Date.now() } as never, wire, defaultModel: () => "anthropic/claude-opus-5-6", sandboxReady: () => true, home: self.mossHome, readRules: () => undefined,
      botChild: botChildFor({ mossHome: self.mossHome, userHome: self.userHome, pathFolders: () => [] }),
      baseOptions: (x) => ({ brand: buildCoreBrand(undefined, self.mossHome), model: x.model, cwd: x.cwd, env: { PATH: "/usr/bin:/bin", MOSS_HOME: self.mossHome }, spawnClaudeCodeProcess: spawn, settingSources: [] }),
      fillProvider: (model, options: Options) => {
        options.model = runtimeModelId(model);
        options.provider = { providerId: "anthropic", authRef: { kind: "inline", value: "dummy" }, connection: { baseUrl: url, endpointOrigin: "user", local: true } } as never;
      },
      tasks: { started: () => {}, ended: () => {}, gone: () => {}, retrying: (s, retry) => (self.host as unknown as { retrying(id: string, r: object): void }).retrying(s, retry) },
      pause: { mayAct: () => true },
    })],
  });
}

describeWithEmbeddedRuntime("MOSS's coding agent and a provider that can't be reached", (spawn) => {
  test("that it is asked again is told live, with no status when nobody answered; once it answers the turn goes on and the log has nothing of it", async () => {
    const port = serve(0).port!;
    await server!.stop(true);
    const w = make(spawn, `http://127.0.0.1:${port}`);
    const id = (await w.manager.start({ caller: { kind: "user", device: "d_user", clientMessageId: crypto.randomUUID() }, backend: MOSS_CODE_ID, root: "home/Studio/project1", prompt: "hello" })).sessionId;
    const told: { type: string; [key: string]: unknown }[] = [];
    w.host.onTransient(id, (e) => { if (e.type === "provider_retry") told.push(e); });
    await waitFor(() => told.length >= 1, "it is asked again", 30_000);
    expect(told[0]).toMatchObject({ type: "provider_retry", threadId: "main", attempt: 1, maxRetries: 10, status: null });
    serve(port);
    await waitFor(() => w.host.history(id).some((r) => r.type === "turn_ended"), "the answer", 60_000);
    expect(w.host.history(id).flatMap((r) => (r.type === "turn_ended" ? [r.end] : []))[0]).toMatchObject({ reason: "end_turn", text: "It answers." });
    expect(JSON.stringify(w.host.history(id))).not.toContain("provider_retry");
  }, 120_000);
});
