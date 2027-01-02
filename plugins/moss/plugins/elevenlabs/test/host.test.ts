// moss/elevenlabs' host half: it asks ElevenLabs alone, with the plugin's key by name, and offers only models it knows.
import { expect, test } from "bun:test";
import { voiceModel } from "@waifucave/clover-provider-runtime";
import { ELEVEN_SECRET, ready, speak, voices } from "../host/index";
import manifest from "../moss.json" with { type: "json" };

type Fetch = Parameters<typeof ready>[1]["api"]["net"]["fetch"];
const ctx = (fetch: Fetch) => ({ signal: new AbortController().signal, api: { net: { fetch } } });

test("a text goes to ElevenLabs' own host with the plugin's key, in its default voice where none is named, and comes back as sound", async () => {
  const asked: [string, unknown][] = [];
  const c = ctx(async (url, _init, options) => { asked.push([new URL(url).host, options?.auth]); return new Response(new Uint8Array(4_800)); });
  const sound = new Uint8Array(await new Response(await speak({ text: "Hello there.", format: "pcm16-24k" }, c)).arrayBuffer());
  expect(sound.length).toBe(4_800);
  expect(asked).toEqual([["api.elevenlabs.io", ELEVEN_SECRET]]);
});

test("without a key it says what is missing; a refused one too", async () => {
  expect(await ready({}, ctx(async () => { throw Object.assign(new Error("no key"), { code: "no_credential" }); }))).toMatchObject({ ready: false, why: expect.stringContaining("ElevenLabs key") });
  expect(await ready({}, ctx(async () => Response.json({}, { status: 401 })))).toMatchObject({ ready: false });
});

test("the key goes in ElevenLabs' own header, and every model it offers is one it speaks with", () => {
  expect(manifest.auth[0]).toMatchObject({ secret: ELEVEN_SECRET, placement: { header: "xi-api-key" } });
  for (const m of manifest.contributes["moss.voice.providers"][0]!.models) expect(voiceModel(`elevenlabs/${m.id}`)?.built).toBe(true);
});

test("its voices are asked for at its own host with the plugin's key, and what it says is a choice; without a key it says so", async () => {
  const asked: [string, unknown][] = [];
  const c = ctx(async (url, _init, options) => { asked.push([new URL(url).host, options?.auth]); return Response.json({ voices: [{ voice_id: "v1", name: "Clara", description: "warm" }], has_more: true }); });
  expect(await voices({}, c)).toMatchObject({ voices: [{ id: "v1", name: "Clara" }], more: true });
  expect(asked).toEqual([["api.elevenlabs.io", ELEVEN_SECRET]]);
  expect(await voices({}, ctx(async () => { throw Object.assign(new Error("no key"), { code: "no_credential" }); }))).toHaveProperty("note");
  expect(manifest.contributes["moss.voice.providers"][0]!.voices).toBe("voices");
});
