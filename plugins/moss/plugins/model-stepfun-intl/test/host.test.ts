// moss/model-stepfun-intl's host half: whether a talk can be held, asked of StepFun's own host with the models' key by name. The talk itself: the core's
// `test/runtime-sdk/model-plugins/conversations.test.ts`, over the real keyed socket.
import { expect, test } from "bun:test";
import { ready } from "../host/index";

type Fetch = Parameters<typeof ready>[1]["api"]["net"]["fetch"];
const ctx = (fetch: Fetch) => ({ signal: new AbortController().signal, api: { net: { fetch } } });

test("it asks StepFun's own host alone, and says when the key is missing or isn't taken", async () => {
  const asked: [string, unknown][] = [];
  expect(await ready({}, ctx(async (url, _init, options) => { asked.push([url, options?.auth]); return new Response("", { status: 404 }); }))).toEqual({ ready: true });
  expect(asked).toEqual([["https://api.stepfun.ai/", "api-key"]]);
  expect(await ready({}, ctx(async () => new Response("", { status: 401 })))).toEqual({ ready: false, why: "StepFun didn't take your key", needs: "new-key" });
  expect(await ready({}, ctx(async () => { throw Object.assign(new Error("none"), { code: "no_credential" }); }))).toMatchObject({ ready: false, needs: "key" });
});
