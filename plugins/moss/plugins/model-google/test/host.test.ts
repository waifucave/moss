// moss/model-google: its handler describes the adapter its catalog file names, and serves exactly this plugin's rows.
import { describe, expect, test } from "bun:test";
import catalogFile from "../catalog.json" with { type: "json" };
import { voiceModel } from "@waifucave/clover-provider-runtime";
import manifest from "../moss.json" with { type: "json" };
import { adapter, ENTRY, modelAdapter, speak } from "../host/index";

describe("moss/model-google", () => {
  test("describes the adapter its catalog file names, on interface 1", () => {
    const d = adapter.describe();
    expect(d.interfaceVersion).toBe(1);
    expect(d.id).toBe(catalogFile.provider.adapterId);
    expect(d.family).toBe(modelAdapter.family);
    expect(ENTRY.provider).toBe("google");
  });

  test("its rows are its provider's, and the adapter reads its capabilities from them", () => {
    expect(catalogFile.rows.length).toBeGreaterThan(0);
    for (const row of catalogFile.rows) expect(row.providerId).toBe("google");
    const row = catalogFile.rows[0] as never;
    expect(["native", "emulated", "none"]).toContain(modelAdapter.capabilities(row).toolCalling);
  });
});

test("as a voice it asks Google's own host with the same key, and offers only models it speaks with", async () => {
  const asked: [string, unknown][] = [];
  const said = speak({ text: "Hello." }, { signal: new AbortController().signal, api: { net: { fetch: async (url, _init, options) => { asked.push([new URL(url).host, options?.auth]); return Response.json({}, { status: 403 }); } } } });
  await expect(said).rejects.toThrow("Google");
  expect(asked[0]).toEqual(["generativelanguage.googleapis.com", "api-key"]);
  for (const m of manifest.contributes["moss.voice.providers"][0]!.models) expect(voiceModel(`google/${m.id}`)?.built).toBe(true);
});
