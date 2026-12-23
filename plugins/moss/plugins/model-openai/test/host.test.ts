// moss/model-openai's host half: it asks OpenAI alone, with the models' key by name; and says so when the key stays at an address of the person's own.
import { expect, test } from "bun:test";
import { listen, ready } from "../host/index";

type Fetch = Parameters<typeof ready>[1]["api"]["net"]["fetch"];
const ctx = (fetch: Fetch) => ({ signal: new AbortController().signal, api: { net: { fetch } } });
const recording = { audio: new Uint8Array(32_000), format: "pcm16-16k" };

test("a recording goes to OpenAI's own host with the `api-key` entry, and comes back as text", async () => {
  const asked: [string, unknown][] = [];
  const c = ctx(async (url, _init, options) => { asked.push([new URL(url).origin + "/", options?.auth]); return Response.json({ text: "Run the tests." }); });
  expect(await ready({}, c)).toMatchObject({ ready: true });
  expect(await listen(recording, c)).toEqual({ text: "Run the tests." });
  expect(asked).toEqual(Array(2).fill(["https://api.openai.com/", "api-key"]));
});

test("with OpenAI set to an address of the person's own, it says so", async () => {
  const c = ctx(async () => { throw Object.assign(new Error("its key goes there and nowhere else"), { code: "refused", detail: { ownAddress: true } }); });
  expect(await ready({}, c)).toEqual({ ready: false, why: "set to an address of your own, which MOSS doesn't use for speech" });
  expect(await listen(recording, c)).toEqual({ note: "OpenAI is set to an address of your own, which MOSS doesn't use for speech." });
});

test("what it waits for is said: the person's key, or another in place of the one OpenAI refused", async () => {
  const none = ctx(async () => { throw Object.assign(new Error("no key"), { code: "no_credential" }); });
  expect(await ready({}, none)).toMatchObject({ ready: false, needs: "key", why: "add your OpenAI key in Settings first" });
  const wrong = ctx(async () => Response.json({ error: { message: "bad key" } }, { status: 401 }));
  expect(await ready({}, wrong)).toMatchObject({ ready: false, needs: "new-key", why: "OpenAI didn't take your key" });
});
