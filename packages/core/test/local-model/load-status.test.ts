import { afterEach, expect, test } from "bun:test";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isLocalModel, localAddress, localModel } from "../../src/local-model/address";
import { loadFailure, SAID_OF_ANY_WAIT, saysLocalAnswered } from "../../src/local-model/load-status";
import { loadsFor, setLoadingHeard } from "../../src/local-model/loading";
import { projectRecord } from "../../src/sessions/wire";
import type { SessionRecord } from "../../src/contracts/session-host";
import { cleanUp, fakeLocalModel, temp } from "./helpers";

afterEach(async () => { setLoadingHeard(undefined); await cleanUp(); });

const ask = async (session: string, text: string): Promise<string> => {
  const r = await fetch(`${localAddress(session)}/chat/completions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model: "x", stream: true, messages: [{ role: "user", content: text }] }) });
  return r.text();
};

test("that the model is being loaded is said for as long as it is, once, to each session that waits for it; a loaded one that takes its time says nothing", async () => {
  const held = join(temp(), "loads");
  writeFileSync(held, "");
  const f = fakeLocalModel({ loadsWhile: held, slowMs: 700 });
  await f.service.apply();
  expect(isLocalModel(localModel()!.model)).toBe(true);
  const said: [string, boolean][] = [];
  setLoadingHeard((is, on) => { for (const id of ["s_a", "s_b", "s_c"]) if (is(id)) said.push([id, on]); });
  const both = [ask("s_a", "hello"), ask("s_b", "good day")];
  for (let i = 0; i < 200 && said.length < 2; i++) await Bun.sleep(20);
  expect(said.toSorted()).toEqual([["s_a", true], ["s_b", true]]);
  expect([loadsFor("s_a"), loadsFor("s_b"), loadsFor("s_c")]).toEqual([true, true, false]);
  rmSync(held);
  // Loaded: said at once, also to the one whose turn comes only when the other's is over.
  for (let i = 0; i < 200 && said.length < 4; i++) await Bun.sleep(20);
  expect(said.slice(2).toSorted()).toEqual([["s_a", false], ["s_b", false]]);
  await Promise.all(both);
  await ask("s_a", "and again");
  await ask("s_c", "me too");
  expect(said).toHaveLength(4);
  expect(existsSync(held)).toBe(false);
});

test("a model that can't be started is no longer said to be loading", async () => {
  const f = fakeLocalModel({ dies: "no" });
  await f.service.apply();
  const said: boolean[] = [];
  setLoadingHeard((is, on) => { if (is("s_a")) said.push(on); });
  await ask("s_a", "hello");
  expect(said.at(-1)).toBe(false);
  expect(loadsFor("s_a")).toBe(false);
});

test("the line an earlier engine kept for any wait is shown no more, and says nothing about who answered", () => {
  const record = (text: string, type = "continuity_warning") => ({ seq: 1, sessionId: "s", ts: 1, type: "driver", event: { type, threadId: "main", warning: "local_model", text } }) as unknown as SessionRecord;
  for (const kind of ["bot", "coding"] as const) {
    expect(projectRecord(record(SAID_OF_ANY_WAIT), { kind })).toBeUndefined();
    expect(projectRecord(record("No internet: answered by Small."), { kind })).toMatchObject({ type: "continuity_warning", warning: "local_model" });
  }
  expect(projectRecord(record(SAID_OF_ANY_WAIT, "agent_notice"), { kind: "coding" })).toBeUndefined();
  expect([SAID_OF_ANY_WAIT, "No internet: answered by Small."].map((text) => saysLocalAnswered({ type: "continuity_warning", warning: "local_model", text }))).toEqual([false, true]);
});

test("each local refusal says what to change and other failures keep their own wording", () => {
  expect(loadFailure("local_model_window_too_small")).toContain("longer context");
  expect(loadFailure("local_model_load_failed")).toContain("smaller model");
  expect(loadFailure("model_not_found")).toBeUndefined();
});
