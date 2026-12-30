// Four model plugins also write down what the person says, as entries of MOSS Voice's point (spec §6.6): each one's host half over the core's own keyed fetch,
// with the key its models use, to the one host its manifest names; and its models stay when MOSS Voice isn't there.
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { SPEECH_MODELS, VOICE_MODELS } from "@waifucave/clover-provider-catalog";
import { catalogPointDecl } from "@waifucave/moss-plugin-sdk";
import type { PluginRecord } from "../../../src/contracts/plugin-registry";
import { FakePluginRegistry } from "../../../src/contracts/fakes/plugin-registry";
import { fetchErrorFrom, fetchFailure } from "../../../src/plugin-host/fetch-wire";
import { BUNDLED_CHILDREN_DIR, modelPluginFolder, modelPluginId } from "../../../src/runtime-sdk/model-plugins/bundled";
import { keychainModelPluginCredentials } from "../../../src/runtime-sdk/model-plugins/keychain-tokens";
import { modelPluginApiHandlers } from "../../../src/runtime-sdk/model-plugins/plugin-api";

/** The SDK's speech model each writes it down with, and the name the person knows it by. */
const SPEECH_LISTENERS: Readonly<Record<string, { model: string; name: string }>> = {
  google: { model: "google/gemini-transcribe-1", name: "Google" },
  openai: { model: "openai/gpt-transcribe", name: "OpenAI" },
  openrouter: { model: "openrouter/openai/gpt-transcribe", name: "OpenRouter" },
  xai: { model: "xai/grok-voice-transcribe-2.0", name: "xAI" },
};
/** What an hour of recordings costs with it: what is said to have been spent on one goes to Usage. */
const hourly = (model: string): number => SPEECH_MODELS.find((m) => m.id === model)!.recording.price[0]!.perHourUsd;
const KEY = "dummy-key-for-the-listener";
const HOSTS: Record<string, string> = { google: "generativelanguage.googleapis.com", openai: "api.openai.com", openrouter: "openrouter.ai", xai: "api.grok.com" };

interface Manifest { capabilities: string[]; contributes: { models: { provider: string }[]; "moss.voice.providers": { id: string; name: string; ready: string; listen: string; about: string; price: string; models?: { id: string; detail: string }[] }[] } }
const manifestOf = (id: string) => Bun.file(join(BUNDLED_CHILDREN_DIR, modelPluginFolder(id), "moss.json")).json() as Promise<Manifest>;
type Handlers = Record<"listen" | "ready", (args: unknown, ctx: unknown) => Promise<unknown>>;

/** The plugin's record as the registry holds a bundled one, and a context whose `net.fetch` is the core's. */
async function world(id: string, key: string | null, ownAddress?: string) {
  const manifest = await manifestOf(id);
  const record = { id: modelPluginId(id), source: "bundled", capabilities: manifest.capabilities, granted: manifest.capabilities, manifest } as unknown as PluginRecord;
  const seen: { host: string; path: string; key: string | null }[] = [];
  const secrets = { get: async (name: string) => (key === null || name !== `${id}:default` ? null : JSON.stringify({ kind: "api-key", key })) };
  const api = modelPluginApiHandlers({
    registry: { get: () => record } as never,
    userEndpoint: () => ownAddress,
    ...keychainModelPluginCredentials({ registry: { get: () => record }, secrets: secrets as never }),
    fetch: async (url, init) => {
      const u = new URL(url);
      const headers = new Headers(init.headers);
      seen.push({ host: u.host, path: u.pathname, key: headers.get("x-goog-api-key") ?? headers.get("authorization") });
      return Response.json({ text: "Run the tests.", steps: [{ type: "model_output", content: [{ type: "text", text: "Run the tests." }] }] });
    },
  });
  // A refusal reaches the host half as it crosses the link.
  const fetch = async (...args: unknown[]) => {
    try { return await api["net.fetch"]!({ pluginId: record.id, process: "moss", record, path: "net.fetch" } as never, args); }
    catch (err) { throw fetchErrorFrom(JSON.parse(JSON.stringify(fetchFailure(err)))); }
  };
  const ctx = { signal: new AbortController().signal, api: { net: { fetch } } };
  const host = (await import(join(BUNDLED_CHILDREN_DIR, modelPluginFolder(id), "host", "index.ts"))) as Handlers;
  return { manifest, seen, ctx, host };
}

describe("a provider's plugin as a listener", () => {
  for (const [id, l] of Object.entries(SPEECH_LISTENERS)) {
    test(`${id}: writes a recording down with its models' key, at its own host; without a key it says so and sends nothing`, async () => {
      const w = await world(id, KEY);
      expect(w.manifest.capabilities).toEqual([`network:${HOSTS[id]}`]);
      expect(await w.host.ready({ language: "de" }, w.ctx)).toMatchObject({ ready: true });
      expect(await w.host.listen({ audio: new Uint8Array(32_000), format: "pcm16-16k", language: "de" }, w.ctx)).toEqual({ text: "Run the tests.", seconds: 1, costUsd: expect.closeTo(hourly(l.model) / 3_600, 9) });
      expect(w.seen.map((s) => [s.host, s.key])).toEqual(Array(2).fill([HOSTS[id], id === "google" ? KEY : `Bearer ${KEY}`]));

      const none = await world(id, null);
      expect(await none.host.ready({}, none.ctx)).toMatchObject({ ready: false, why: `add your ${l.name} key in Settings first` });
      expect(await none.host.listen({ audio: new Uint8Array(32_000), format: "pcm16-16k" }, none.ctx)).toEqual({ note: `To write down what you say, add your ${l.name} key in Settings first.` });
      expect(none.seen).toEqual([]);
    });

    test(`${id}: set to an address of the person's own, it isn't asked and says so`, async () => {
      const own = await world(id, KEY, "http://127.0.0.1:8080");
      expect(await own.host.ready({}, own.ctx)).toEqual({ ready: false, why: "set to an address of your own, which MOSS doesn't use for speech" });
      expect(await own.host.listen({ audio: new Uint8Array(32_000), format: "pcm16-16k" }, own.ctx)).toEqual({ note: `${l.name} is set to an address of your own, which MOSS doesn't use for speech.` });
      expect(own.seen).toEqual([]);
    });

    test(`${id}: its choice says what it costs and where the words go, in one sentence`, async () => {
      const [entry, ...more] = (await manifestOf(id)).contributes["moss.voice.providers"];
      expect(more).toEqual([]);
      // Written by hand in the plugin's folder: a price of the SDK's that moves, or is to change on a day, fails here until the sentence says so.
      const { price: prices, estimated } = SPEECH_MODELS.find((m) => m.id === l.model)!.recording;
      expect(prices).toHaveLength(1);
      const price = prices[0]!.perHourUsd.toFixed(2);
      expect(entry).toMatchObject({ id, name: l.name, ready: "ready", listen: "listen" });
      expect(entry!.about).toContain(`$${price} an hour on your own ${l.name} account`);
      expect(entry!.about.match(/\./g)!.length).toBe(2);
      // It never stands in unasked. Where it speaks too, each of its voice models says the price the SDK's list has.
      const speaks = VOICE_MODELS.filter((m) => m.provider === id && m.built);
      expect(Object.keys(entry!).sort()).toEqual(speaks.length > 0 ? ["about", "id", "listen", "models", "name", "ownVoice", "price", "ready", "speak", "voices"] : ["about", "id", "listen", "name", "price", "ready"]);
      if (speaks.length > 0) expect(entry).toMatchObject({ voices: "voices" });
      for (const m of speaks) for (const p of m.price) expect(entry!.models!.find((x) => x.id === m.upstreamId)?.detail).toContain(`$${p.per === "hour" ? p.usd.toFixed(2) : p.usd}`);
      expect(entry!.price).toBe(`${estimated === true ? "About " : ""}$${price} an hour`);
    });
  }

  test("without MOSS Voice only the listener waits: the models are offered", async () => {
    const registry = new FakePluginRegistry({ catalog: catalogPointDecl, plugins: [{ id: "listens", manifest: (await manifestOf("openai")) as never }] });
    expect(registry.get("listens")?.state).toBe("running");
    expect(registry.entries("models").filter((c) => c.pluginId === "listens").map((c) => c.state)).toEqual(["active"]);
    expect(registry.entries("moss.voice.providers").map((c) => c.state)).toEqual(["waiting"]);
  });
});
