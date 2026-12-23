// Which agents a key MOSS holds for the person reaches, one row per kind of agent: only MOSS's own (`moss`, `moss-code`), through the
// provider fill, so only their starts ask about one (`storedKeyOf`). Every other agent is a program on its own sign-in: what its launch
// is given is the daemon's own environment through an allow-list and its plugin's settings, and nothing MOSS holds.
import { describe, expect, test } from "bun:test";
import { FakeClock } from "../../contracts/fakes/clock";
import { AcpAgentBackend } from "../backend";
import { BASE_ENV_ALLOW } from "../process/launch";
import { RESERVED_BACKEND_IDS } from "../plugin-backends";
import { storedKeyOf } from "../start-check";
import { bundledBackends } from "../testing/bundled-backends";
import { agentToolDefs } from "../tools";

const MODEL = "acme/nova-ember-2";

/** One start of `backend` through the Agent tool: the models a key was asked about, and what the manager was given. */
async function startOf(backend: string) {
  const asked: string[] = [];
  const started: Record<string, unknown>[] = [];
  const manager = { start: async (p: Record<string, unknown>) => (started.push(p), { sessionId: "a_1", transcript: "t.jsonl" }) } as never;
  const [agent] = agentToolDefs(manager, { bot: "alpha", session: "s_alpha", origin: "user" }, { backends: () => [backend], checkModel: async (m) => (asked.push(m), { ok: true }) });
  expect(await agent!.run({ prompt: "Say hello.", worker: `${backend}/${MODEL}`, root: "home/Studio/x" })).toMatchObject({ isError: false });
  return { asked, started };
}

describe("an agent on its own sign-in", () => {
  for (const row of Object.values(bundledBackends())) {
    test(`${row.id}, MOSS's plugin for it: started with the daemon's own environment and its plugin's settings alone; no key is asked about`, async () => {
      const named = [...BASE_ENV_ALLOW, ...row.quirks.launch.envAllow];
      const base = Object.fromEntries([...named, "NOT_ON_ITS_LIST"].map((n) => [n, `the daemon's ${n}`]));
      const env = new AcpAgentBackend({ id: row.id, pluginId: row.pluginId, bundled: true, name: row.name, quirks: row.quirks, clock: new FakeClock(), wire: () => undefined, admissions: {}, baseEnv: base } as never).listEnv();
      for (const [name, value] of Object.entries(env)) expect([name, value === base[name] || value === row.quirks.launch.envSet[name]]).toEqual([name, true]);
      expect(env["NOT_ON_ITS_LIST"]).toBeUndefined();
      const { asked, started } = await startOf(row.id);
      expect(asked).toEqual([]);
      // The model goes to it by its own id, with nothing of a provider's beside it.
      expect(Object.keys(started[0]!).sort()).toEqual(["backend", "caller", "model", "prompt", "root"]);
      expect(storedKeyOf(row.id, MODEL)).toBeUndefined();
    });
  }

  test("another plugin's agent: the same", async () => {
    expect((await startOf("someones-agent")).asked).toEqual([]);
  });
});

describe("MOSS's own agents are given one", () => {
  test("both ids are kept for them, and a start of either asks about the key of its model's provider; a model that needs none doesn't", async () => {
    expect([...RESERVED_BACKEND_IDS].sort()).toEqual(["moss", "moss-code"]);
    for (const id of RESERVED_BACKEND_IDS) {
      expect((await startOf(id)).asked).toEqual([MODEL]);
      expect(storedKeyOf(id, MODEL)).toBe("acme");
      expect(storedKeyOf(id, "winter-test/calls")).toBeUndefined();
      expect(storedKeyOf(id, undefined)).toBeUndefined();
    }
  });
});
