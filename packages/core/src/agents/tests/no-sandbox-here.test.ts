// MOSS's coding agent and its subagent where no sandbox can run (a Linux without bubblewrap, a Windows where it was never set up): at read only and ask a session
// doesn't start and says why, at the levels that have no sandbox it works, and one lowered later is told why nothing runs and how to go on.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Options, SpawnClaudeCodeProcess } from "@waifucave/clover-agent-sdk";
import { LEVELS, type Level } from "@waifucave/moss-protocol";
import { describeWithEmbeddedRuntime } from "../../../test/helpers/embedded-runtime";
import { opensAt } from "../../fence/open-level";
import { buildCoreBrand } from "../../runtime-sdk/brand";
import { testProviderNameFor } from "../../runtime-sdk/provider-selection";
import { IN_PROCESS_BACKEND_ID } from "../../runtime-sdk/turn-loop/subagent-backend";
import { botChildFor } from "../bot-child";
import { inProcessBackend } from "../index";
import { MOSS_CODE_ID, MossCodeBackend } from "../moss-code/backend";
import { sandboxMissing } from "../sandbox/in-process";
import { waitFor, World } from "./world";

setDefaultTimeout(90_000);
let world: World | undefined;
afterEach(async () => { await world?.close(); world = undefined; });

const MODEL = "winter-test/calls";
/** Whichever system runs this: its own words for a sandbox that isn't there. */
const NO_SANDBOX = /isn't set up on this environment yet|\(bubblewrap\)|macOS-only for now/;

function make(spawn: SpawnClaudeCodeProcess, level: Level, ready: () => boolean): World {
  const base = (home: string) => (o: { model: string; effort?: string; cwd: string }): Options => {
    const env: Record<string, string> = { PATH: process.env["PATH"] ?? "/usr/bin:/bin", MOSS_HOME: home }, provider = testProviderNameFor(o.model);
    if (provider !== undefined) env["WINTER_TEST_PROVIDER"] = provider;
    return { brand: buildCoreBrand(undefined, home), model: o.model, cwd: o.cwd, env, spawnClaudeCodeProcess: spawn, settingSources: [] };
  };
  const open = { openHere: () => true }; // The environment's own level is an open one: what counts for a session is its own.
  return (world = new World({
    level, durableHost: true, warmStart: false, reviewer: async () => "safe",
    extraBackends: (wire, self) => [
      inProcessBackend({ home: self.mossHome, spawn, defaultModel: () => MODEL, ...open }, { home: self.mossHome, userHome: self.userHome, sandboxReady: ready }),
      new MossCodeBackend({
        clock: { now: () => Date.now() } as never, wire, defaultModel: () => MODEL, sandboxReady: ready, ...open, baseOptions: base(self.mossHome), pause: { mayAct: () => true },
        botChild: botChildFor({ mossHome: self.mossHome, userHome: self.userHome, pathFolders: () => [] }),
      }),
    ],
  }));
}
const made = (w: World) => { const f = join(w.project, "made.txt"); return existsSync(f) ? readFileSync(f, "utf8").trim().split(/\s+/) : []; };
const ends = (w: World, id: string) => w.host.history(id).filter((r) => r.type === "turn_ended").length;
const call = (n: number) => `CALL Bash {"command":"echo ${n} >> made.txt"}`;

describeWithEmbeddedRuntime("where no sandbox can run", (spawn) => {
  for (const backend of [MOSS_CODE_ID, IN_PROCESS_BACKEND_ID]) {
    test(`${backend}: at read only and ask it doesn't start and says why; at the levels with no sandbox it works`, async () => {
      for (const level of LEVELS) {
        const w = make(spawn, level, () => false);
        const why = await w.delegate(call(1), { backend, model: MODEL }).then(async ({ sessionId }) => {
          await waitFor(() => ends(w, sessionId) > 0, "the turn's end");
          return JSON.stringify(w.host.history(sessionId));
        }, String);
        expect([level, made(w), NO_SANDBOX.test(why)]).toEqual([level, opensAt(level) ? ["1"] : [], !opensAt(level)]);
        await w.close();
      }
    });

    test(`${backend}: lowered later, its next message is answered with why and both ways on, and nothing runs; raised again, or with the sandbox there, it goes on`, async () => {
      let ready = false;
      const w = make(spawn, "automatic", () => ready);
      const { sessionId: id } = await w.delegate(call(1), { backend, model: MODEL });
      await waitFor(() => ends(w, id) === 1, "its first turn");
      const say = async (text: string): Promise<string> => {
        const from = w.host.history(id).length, before = ends(w, id);
        await w.host.sendUser(id, { text, device: "d_user", clientMessageId: crypto.randomUUID(), sentAt: w.clock.now() });
        await waitFor(() => ends(w, id) > before, `the turn of ${text}`);
        return JSON.stringify(w.host.history(id).slice(from));
      };
      w.changeLevel("ask");
      const told = await say(call(2));
      expect([made(w), NO_SANDBOX.test(told), told.includes("Or raise the level")]).toEqual([["1"], true, true]);
      w.changeLevel("automatic");
      await say(call(3));
      expect(made(w)).toEqual(["1", "3"]);
      ready = true;
      w.changeLevel("ask");
      expect(NO_SANDBOX.test(await say("hello"))).toBe(false);
    });
  }

  test("a chat, which keeps its sandbox at every level, isn't told to raise the level", () => {
    const at = (always: boolean) => sandboxMissing(MOSS_CODE_ID, { open: false, ready: false, always })!;
    expect([at(true), at(false)].map((t) => [NO_SANDBOX.test(t), t.includes("Or raise the level")])).toEqual([[true, false], [true, true]]);
  });

  test("a Linux without bubblewrap is told what to install and a Windows never set up which button to press, only where the level needs a sandbox", () => {
    const linux = { os: "linux", linux: { ok: false, missing: true } } as const;
    expect(sandboxMissing(MOSS_CODE_ID, { open: false, ready: false, ...linux })).toContain("sudo apt install bubblewrap");
    expect(sandboxMissing(MOSS_CODE_ID, { open: false, ready: false, os: "win32" })).toContain("press the setup button");
    expect([sandboxMissing(MOSS_CODE_ID, { open: true, ready: false, ...linux }), sandboxMissing(MOSS_CODE_ID, { open: false, ready: true, ...linux })]).toEqual([undefined, undefined]);
  });
});
