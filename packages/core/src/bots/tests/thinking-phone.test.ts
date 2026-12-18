// The phones' thinking rows (MOSS Code): what a paired phone reads of a coding session's reasoning through the typed
// session methods. The closing `thinking_block` carries the block's title AND its text (the row opens to it), on a page
// and on a replay; the live `thinking_delta`s reach the phone as they stream, with the engine's title. The shape is the
// protocol's own (`ThinkingBlockEvent`, `ThinkingDeltaEvent`): nothing here adds a field.
import { afterEach, describe, expect, test } from "bun:test";
import { SESSIONS_METHODS as M, type Caller, type MethodSpec } from "@waifucave/moss-protocol";
import type { z } from "zod";
import type { Unsubscribe } from "../../contracts/common";
import { FakeClock, flush } from "../../contracts/fakes/clock";
import { FakeSessionDriver } from "../../contracts/fakes/session-host";
import type { WireEvent } from "../../sessions/wire";
import { sessionsMethods, type MethodContext } from "../rpc";
import { ALPHA_FOLDER, boot, pluginFromFolder, removeTemps, tempDir } from "./fixtures";

afterEach(removeTemps);

const thePhone: Caller = { kind: "user", client: "ios", device: "phone00000000000000" };

async function setup() {
  const home = tempDir();
  const clock = new FakeClock();
  const b = await boot({ home, clock, plugins: (await pluginFromFolder(ALPHA_FOLDER, { bundled: true })).inputs });
  const methods = sessionsMethods({ home, computer: "Studio", bots: b.bots, host: b.host, clock, localDevice: "studio0000000000000" });
  const call = async <S extends MethodSpec>(spec: S, params: unknown, caller: Caller, ctx: Partial<MethodContext> = {}): Promise<z.output<S["result"]>> =>
    spec.result.parse(await methods[spec.name]!(params, { caller, ...ctx })) as z.output<S["result"]>;
  return { b, call };
}

describe("a coding session's thinking, as a phone reads it", () => {
  test("a page and a replay carry the closed block's title and text; the live deltas reach the phone with their title", async () => {
    const { b, call } = await setup();
    const driver = new FakeSessionDriver();
    b.host.open({ id: "s_code1", kind: "coding", computer: "Studio", title: "Fix the tests" }, driver);
    const live: WireEvent[] = [];
    await call(M.sessionAttach, { id: "s_code1" }, thePhone, { stream: { send: (e: WireEvent) => live.push(e), follows: new Map<string, Unsubscribe>() } });
    await call(M.sessionSend, { id: "s_code1", message: { text: "fix the tests", clientMessageId: "m1" } }, { kind: "user", client: "app" });
    await flush();
    driver.emit({ type: "thinking_delta", blockId: "th1", kind: "summary", phase: "start" });
    driver.emit({ type: "thinking_delta", blockId: "th1", kind: "summary", phase: "delta", text: "Let me read", title: "Reading the files" });
    driver.emit({ type: "agent_thought", text: "**Reading the files**\n\nLet me read the files first.", blockId: "th1", durationMs: 3200 });
    driver.emit({ type: "agent_thought", text: "Hidden one.", blockId: "th2" });
    await flush();

    const deltas = live.filter((e) => e.type === "thinking_delta");
    expect(deltas.map((e) => [e["blockId"], e["phase"], e["title"]])).toEqual([["th1", "start", undefined], ["th1", "delta", "Reading the files"]]);
    const closedLive = live.find((e) => e.type === "thinking_block" && e["blockId"] === "th1");
    expect(closedLive).toMatchObject({ kind: "summary", title: "Reading the files", text: "**Reading the files**\n\nLet me read the files first.", durationMs: 3200 });

    const page = await call(M.sessionHistory, { id: "s_code1", limit: 50 }, thePhone);
    const blocks = page.events.filter((e) => e.type === "thinking_block");
    expect(blocks.map((e) => [e["blockId"], e["title"], e["text"]])).toEqual([
      ["th1", "Reading the files", "**Reading the files**\n\nLet me read the files first."],
      ["th2", undefined, "Hidden one."],
    ]);
    // The same block on a page and live: one row by its block id.
    expect(blocks[0]).toMatchObject({ seq: closedLive!.seq, durationMs: 3200 });

    const replayed: WireEvent[] = [];
    await call(M.sessionAttach, { id: "s_code1", since: 0 }, thePhone, { stream: { send: (e: WireEvent) => replayed.push(e), follows: new Map<string, Unsubscribe>() } });
    expect(replayed.find((e) => e.type === "thinking_block" && e["blockId"] === "th1")).toMatchObject({ text: "**Reading the files**\n\nLet me read the files first." });
    await b.shutdown();
  });
});
