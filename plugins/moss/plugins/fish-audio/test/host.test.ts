// The plugin's host half (../host/index.ts): its `moss.voice.providers` entry speaks in the formats the app plays and
// writes down push-to-talk audio, with every request going through the keyed fetch it is handed, which adds the key.
import { describe, expect, test } from "bun:test";
import { speechModelsOf } from "@waifucave/clover-provider-catalog";
import { FISH_SECRET, listen, ready, speak } from "../host/index";
import manifest from "../moss.json" with { type: "json" };
import { voiceModel } from "@waifucave/clover-provider-runtime";
import { FakeFish } from "./fake-fish";

const KEY = "test-key-not-a-secret";
const VOICE = "1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f";
type VoiceContext = Parameters<typeof speak>[1];

function context(fish: FakeFish, seen: { auth?: string | false }[] = []): VoiceContext {
  return {
    signal: new AbortController().signal,
    api: {
      net: {
        fetch: (url, init = {}, opts = {}) => {
          seen.push(opts);
          const headers = new Headers(init.headers);
          if (opts.auth === FISH_SECRET) headers.set("authorization", `Bearer ${KEY}`);
          return fish.fetch(url, { ...init, headers });
        },
      },
    },
  };
}

const bytesOf = async (s: ReadableStream<Uint8Array>): Promise<Uint8Array> => new Uint8Array(await new Response(s).arrayBuffer());

describe("MOSS Voice's provider entry (speak) and the core's voices entry (listen)", () => {
  test("ready: set up with a key saved; not, with none (the keyed fetch's no_credential), and it says where to add it", async () => {
    const fish = new FakeFish({ key: KEY, ttfaMs: 0, chunkMs: 0 });
    expect(await ready({}, context(fish))).toMatchObject({ ready: true });
    const noKey: VoiceContext = {
      signal: new AbortController().signal,
      api: { net: { fetch: async () => { throw Object.assign(new Error("no key"), { code: "no_credential" }); } } },
    };
    expect(await ready({}, noKey)).toEqual({ ready: false, needs: "key", why: "add your Fish Audio key in Settings first", languages: expect.arrayContaining(["de", "en"]) });
    // A key Fish refuses is said before anything is spoken into it; Fish being down isn't the person's doing.
    expect(await ready({}, context(new FakeFish({ key: "another", ttfaMs: 0, chunkMs: 0 })))).toMatchObject({ ready: false, needs: "new-key", why: "Fish Audio didn't take your key" });
    expect(await ready({}, { signal: noKey.signal, api: { net: { fetch: async () => { throw new TypeError("no route"); } } } })).toMatchObject({ ready: true });
  });

  test("speaks with the free model as PCM at 24 kHz by default, asking the core for its key by name; every model it offers is one it knows", async () => {
    const fish = new FakeFish({ key: KEY, ttfaMs: 0, chunkMs: 0 });
    const seen: { auth?: string | false }[] = [];
    const audio = await bytesOf(await speak({ text: "Hello there.", voice: VOICE, format: "pcm16-24k" }, context(fish, seen)));
    expect([audio.length > 0, audio.length % 2]).toEqual([true, 0]);
    expect(seen).toEqual([{ auth: "fish-api-key" }]);
    expect(fish.calls.at(-1)).toMatchObject({ path: "/v1/tts", model: "s2.1-pro-free", status: 200 });
    await expect(speak({ text: "x", voice: VOICE, model: "s9" }, context(fish))).rejects.toThrow('Fish Audio has no voice model "s9" here');
    const { models } = manifest.contributes["moss.voice.providers"][0]!;
    for (const m of models) expect(voiceModel(`fish-audio/${m.id}`)?.built).toBe(true);
    // The newer free one lacks languages the default speaks, and says which where it is chosen.
    expect(models.map((m) => m.id).slice(0, 2)).toEqual(["s2.1-pro-free", "s3-pro-free"]);
    expect(models[1]!.help).toContain("Swahili");
    expect(voiceModel("fish-audio/s3-pro-free")!.languages).not.toContain("sw");
  });

  test("MOSS Voice's listen: the push-to-talk recording whole, written down", async () => {
    const fish = new FakeFish({ key: KEY, ttfaMs: 0, chunkMs: 0, balanceUsd: 1 });
    const said = "What's on my calendar?";
    const spoken = await bytesOf(await speak({ text: said, voice: VOICE, format: "pcm16-24k" }, context(fish)));
    const seen: { auth?: string | false }[] = [];
    // The price of the day: the list has another one from 2027 on.
    const today = new Date().toISOString().slice(0, 10), hour = speechModelsOf("fish-audio")[0]!.recording.price.findLast((p) => p.from === undefined || p.from <= today)!.perHourUsd;
    expect(hour).toBe(today < "2027-01-01" ? 0.06 : 0.16);
    expect(await listen({ audio: spoken, format: "pcm16-16k", language: "en-US" }, context(fish, seen))).toEqual({ text: said, seconds: 2.2, costUsd: expect.closeTo((hour / 3_600) * 2.2, 9) });
    expect(seen).toEqual([{ auth: "fish-api-key" }]);
    expect(fish.calls.at(-1)).toMatchObject({ path: "/v1/asr", model: "transcribe-2-pro", billedModel: "transcribe-2-pro", status: 200 });
    // Anything else it doesn't know is the cassette's transcript.
    const again = () => listen({ audio: new Uint8Array(32_000), format: "pcm16-16k" }, context(fish));
    expect(await again()).toMatchObject({ text: "Hello from the other side.", seconds: 1 });
    await expect(listen({ format: "pcm16-16k" }, context(fish))).rejects.toThrow("a listener is given a recording");
    // What keeps an account from it is said as something the person can act on, never Fish's own words.
    fish.balanceUsd = 0;
    expect(await again()).toEqual({ note: "Your Fish Audio account has no credit left." });
    fish.asrForbidden = true;
    expect(await again()).toEqual({ note: "Fish Audio doesn't let your account write down speech." });
  });

  test("the sentence beside the choice says the prices the SDK's list has, and where the words go", () => {
    const { about } = manifest.contributes["moss.voice.providers"][0]!;
    const { price } = speechModelsOf("fish-audio")[0]!.recording;
    expect(price.map((p) => p.from)).toEqual([undefined, "2027-01-01"]);
    expect(about).toBe(`It costs $${price[0]!.perHourUsd.toFixed(2)} an hour ($${price[1]!.perHourUsd.toFixed(2)} from 2027) on your own Fish Audio account, and what you say goes to Fish Audio.`);
  });
});
