// A coding agent whose program macOS still has to ask the person about: looking at it (the list of agents, its models) doesn't start it; a session the
// person starts does, says what it waits for, and goes on once they have answered. A stand-in agent and a stand-in for macOS's mark.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runListCommand } from "../model-list";
import { agentMethods } from "../rpc";
import { waitFor, World } from "./world";

setDefaultTimeout(60_000);
let world: World | undefined;
const dir = mkdtempSync(join(tmpdir(), "moss-agent-first-"));
afterEach(async () => { await world?.close(); world = undefined; });

const device = "d".repeat(16);
const mac = () => { const s = { asks: true, answered: 0 }; return { s, firstOpen: { asks: async () => s.asks, answered: async () => { s.answered++; s.asks = false; } } }; };
const notices = (w: World, id: string) => w.host.history(id).flatMap((r) => (r.type === "driver" && r.event.type === "agent_notice" ? [(r.event as { text?: string }).text] : []));
const ends = (w: World, id: string) => w.host.history(id).flatMap((r) => (r.type === "turn_ended" ? [r.end.reason] : []));
const ASKED = (program: string) => `macOS asks whether “${program}” may be opened. Answer it on Studio, and this goes on.`;

describe("an agent macOS still has to ask about", () => {
  test("is listed as installed without being started, and its version is told once the person has opened it", async () => {
    const { s, firstOpen } = mac();
    const w = (world = new World({ firstOpen }));
    const list = async () => ((await agentMethods({ manager: w.manager, backends: () => [w.backend], computer: w.computer } as never)["agent.backends"]!({}, { caller: { kind: "user", client: "app" } } as never)) as { backends: { computers: { installed: boolean; version?: string }[] }[] }).backends[0]!.computers[0]!;
    expect(await list()).toMatchObject({ installed: true });
    expect((await list()).version).toBeUndefined();
    s.asks = false;
    expect(await list()).toMatchObject({ installed: true, version: "1.0.0" });
  });

  test("a session the person starts goes ahead and says what it waits for; the early start before their first message doesn't", async () => {
    const { s, firstOpen } = mac();
    const w = (world = new World({ firstOpen, firstOpenSayMs: 0, script: [[{ say: "done" }]] }));
    const { sessionId: id } = await w.manager.start({ caller: { kind: "user", device, clientMessageId: "m0" }, backend: "fake", prompt: "", root: "home/Studio/project1" });
    await Bun.sleep(500);
    expect([s.answered, w.report("started").length, notices(w, id)]).toEqual([0, 0, []]);
    await w.host.sendUser(id, { text: "Fix the tests.", device, clientMessageId: "m1", sentAt: w.clock.now() });
    await waitFor(() => ends(w, id).length === 1 || undefined, "the turn's end");
    expect(ends(w, id)).toEqual(["end_turn"]);
    expect([s.answered, w.report("prompt").length]).toEqual([1, 1]);
    expect(notices(w, id)).toEqual([ASKED(process.execPath.split("/").at(-1)!)]);
  });

  test("where nobody answers, the session says what to do, and their next message starts it", async () => {
    const { s, firstOpen } = mac();
    const w = (world = new World({ firstOpen, firstOpenSayMs: 0, firstOpenWaitMs: 1, script: [[{ say: "done" }]] }));
    const name = process.execPath.split("/").at(-1)!;
    const { sessionId: id } = await w.manager.start({ caller: { kind: "user", device, clientMessageId: "m0" }, backend: "fake", prompt: "Fix the tests.", root: "home/Studio/project1" });
    await waitFor(() => ends(w, id).length === 1 || undefined, "the first turn's end");
    expect([ends(w, id), w.report("started").length]).toEqual([["failed"], 0]);
    expect(notices(w, id)).toEqual([ASKED(name), `“${name}” wasn't started: macOS still asks about it before its first start. Open it once on Studio, then try again.`]);
    s.asks = false;
    await w.host.sendUser(id, { text: "And now?", device, clientMessageId: "m1", sentAt: w.clock.now() });
    await waitFor(() => ends(w, id).length === 2 || undefined, "the second turn's end");
    expect(ends(w, id)[1]).toBe("end_turn");
    expect(String(w.report("prompt")[0]!["text"])).toContain("Fix the tests.");
  });

  test("one that answers at once says nothing of it", async () => {
    const { s, firstOpen } = mac();
    const w = (world = new World({ firstOpen, firstOpenSayMs: 60_000, script: [[{ say: "done" }]] }));
    const { sessionId: id } = await w.manager.start({ caller: { kind: "user", device, clientMessageId: "m0" }, backend: "fake", prompt: "Fix the tests.", root: "home/Studio/project1" });
    await waitFor(() => ends(w, id).length === 1 || undefined, "the turn's end");
    expect([s.answered, ends(w, id), notices(w, id)]).toEqual([1, ["end_turn"], []]);
  });

  test("one a bot begins isn't made while macOS still has to ask, and says why; once the person has opened it, it is", async () => {
    const { s, firstOpen } = mac();
    const w = (world = new World({ firstOpen, script: [[{ say: "done" }]] }));
    const { sessionId: id } = await w.delegate();
    await waitFor(() => ends(w, id).length === 1 || undefined, "the first turn's end");
    expect([ends(w, id), s.answered, w.report("started").length]).toEqual([["failed"], 0, 0]);
    expect(notices(w, id).join()).toContain("macOS still asks about it before its first start. Open it once on Studio, then try again.");
    s.asks = false;
    await w.delegate("Once more.");
    await waitFor(() => w.report("prompt").length === 1 || undefined, "the prompt");
  });

  test.if(process.platform !== "win32")("its list of models isn't asked for until it was opened", async () => {
    const bin = join(dir, "lister"), ran = join(dir, "ran");
    writeFileSync(bin, `#!/bin/sh\necho "$1" >> "${ran}"\necho "lister 1"\n`);
    chmodSync(bin, 0o755);
    const ask = (asks: boolean) => runListCommand({ program: bin, args: ["models"], timeoutMs: 5_000, maxBytes: 4096 }, { PATH: "/usr/bin:/bin" }, { versionArgs: ["--version"], versionPattern: "^lister" }, { first: { asks: async () => asks } });
    expect([await ask(true), existsSync(ran)]).toEqual([undefined, false]);
    expect((await ask(false))?.trim()).toBe("lister 1");
    expect(readFileSync(ran, "utf8").trim().split("\n")).toEqual(["--version", "models"]);
    rmSync(dir, { recursive: true, force: true });
  });
});
