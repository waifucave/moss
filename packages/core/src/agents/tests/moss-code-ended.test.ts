// MOSS's coding agent set to a model that has ended (`model-ended.ts`): the real runtime against a stand-in for Anthropic's address, with a catalog
// where Opus 5.5 has ended and Opus 5.6 takes its place.
import { afterEach, expect, test } from "bun:test";
import type { Options, SpawnClaudeCodeProcess } from "@waifucave/clover-agent-sdk";
import type { WinterCatalog } from "@waifucave/clover-provider-catalog";
import { MOSS_CODE_ID, MossCodeBackend } from "../moss-code/backend";
import { botChildFor } from "../bot-child";
import { MODEL_ENDED_NOTE } from "../../model-ended";
import { buildCoreBrand } from "../../runtime-sdk/brand";
import { activeCatalog } from "../../runtime-sdk/model-plugins/catalog-source";
import { runtimeModelId } from "../../runtime-sdk/model-tag";
import { describeWithEmbeddedRuntime } from "../../../test/helpers/embedded-runtime";
import { waitFor, World } from "./world";

const OLD = "anthropic/claude-opus-5-5", NEW = "anthropic/claude-opus-5-6";
let world: World | undefined;
let server: ReturnType<typeof Bun.serve> | undefined;
afterEach(async () => { await world?.close(); world = undefined; await server?.stop(true); server = undefined; });

function ended(successor: { value: string; confidence: "documented" | "inferred" } | undefined): WinterCatalog {
  const from = activeCatalog();
  return { ...from, models: from.models.map((m) => { if (m.key !== OLD) return m; const { successor: _was, ...row } = m; return { ...row, status: "deprecated", ...(successor === undefined ? {} : { successor }) } as typeof m; }) };
}

/** Anthropic's address: `gone` are answered as it answers a model it doesn't serve, the rest with the model's name. */
function anthropic(...gone: string[]): string {
  server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(req) {
      const { model } = (await req.json()) as { model: string };
      if (gone.includes(model)) return Response.json({ type: "error", error: { type: "not_found_error", message: `model: ${model}` } }, { status: 404 });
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
  return `http://127.0.0.1:${server.port}`;
}

function make(spawn: SpawnClaudeCodeProcess, url: string, o: { catalog: () => WinterCatalog; defaultModel?: string }): World {
  world = new World({
    durableHost: true,
    bridgeServerName: "moss_testbridge",
    extraBackends: (wire, self) => [new MossCodeBackend({
      clock: { now: () => Date.now() } as never, wire, defaultModel: () => o.defaultModel ?? NEW, sandboxReady: () => true, home: self.mossHome,
      ended: { catalog: o.catalog, history: (id) => self.host.history(id) }, readRules: () => undefined,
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

const start = async (w: World, o: { model?: string; effort?: string } = {}) => (await w.manager.start({
  caller: { kind: "user", device: "d_user", clientMessageId: crypto.randomUUID() }, backend: MOSS_CODE_ID, root: "home/Studio/project1", prompt: "hello", ...o,
})).sessionId;
const ends = (w: World, id: string) => w.host.history(id).flatMap((r) => (r.type === "turn_ended" ? [r.end] : []));
const said = (w: World, id: string) => w.host.history(id).flatMap((r) => (r.type === "driver" && r.event["warning"] === MODEL_ENDED_NOTE ? [r.event["text"]] : []));
async function again(w: World, id: string): Promise<void> {
  const before = ends(w, id).length;
  await w.host.sendUser(id, { text: "and now?", device: "d_user", sentAt: Date.now(), clientMessageId: crypto.randomUUID() });
  await waitFor(() => ends(w, id).length > before, "the next turn");
}

describeWithEmbeddedRuntime("MOSS's coding agent and a model that has ended", (spawn) => {
  test("a session set to it goes on with the one that takes its place, is set to that one with its effort, and says so once", async () => {
    const catalog = ended({ value: "claude-opus-5-6", confidence: "documented" });
    const w = make(spawn, anthropic("claude-opus-5-5"), { catalog: () => catalog });
    const id = await start(w, { model: OLD, effort: "high" });
    await waitFor(() => ends(w, id).length === 1, "the answer");
    expect(ends(w, id)[0]).toMatchObject({ reason: "end_turn", text: "from claude-opus-5-6" });
    expect(said(w, id)).toEqual(["Claude Opus 5.5 has ended. Claude Opus 5.6 answers from now on."]);
    expect(w.host.get(id)).toMatchObject({ model: NEW, effort: "high" });
    await again(w, id);
    expect([ends(w, id)[1]!.reason, said(w, id).length]).toEqual(["end_turn", 1]);
  }, 60_000);

  test("its day comes while the session runs: the next turn goes on with the other one", async () => {
    let catalog = activeCatalog();
    const w = make(spawn, anthropic(), { catalog: () => catalog });
    const id = await start(w, { model: OLD });
    await waitFor(() => ends(w, id).length === 1, "the answer");
    catalog = ended({ value: "claude-opus-5-6", confidence: "inferred" });
    await again(w, id);
    expect(ends(w, id).map((e) => (e as { text?: string }).text)).toEqual(["from claude-opus-5-5", "from claude-opus-5-6"]);
    expect(said(w, id)).toEqual(["Claude Opus 5.5 has ended. Its provider names no successor, so MOSS chose Claude Opus 5.6, which answers from now on."]);
  }, 60_000);

  test("on the default, which has ended: answered by the other one, and the session still follows the default", async () => {
    const catalog = ended({ value: "claude-opus-5-6", confidence: "documented" });
    const w = make(spawn, anthropic("claude-opus-5-5"), { catalog: () => catalog, defaultModel: OLD });
    const id = await start(w);
    await waitFor(() => ends(w, id).length === 1, "the answer");
    expect([ends(w, id)[0]!.reason, said(w, id).length, w.host.get(id)!.model]).toEqual(["end_turn", 1, undefined]);
  }, 60_000);

  test("the account can't use the one that takes its place: both names and where to pick another", async () => {
    const catalog = ended({ value: "claude-opus-5-6", confidence: "documented" });
    const w = make(spawn, anthropic("claude-opus-5-5", "claude-opus-5-6"), { catalog: () => catalog });
    const id = await start(w, { model: OLD });
    await waitFor(() => ends(w, id).length === 1, "the refused turn");
    const text = "Claude Opus 5.5 has ended, and your account can't use Claude Opus 5.6. Pick another model for this session.";
    expect(ends(w, id)[0]).toMatchObject({ reason: "failed", text });
    await again(w, id);
    expect(ends(w, id)[1]).toMatchObject({ reason: "failed", text });
  }, 60_000);

  test("a session with no confirmed price for its successor waits for a choice", async () => {
    const catalog = ended({ value: "claude-opus-5-6", confidence: "documented" });
    const models = catalog.models.map(row => {
      if (row.key !== NEW) return row;
      const { pricing: _unknown, ...rest } = row;
      return rest;
    });
    const w = make(spawn, anthropic(), { catalog: () => ({ ...catalog, models }) });
    const id = await start(w, { model: OLD });
    await waitFor(() => ends(w, id).length === 1, "the choice");
    expect(ends(w, id)[0]).toMatchObject({ reason: "failed", text: expect.stringContaining("Claude Opus 5.6") });
    expect(w.host.get(id)?.model).toBe(OLD);
  }, 60_000);

  test("no model is named in its place: it says that it has ended and where to pick another", async () => {
    const catalog = ended(undefined);
    const w = make(spawn, anthropic("claude-opus-5-5"), { catalog: () => catalog });
    const id = await start(w, { model: OLD });
    await waitFor(() => ends(w, id).length === 1, "the refused turn");
    expect(ends(w, id)[0]).toMatchObject({ reason: "failed", text: "Claude Opus 5.5 has ended. Pick another model for this session." });
    expect(said(w, id)).toEqual([]);
  }, 60_000);
});
