// MOSS's coding agent on the model MOSS runs itself: with nothing set up, and for the turns its own provider can't be reached
// for. The local model is a stand-in for the engine (`test/local-model/fake-llama-server.mjs`); the runtime is the real one.
import { afterEach, expect, test } from "bun:test";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Options, SpawnClaudeCodeProcess } from "@waifucave/clover-agent-sdk";
import { MossCodeBackend, type MossCodeDeps } from "../moss-code/backend";
import { MOSS_CODE_ID } from "../moss-code/backend";
import { botChildFor } from "../bot-child";
import { buildCoreBrand } from "../../runtime-sdk/brand";
import { runtimeModelId } from "../../runtime-sdk/model-tag";
import { providerFor, testProviderNameFor } from "../../runtime-sdk/provider-selection";
import { acpRecordEvent } from "../../sessions/wire";
import { localModel, setLocalModel } from "../../local-model/address";
import { setLoadingHeard } from "../../local-model/loading";
import { keptMeanwhile } from "../../local-model/meanwhile";
import { keptConversation } from "../heard";
import { readAgentRecord } from "../records";
import { agentShellTools } from "../../fence/win-shell-tools";
import { earlierBlock, earlierMessages, SMALL_TOOL_WORDS, SMALL_TOOLS } from "../../local-model/profile";
import { cleanUp, fakeLocalModel } from "../../../test/local-model/helpers";
import { describeWithEmbeddedRuntime } from "../../../test/helpers/embedded-runtime";
import { waitFor, World } from "./world";

const OWN = "winter-test/calls";
let world: World | undefined;
afterEach(async () => { await world?.close(); world = undefined; await cleanUp(); setLocalModel(undefined); });

function make(spawn: SpawnClaudeCodeProcess, o: { defaultModel: () => string; offline?: () => "local" | "wait" | undefined; windowsShell?: MossCodeDeps["windowsShell"] }): World {
  let w!: World;
  const local: NonNullable<MossCodeDeps["local"]> = {
    now: localModel, withoutInternet: async () => o.offline?.(),
    earlier: (id) => earlierBlock(earlierMessages(w.host.history(id))), kept: (id) => keptConversation(w.host.history(id)), meanwhile: (id) => keptMeanwhile(w.mossHome, id),
  };
  w = new World({
    durableHost: true,
    bridgeServerName: "moss_testbridge",
    extraBackends: (wire, self) => [new MossCodeBackend({
      clock: { now: () => Date.now() } as never, wire, defaultModel: o.defaultModel, sandboxReady: () => true, local, home: self.mossHome, ...(o.windowsShell === undefined ? {} : { windowsShell: o.windowsShell }),
      botChild: botChildFor({ mossHome: self.mossHome, userHome: self.userHome, pathFolders: () => [] }),
      baseOptions: (x) => {
        const env: Record<string, string> = { PATH: process.env["PATH"] ?? "/usr/bin:/bin", MOSS_HOME: w.mossHome };
        const double = testProviderNameFor(x.model);
        if (double !== undefined) env["WINTER_TEST_PROVIDER"] = double;
        return { brand: buildCoreBrand(undefined, w.mossHome), model: x.model, cwd: x.cwd, env, spawnClaudeCodeProcess: spawn, settingSources: [] };
      },
      fillProvider: (model, options: Options) => {
        if (testProviderNameFor(model) !== undefined) return;
        options.model = runtimeModelId(model);
        options.provider = { ...providerFor(model, "/nowhere")!, connection: { baseUrl: "http://127.0.0.1:1/v1", endpointOrigin: "user", local: true } } as never;
        options.modelProviders = { catalog: localModel()!.file };
      },
      pause: { mayAct: () => true },
    })],
  });
  world = w;
  return w;
}

const say = (w: World, id: string, text: string) => w.host.sendUser(id, { text, device: "d_user", clientMessageId: crypto.randomUUID(), sentAt: w.clock.now() });
const ends = (w: World, id: string) => w.host.history(id).flatMap((r) => (r.type === "turn_ended" ? [r.end] : []));
const said = (w: World, id: string) => w.host.history(id).flatMap((r) => (r.type === "driver" ? [acpRecordEvent(r.event)] : [])).filter((e) => e?.type === "continuity_warning");
const start = async (w: World, prompt: string, model?: string) => (await w.manager.start({
  caller: { kind: "user", device: "d_user", clientMessageId: crypto.randomUUID() }, backend: MOSS_CODE_ID, root: "home/Studio/project1", prompt, ...(model === undefined ? {} : { model }),
})).sessionId;

describeWithEmbeddedRuntime("MOSS's coding agent and the local model", (spawn) => {
  test("coming back after the engine was let go: the session's conversation goes on, and what was read of it is brought back", async () => {
    const f = fakeLocalModel({ idleMs: 100 });
    await f.service.apply();
    const w = make(spawn, { defaultModel: () => localModel()!.model });
    const loading: boolean[] = [];
    setLoadingHeard((_is, on) => { loading.push(on); });
    const id = await start(w, "my project is called Harbour");
    await waitFor(() => ends(w, id).length === 1 && f.ended() === 1, "the first turn, and the engine let go");
    say(w, id, "what is it called?");
    await waitFor(() => ends(w, id).length === 2, "the second turn");
    expect(f.orders().slice(0, 4)).toEqual(["start", `save ${id}.new`, "start", `restore ${id}.kv`]);
    expect(f.asked().at(-1)!.messages.filter((m) => m.role !== "system")).toHaveLength(3);
    // Loaded twice, and told each time for as long as it lasted; nothing of it is in the conversation.
    expect(loading).toEqual([true, false, true, false]);
    expect(said(w, id)).toEqual([]);
    setLoadingHeard(undefined);
  }, 60_000);

  test("a message too long for its window is said in plain words, and the session's next message is answered", async () => {
    const f = fakeLocalModel({ window: 9_000 });
    await f.service.apply();
    const w = make(spawn, { defaultModel: () => localModel()!.model });
    const id = await start(w, `${"word ".repeat(2_500)}end`);
    await waitFor(() => ends(w, id).length === 1, "the first turn");
    expect(ends(w, id)[0]).toMatchObject({ reason: "failed", said: "That was too much for the local model at once. Send less, or choose another model." });
    // By its code the apps say it in the person's language.
    expect(w.host.history(id).flatMap((r) => (r.type === "driver" && r.event.type === "agent_error" ? [[r.event["code"], r.event["message"]]] : []))).toEqual([["bad_request", "That was too much for the local model at once. Send less, or choose another model."]]);
    await say(w, id, "short");
    await waitFor(() => ends(w, id).length === 2, "the second turn");
    expect(ends(w, id)[1]).toMatchObject({ reason: "end_turn", text: "Local: short" });
  }, 60_000);

  test("with nothing set up a session is answered by the local model: a short prompt, few tools, and it reads a file", async () => {
    const f = fakeLocalModel();
    await f.service.apply();
    const w = make(spawn, { defaultModel: () => localModel()?.model ?? "" });
    const id = await start(w, "hello");
    await waitFor(() => ends(w, id).length === 1, "the first turn");
    expect(ends(w, id)[0]).toMatchObject({ reason: "end_turn", text: "Local: hello" });
    // Its own model for now: nothing to say about a connection.
    expect(said(w, id)).toEqual([]);
    const ask = f.asked()[0]!;
    expect(ask.tools!.map((t) => t.function.name).sort()).toEqual([...SMALL_TOOLS].sort());
    expect(String(ask.messages[0]!.content)).toContain("MOSS's coding agent");
    expect(JSON.stringify(ask).length).toBeLessThan(6_000);
    const file = join(w.root, "todo.md");
    writeFileSync(file, "Ship it\n");
    await say(w, id, `read ${file}`);
    await waitFor(() => ends(w, id).length === 2, "the second turn");
    expect(ends(w, id)[1]!.text).toContain("Ship it");
  }, 60_000);

  test("where MOSS serves the shells itself (Windows) it is given PowerShell alone of them, in a few words, and the request stays short", async () => {
    const f = fakeLocalModel();
    await f.service.apply();
    const w = make(spawn, { defaultModel: () => localModel()?.model ?? "", windowsShell: (s) => agentShellTools({
      spawner: { run: async () => ({ kind: "exited", code: 0, stdout: "", stderr: "" }) } as never, caller: { kind: "session", sessionId: s.sessionId, sessionKind: "agent" } as never,
      cwd: () => s.root, sandbox: () => s.sandbox() as never, userHome: s.root, temp: s.root, mossHome: s.root,
    }) });
    const id = await start(w, "hello");
    await waitFor(() => ends(w, id).length === 1, "the first turn");
    const ask = f.asked()[0]!;
    expect(ask.tools!.map((t) => t.function.name).sort()).toEqual([...SMALL_TOOLS, "PowerShell"].sort());
    const shell = ask.tools!.find((t) => t.function.name === "PowerShell")!.function as unknown as { description: string; parameters: { properties: object } };
    expect(shell.description).toBe(SMALL_TOOL_WORDS["PowerShell"]!.description!);
    expect(Object.keys(shell.parameters.properties)).toEqual(["command"]);
    expect(JSON.stringify(ask).length).toBeLessThan(6_000);
  }, 60_000);

  test("no internet, the local model allowed: the turn is answered by it and says so; back online the session is on its own model again, in its own conversation", async () => {
    const f = fakeLocalModel();
    await f.service.apply();
    let offline: "local" | undefined;
    const w = make(spawn, { defaultModel: () => "", offline: () => offline });
    const id = await start(w, "one", OWN);
    await waitFor(() => ends(w, id).length === 1, "the first turn");
    offline = "local";
    await say(w, id, "two");
    await waitFor(() => ends(w, id).length === 2, "the turn without a connection");
    expect(ends(w, id)[1]).toMatchObject({ reason: "end_turn", text: "Local: two" });
    expect(said(w, id).map((e) => e!.text)).toEqual([expect.stringContaining("No internet: answered by")]);
    // What was said before is in its prompt, and the message is the person's words alone.
    expect(String(f.asked()[0]!.messages[0]!.content)).toContain("Earlier in this conversation:\nUser: one\n");
    expect(String(f.asked()[0]!.messages.at(-1)!.content)).not.toContain("Earlier in this conversation:");
    offline = undefined;
    await say(w, id, "three");
    await waitFor(() => ends(w, id).length === 3, "the turn back online");
    expect(ends(w, id)[2]!.reason).toBe("end_turn");
    expect(ends(w, id)[2]!.text).not.toContain("Local:");
    expect(f.asked()).toHaveLength(1);
    expect(said(w, id)).toHaveLength(1);
    // The session's model is what the person chose, all along.
    expect(w.host.get(id)!.model).toBe(OWN);
    // Gone again: a new runtime of the local model, told the newest messages.
    offline = "local";
    await say(w, id, "four");
    await waitFor(() => ends(w, id).length === 4, "the second turn without a connection");
    const [prompt, ...asked] = f.asked().at(-1)!.messages;
    expect(String(prompt!.content)).toContain("User: two\nYou: Local: two\nUser: three\n");
    expect(String(prompt!.content)).not.toContain("User: four");
    expect(asked).toHaveLength(1);
  }, 60_000);

  test("a message that waited for the turn before it to end isn't also in what was said before", async () => {
    const f = fakeLocalModel();
    await f.service.apply();
    let turns = 0;
    const w = make(spawn, { defaultModel: () => "", offline: () => (++turns > 1 ? "local" : undefined) });
    const id = await start(w, "one", OWN);
    await say(w, id, "two");
    await waitFor(() => ends(w, id).length === 2, "both turns");
    const log = w.host.history(id);
    // It waited: the log has it before the first turn's end.
    expect(log.findIndex((r) => r.type === "input" && (r.input as { text?: string }).text === "two")).toBeLessThan(log.findIndex((r) => r.type === "turn_ended"));
    const [prompt, ...asked] = f.asked()[0]!.messages;
    expect(String(prompt!.content)).toContain("Earlier in this conversation:\nUser: one\n");
    expect(String(prompt!.content)).not.toContain("User: two");
    expect(asked).toHaveLength(1);
  }, 60_000);

  test("begun on the local model, then on a provider's: that one is given the conversation so far, and the session goes on with it from then on", async () => {
    await fakeLocalModel().service.apply();
    let model = localModel()!.model;
    const w = make(spawn, { defaultModel: () => model });
    const id = await start(w, "my project is called Harbour");
    await waitFor(() => ends(w, id).length === 1, "the local model's turn");
    const local = readAgentRecord(w.mossHome, id)!.agentSessionId!;
    model = OWN;
    for (const [n, text] of ["what is it called?", "thanks"].entries()) {
      await say(w, id, text);
      await waitFor(() => ends(w, id).length === n + 2, text);
    }
    expect(ends(w, id).map((e) => e.reason)).toEqual(["end_turn", "end_turn", "end_turn"]);
    const now = readAgentRecord(w.mossHome, id)!;
    expect(now.agentSessionId).not.toBe(local);
    expect(now).toMatchObject({ heard: true, gaveUp: local });
    const file = (readdirSync(w.mossHome, { recursive: true }) as string[]).find((f) => f.endsWith(`${now.agentSessionId}.jsonl`))!;
    const transcript = readFileSync(join(w.mossHome, file), "utf8");
    expect(transcript.split("User: my project is called Harbour")).toHaveLength(2); // given once
    expect(transcript).toContain("thanks");
  }, 60_000);

  test("no internet and the message is to wait: nothing answers and nobody is told of a turn cut off; it goes back in line, and runs once it may", async () => {
    await fakeLocalModel().service.apply();
    let asked = 0;
    const w = make(spawn, { defaultModel: () => "", offline: () => (asked++ === 0 ? "wait" : undefined) });
    const id = await start(w, "one", OWN);
    await waitFor(() => ends(w, id).length > 0, "the held turn");
    expect(ends(w, id)[0]).toEqual({ reason: "interrupted", held: true });
    expect(said(w, id)[0]).toMatchObject({ warning: "waiting_for_internet", text: "No internet. This is sent when the connection is back." });
    await waitFor(() => ends(w, id).some((e) => e.reason === "end_turn"), "the message sent");
  }, 60_000);

  test("no internet and no local model: the message waits in the session instead of failing, and runs once the connection is back", async () => {
    let asked = 0;
    const w = make(spawn, { defaultModel: () => "", offline: () => (asked++ === 0 ? "wait" : undefined) });
    const id = await start(w, "hello", OWN);
    await waitFor(() => ends(w, id).length > 0, "the held turn");
    expect(ends(w, id)[0]).toMatchObject({ reason: "interrupted", held: true });
    expect(said(w, id).map((e) => e!["warning"])).toEqual(["waiting_for_internet"]);
    await waitFor(() => ends(w, id).some((e) => e.reason === "end_turn"), "the message answered");
  }, 60_000);

  test("without the local model a session with no default model is refused with the plain reason, as before", async () => {
    const w = make(spawn, { defaultModel: () => localModel()?.model ?? "" });
    const id = await start(w, "hello").catch((err: Error) => err);
    if (typeof id === "string") {
      await waitFor(() => ends(w, id).length === 1, "the refused turn");
      expect(ends(w, id)[0]).toMatchObject({ reason: "failed" });
      expect(ends(w, id)[0]!.text).toContain("no model to answer with");
    } else expect(id.message).toContain("no model to answer with");
  }, 60_000);
});
