// A free allowance that is used up in a coding session (`allowance-wait.ts`): its message waits and the conversation says until when, whether or not
// the agent had written something in the turn before; never as a failure. At the reset it goes on, once.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { ALLOWANCE_NOTE, AllowanceWait, GOES_ON } from "../../allowance-wait";
import { MOSS_CODE_ID, MossCodeBackend, type MossCodeDeps } from "../moss-code/backend";
import { botChildFor } from "../bot-child";
import { buildCoreBrand } from "../../runtime-sdk/brand";
import { setAccountProvidersSource } from "../../runtime-sdk/account-use";
import { describeWithEmbeddedRuntime } from "../../../test/helpers/embedded-runtime";
import type { DurableSessionHost } from "../../sessions/durable-host";
import { waitFor, World } from "./world";

const MODEL = "winter-test/calls";
let world: World | undefined;
let wait: AllowanceWait | undefined;
beforeAll(() => setAccountProvidersSource(() => new Set(["winter-test"])));
afterAll(() => setAccountProvidersSource(undefined));
afterEach(async () => { wait?.close(); await world?.close(); world = undefined; });

describeWithEmbeddedRuntime("MOSS's coding agent and a free allowance that is used up", (spawn) => {
  test.each([["", "with nothing written yet"], ["Here is the first part.", "after the agent wrote something"]])("%p: it waits, %s, and goes on once at the reset", async (written) => {
    let now = Date.now(), spent = true;
    const asked: string[] = [];
    const query = ((args: { prompt: AsyncIterable<string> }) => {
      async function* run() {
        yield { type: "system", subtype: "init", model: MODEL, permissionMode: "default" };
        for await (const message of args.prompt) {
          asked.push(JSON.stringify(message));
          if (!spent) { yield { type: "result", subtype: "success", is_error: false, result: "done", usage: { input_tokens: 1, output_tokens: 1 } }; continue; }
          if (written !== "") yield { type: "assistant", message: { content: [{ type: "text", text: written }] } };
          yield { type: "result", subtype: "success", is_error: true, terminal_reason: "api_error", api_error_status: 429, result: "provider request failed (rate_limit): HTTP 429 — usage limit reached — resets in 90 min" };
        }
      }
      return Object.assign(run(), { interrupt: async () => {}, setModel: async () => {}, setPermissionMode: async () => {}, setEffort: async () => {}, supportedModels: async () => [] });
    }) as unknown as MossCodeDeps["query"];
    // Wired as the daemon wires it. The rows look for the reset themselves.
    const host = () => world!.host as unknown as DurableSessionHost;
    const allowance = wait = new AllowanceWait({
      name: () => "MOSS Cloud", local: () => false, now: () => now, lookMs: 3_600_000, resume: () => host().resume(),
      stillWaits: (id) => host().waiting(id) > 0 || host().turnOrigin(id) !== undefined, history: (id) => host().history(id),
    });
    const w = world = new World({
      durableHost: true,
      mayStart: (view) => allowance.mayStart(view.id),
      bridgeServerName: "moss_testbridge",
      extraBackends: (wire, self) => [new MossCodeBackend({
        clock: { now: () => Date.now() } as never, wire, query, allowance, defaultModel: () => MODEL, sandboxReady: () => true, home: self.mossHome, readRules: () => undefined,
        botChild: botChildFor({ mossHome: self.mossHome, userHome: self.userHome, pathFolders: () => [] }),
        baseOptions: (x) => ({ brand: buildCoreBrand(undefined, self.mossHome), model: x.model, cwd: x.cwd, env: { PATH: "/usr/bin:/bin", MOSS_HOME: self.mossHome }, spawnClaudeCodeProcess: spawn, settingSources: [] }),
        pause: { mayAct: () => true },
      })],
    });
    const { sessionId } = await w.manager.start({ caller: { kind: "user", device: "d_user", clientMessageId: crypto.randomUUID() }, backend: MOSS_CODE_ID, root: "home/Studio/project1", prompt: "hello" });
    const records = () => w.host.history(sessionId);
    const ends = () => records().flatMap((r) => (r.type === "turn_ended" ? [r.end] : []));
    await waitFor(() => ends().length > 0, "the turn's end");
    // Looked at again before the reset, nothing starts: one turn, one request, the message in line.
    allowance.look();
    host().resume();
    expect([ends(), asked.length, host().waiting(sessionId)]).toEqual([[{ reason: "interrupted", held: true }], 1, 1]);
    const said = JSON.stringify(records().filter((r) => r.type === "driver"));
    expect(said).toContain(ALLOWANCE_NOTE);
    expect(said).toContain("MOSS Cloud is used up for today.");
    expect(said).not.toMatch(/provider request failed|used up for now|refused this message/);

    now += 2 * 3_600_000;
    spent = false;
    // However often it is looked at, the message is sent once.
    for (let i = 0; i < 3; i++) allowance.look();
    await waitFor(() => ends().length > 1 && host().turnOrigin(sessionId) === undefined, "the turn after the reset");
    allowance.look();
    expect([ends().map((e) => e.reason), asked.length, host().waiting(sessionId)]).toEqual([["interrupted", "end_turn"], 2, 0]);
    expect(asked[1]!.includes(GOES_ON)).toBe(written !== "");
    expect(records().filter((r) => r.type === "driver" && r.event["warning"] === ALLOWANCE_NOTE)).toHaveLength(1);
  }, 60_000);
});
