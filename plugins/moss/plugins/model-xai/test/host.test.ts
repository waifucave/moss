// moss/model-xai's host half: it asks xAI alone, with the models' key by name; and says so when the key stays at an address of the person's own.
import { expect, test } from "bun:test";
import { listen, ready, speak } from "../host/index";

type Fetch = Parameters<typeof ready>[1]["api"]["net"]["fetch"];
const ctx = (fetch: Fetch) => ({ signal: new AbortController().signal, api: { net: { fetch } } });
const recording = { audio: new Uint8Array(32_000), format: "pcm16-16k" };

test("a recording goes to xAI's own host with the `api-key` entry, and comes back as text", async () => {
  const asked: [string, unknown][] = [];
  const c = ctx(async (url, _init, options) => { asked.push([new URL(url).origin + "/", options?.auth]); return Response.json({ text: "Run the tests." }); });
  expect(await ready({}, c)).toMatchObject({ ready: true });
  expect(await listen(recording, c)).toEqual({ text: "Run the tests.", seconds: 1, costUsd: expect.closeTo(0.1 / 3_600, 9) });
  expect(asked).toEqual(Array(2).fill(["https://api.grok.com/", "api-key"]));
});

test("with xAI set to an address of the person's own, it says so", async () => {
  const c = ctx(async () => { throw Object.assign(new Error("its key goes there and nowhere else"), { code: "refused", detail: { ownAddress: true } }); });
  expect(await ready({}, c)).toEqual({ ready: false, why: "set to an address of your own, which MOSS doesn't use for speech" });
  expect(await listen(recording, c)).toEqual({ note: "xAI is set to an address of your own, which MOSS doesn't use for speech." });
});

test("a text is spoken by xAI's own host with the same key, in its default voice where none is named", async () => {
  const asked: [string, unknown][] = [];
  const c = ctx(async (url, _init, options) => { asked.push([new URL(url).origin + "/", options?.auth]); return new Response(new Uint8Array(4_800)); });
  expect((await new Response(await speak({ text: "Hello.", format: "pcm16-24k" }, c)).arrayBuffer()).byteLength).toBe(4_800);
  expect(asked).toEqual([["https://api.grok.com/", "api-key"]]);
});
