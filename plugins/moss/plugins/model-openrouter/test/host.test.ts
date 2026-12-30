// moss/model-openrouter's host half: it asks OpenRouter alone, with the models' key by name; and says so when the key stays at an address of the person's own.
import { expect, test } from "bun:test";
import { listen, ready } from "../host/index";

type Fetch = Parameters<typeof ready>[1]["api"]["net"]["fetch"];
const ctx = (fetch: Fetch) => ({ signal: new AbortController().signal, api: { net: { fetch } } });
const recording = { audio: new Uint8Array(32_000), format: "pcm16-16k" };

test("a recording goes to OpenRouter's own host with the `api-key` entry, and comes back as text", async () => {
  const asked: [string, unknown][] = [];
  const c = ctx(async (url, _init, options) => { asked.push([new URL(url).origin + "/", options?.auth]); return Response.json({ text: "Run the tests." }); });
  expect(await ready({}, c)).toMatchObject({ ready: true });
  expect(await listen(recording, c)).toEqual({ text: "Run the tests.", seconds: 1, costUsd: expect.closeTo(0.27 / 3_600, 9) });
  expect(asked).toEqual(Array(2).fill(["https://openrouter.ai/", "api-key"]));
});

test("with OpenRouter set to an address of the person's own, it says so", async () => {
  const c = ctx(async () => { throw Object.assign(new Error("its key goes there and nowhere else"), { code: "refused", detail: { ownAddress: true } }); });
  expect(await ready({}, c)).toEqual({ ready: false, why: "set to an address of your own, which MOSS doesn't use for speech" });
  expect(await listen(recording, c)).toEqual({ note: "OpenRouter is set to an address of your own, which MOSS doesn't use for speech." });
});
