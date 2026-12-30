// moss/model-alibaba's host half: whether a talk can be held, asked of the person's own workspace with the models' key by name. The talk itself: the core's
// `test/runtime-sdk/model-plugins/conversations.test.ts`, over the real keyed socket.
import { expect, test } from "bun:test";
import { ready, talk } from "../host/index";

type Ctx = Parameters<typeof ready>[1];
const ctx = (typed: { workspaceId?: string }, fetch: Ctx["api"]["net"]["fetch"]): Ctx => ({ signal: new AbortController().signal, api: { net: { fetch }, settings: { get: async (key: string) => typed[key as "workspaceId"] as never } } });

test("it asks the workspace the settings name now, and says when the key is missing or isn't taken", async () => {
  const asked: [string, unknown][] = [], typed = { workspaceId: "ws-one" };
  const c = ctx(typed, async (url, _init, options) => { asked.push([url, options?.auth]); return new Response("", { status: 404 }); });
  expect(await ready({}, c)).toEqual({ ready: true });
  typed.workspaceId = "ws-two";
  expect(await ready({}, c)).toEqual({ ready: true });
  expect(asked).toEqual([["https://ws-one.ap-southeast-1.maas.aliyuncs.com/", "api-key"], ["https://ws-two.ap-southeast-1.maas.aliyuncs.com/", "api-key"]]);
  expect(await ready({}, ctx(typed, async () => new Response("", { status: 401 })))).toEqual({ ready: false, why: "Alibaba Cloud didn't take your key", needs: "new-key" });
  expect(await ready({}, ctx(typed, async () => { throw Object.assign(new Error("none"), { code: "no_credential" }); }))).toMatchObject({ ready: false, needs: "key" });
  expect(await talk.hear({ talk: "nobody's", audio: new Uint8Array(2) })).toEqual({ on: false });
});
