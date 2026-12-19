// `model.complete` through the router: a host half serving a session's tool call gets one completion on that
// session's provider's light model (the titles job's choice for the session's model), or on a named tag; outside a
// tool call, from a component, with no model to run or on a provider error it is refused plainly. No key is handed
// to the plugin: the run is the internal provider's, over recorded fake answers only.
import { describe, expect, test } from "bun:test";
import { API_CALLS } from "@waifucave/moss-plugin-sdk";
import { modelApi } from "../api/model";
import { createApiRouter } from "../api/router";
import type { InternalCall, InternalRouter } from "../../providers/internal-router";
import type { ModelTag } from "../../runtime-sdk/model-tag";
import type { Provider } from "../../providers/types";

const record = { id: "luna", enabled: true, state: "running", granted: [] } as never;

function fakeProvider(reply: string): Provider {
  return {
    id: "fake",
    models: () => [],
    async *streamTurn() {
      yield { type: "text_delta" as const, delta: reply };
      yield { type: "done" as const, stopReason: "end_turn" as const };
    },
  };
}

function fakeRouter(call: InternalCall): InternalRouter & { asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    view: {} as never,
    quota: {} as never,
    quotaFor: () => undefined,
    effectiveTag: () => call.tag,
    resolve: (_role, _settings, opts) => {
      asked.push(`resolve:${opts?.lightOf ?? ""}`);
      return call;
    },
    resolveTag: (tag) => {
      asked.push(`tag:${tag}`);
      return { ...call, tag, model: tag.split("/")[1] ?? call.model };
    },
  } as InternalRouter & { asked: string[] };
}

const callFor = (provider: Provider): InternalCall => ({
  provider, model: "light-1", tag: "fake/light-1" as ModelTag, providerId: "fake",
});

function setup(router: InternalRouter | null, sessionModel?: (id: string) => string | undefined) {
  const handlers = modelApi({ router: () => router, settings: () => ({} as never), ...(sessionModel === undefined ? {} : { sessionModel }) });
  const r = createApiRouter({ registry: { get: () => record }, handlers: [handlers] });
  const inCall = { caller: { kind: "session", sessionId: "s_1", sessionKind: "bot" as const }, invocation: { id: "i1", server: "web", tool: "WebFetch" } };
  const call = (o: Record<string, unknown>) => r({ pluginId: "luna", process: "own", path: "model.complete", args: [{ messages: [{ role: "user", content: "q" }] }], ...inCall, ...o } as never);
  return { call, inCall };
}
const say = (p: Promise<unknown>) => p.then(() => "served", (e: Error) => e.message);

describe("model.complete", () => {
  test("catalog: a host half's call, no capability", () => {
    expect(API_CALLS["model.complete"]).toEqual({ where: "host" });
  });

  test("in a tool call it answers on the light model of the session's model's family, asked with that tag", async () => {
    const router = fakeRouter(callFor(fakeProvider("the answer")));
    const { call } = setup(router, (id) => (id === "s_1" ? "fake/big-1" : undefined));
    expect(await call({})).toEqual({ text: "the answer", model: "fake/light-1" });
    expect(router.asked).toEqual(["resolve:fake/big-1"]);
  });

  test("without a session model it asks the titles job's own answer; a named tag resolves on its own provider", async () => {
    const router = fakeRouter(callFor(fakeProvider("ok")));
    const { call } = setup(router);
    expect(await call({})).toMatchObject({ text: "ok" });
    expect(await call({ args: [{ messages: [{ role: "user", content: "q" }], model: "other/small-2" }] })).toEqual({ text: "ok", model: "other/small-2" });
    expect(router.asked).toEqual(["resolve:", "tag:other/small-2"]);
  });

  test("a refusal from the router is refused plainly, with its reason and no text", async () => {
    const router = fakeRouter(callFor(fakeProvider("unused")));
    router.resolve = () => ({ reason: "no-default-model" as const, detail: "fake serves no light model of any family", tag: null });
    const { call } = setup(router, () => "fake/big-1");
    const err = await say(call({}));
    expect(err).toContain("no reader model could be resolved");
    expect(err).toContain("fake serves no light model");
    expect(err).not.toBe("served");
  });

  test("outside a tool call, as the plugin, or from a component it is refused", async () => {
    const { call, inCall } = setup(fakeRouter(callFor(fakeProvider("x"))));
    expect(await say(call({ caller: { kind: "plugin", pluginId: "luna" } }))).toContain("tool call");
    expect(await say(call({ invocation: undefined }))).toContain("tool call");
    expect(await say(call({ process: "ui" }))).toContain("host code");
    expect(inCall.caller.kind).toBe("session");
  });

  test("bad messages are invalid; a provider error is refused with its code only", async () => {
    const { call } = setup(fakeRouter(callFor(fakeProvider("x"))));
    expect(await say(call({ args: [{ messages: [] }] }))).toContain("messages");
    expect(await say(call({ args: [{ messages: [{ role: "user", content: 3 }] }] }))).toContain("text");
    const failing: Provider = {
      id: "fake", models: () => [],
      async *streamTurn() { yield { type: "error" as const, code: "auth" as const, message: "PROBE_SECRET=dummy" }; },
    };
    const { call: call2 } = setup(fakeRouter(callFor(failing)));
    const err = await say(call2({}));
    expect(err).toContain("auth");
    expect(err).not.toContain("dummy");
  });

  test("with no router wired it is refused plainly", async () => {
    const { call } = setup(null);
    expect(await say(call({}))).toContain("not wired");
  });
});
