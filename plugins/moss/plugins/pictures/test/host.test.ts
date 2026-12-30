// moss/pictures' host half over a stand-in for the plugin API: which model draws, what is told of its cost and when, and which files it reads.
import { describe, expect, test } from "bun:test";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { INPUT_SCHEMA, QUOTE_TOOL, serve, tool, writeIn, type Model, type PicturesApi } from "../host/index";
import manifest from "../moss.json" with { type: "json" };

const model = (id: string, title: string, more: Partial<Model> = {}): Model => ({ id, title, words: "", sizes: [], maxCount: 4, takesImages: 4, mask: true, transparent: false, ...more });
const MODELS: Record<string, Model[]> = {
  google: [model("google/big", "Big", { usd: 0.24 }), model("google/lite", "Lite", { usd: 0.03 })],
  openai: [model("openai/flare", "Flare", { usdPerMillion: 30 })],
};
const entry = (id: string, name: string) => ({ pluginId: `moss/model-${id}`, entryId: id, value: { name } });

interface Asked { handler: string; provider: string; args: Record<string, unknown> }
function world(o: { notReady?: string[]; setting?: string; answer?: Record<string, unknown>; bytes?: number[] } = {}) {
  const asked: Asked[] = [], said: string[] = [];
  const settings = { model: o.setting ?? "" };
  const api: PicturesApi = {
    settings: { get: async <T>() => settings.model as T },
    points: {
      entries: async <T>() => [entry("openai", "OpenAI"), entry("google", "Google")] as never as T[] & never,
      call: (async (_p: string, e: { entryId: string }, handler: string, args: Record<string, unknown>) => {
        asked.push({ handler, provider: e.entryId, args });
        if (handler === "ready") return o.notReady?.includes(e.entryId) ? { ready: false, why: "add your key in Settings first" } : { ready: true };
        if (handler === "models") return MODELS[e.entryId];
        const m = MODELS[e.entryId]!.find((x) => x.id === args.model)!, count = (args.count as number | undefined) ?? 1;
        return count > m.maxCount ? { refused: `${m.title} makes at most ${m.maxCount}.` } : { model: m.id, title: m.title, count, ...(m.usd === undefined ? { words: "billed by tokens" } : { usd: m.usd * count, words: `about $${m.usd * count}` }) };
      }) as PicturesApi["points"]["call"],
      stream: (async (_p: string, e: { entryId: string }, _h: string, args: Record<string, unknown>) => {
        asked.push({ handler: "draw", provider: e.entryId, args });
        said.push("asked the maker");
        const bytes = o.bytes ?? [1, 2, 3];
        const head = o.answer ?? { model: args.model, images: [{ format: "png", bytes: bytes.length }] };
        return new Blob([`${JSON.stringify(head)}\n`, new Uint8Array("refused" in head ? [] : bytes)]).stream();
      }) as PicturesApi["points"]["stream"],
    },
  };
  return { api, asked, said, settings, notice: async (s: Record<string, unknown>) => void said.push(`spend ${s.provider}/${s.model} ${s.usd}`) };
}
const text = (r: { content: Record<string, unknown>[] }): string => String(r.content[0]!.text);
const drawn = (w: ReturnType<typeof world>) => w.asked.filter((a) => a.handler === "draw").map((a) => a.args);
const inTemp = async <T>(run: (temp: string) => Promise<T>): Promise<T> => {
  const temp = await mkdtemp(join(tmpdir(), "pictures-"));
  try { return await run(temp); } finally { await rm(temp, { recursive: true, force: true }); }
};

describe("GenerateImage", () => {
  test("with nothing chosen the cheapest ready model draws, and the answer says so", () => inTemp(async (temp) => {
    const w = world();
    const r = await tool(w.api, { temp }).make({ prompt: "A red boat, at dawn!" }, { notice: w.notice });
    expect(text(r)).toBe("Drawn with Lite (Google), about $0.03. No image model is chosen, so the cheapest ready one was used; another can be chosen in Settings.");
    const link = r.content[1]!;
    expect([link.type, link.name, link.mimeType, link._meta]).toEqual(["resource_link", "A-red-boat-at-dawn", "image/png", { "moss/output": true }]);
    expect([...await readFile(fileURLToPath(String(link.uri)))]).toEqual([1, 2, 3]);
    // The room taken for it became the picture: none is left over.
    expect((await readdir(temp)).filter((f) => f.endsWith(".room"))).toEqual([]);
    expect(r.structuredContent).toEqual({ kind: "cost", label: "Lite", value: "about $0.03" });
    expect(r._meta).toEqual({ "moss/spend": { provider: "google", model: "lite", usd: 0.03 } });
    expect(w.said).toEqual(["spend google/lite 0.03", "asked the maker"]);
  }));

  test("with no room to keep a picture, none is asked for and nothing is billed", () => inTemp(async (temp) => {
    await writeFile(join(temp, "file"), "x");
    const w = world();
    const r = await tool(w.api, { temp: join(temp, "file") }).make({ prompt: "x" }, { notice: w.notice });
    expect([text(r), r._meta, drawn(w).length, w.said]).toEqual(["There isn't room on this environment's disk to keep a picture, so none was asked for. Free some space first.", { "moss/spend": { none: true } }, 0, []]);
  }));

  test("once the maker has answered, every picture that can be written is handed over, a large one first included", () => inTemp(async (temp) => {
    const big = 9 * 1024 * 1024;
    const w = world({ answer: { model: "google/lite", images: [{ format: "png", bytes: big }, { format: "png", bytes: 3 }] }, bytes: [...new Array<number>(big).fill(1), 2, 3, 4] });
    const r = await tool(w.api, { temp }).make({ prompt: "x", count: 2 });
    const sizes = await Promise.all(r.content.slice(1).map(async (l) => (await readFile(fileURLToPath(String(l.uri)))).length));
    expect(sizes).toEqual([big, 3]);
    let n = 0;
    const some = world({ answer: { model: "google/lite", images: [{ format: "png", bytes: 1 }, { format: "png", bytes: 1 }] }, bytes: [1, 2] });
    const half = await tool(some.api, { temp, write: async (room, others, to, bytes) => { if (++n === 2) throw new Error("full"); return writeIn(room, others, to, bytes); } }).make({ prompt: "x", count: 2 });
    expect([half.content.length, half.isError]).toEqual([2, undefined]);
    expect(text(half)).toContain("1 of 2 couldn't be written to this environment's disk, though drawn and billed.");
    expect(half._meta).toEqual({ "moss/spend": { provider: "google", model: "lite", usd: 0.06 } });
  }));

  test("a maker that isn't ready is passed over, and with none ready it says why", () => inTemp(async (temp) => {
    const w = world({ notReady: ["google"] });
    const r = await tool(w.api, { temp }).make({ prompt: "x" }, { notice: w.notice });
    expect(text(r)).toStartWith("Drawn with Flare (OpenAI), billed by tokens.");
    const none = await tool(world({ notReady: ["google", "openai"] }).api, { temp }).make({ prompt: "x" });
    expect([text(none), none.isError, none._meta]).toEqual(["No image model is ready. OpenAI: add your key in Settings first; Google: add your key in Settings first.", true, { "moss/spend": { none: true } }]);
  }));

  test("the person's choice draws, and a model the call names over it", () => inTemp(async (temp) => {
    const w = world({ setting: "moss/model-google#google#google/big" });
    const t = tool(w.api, { temp });
    expect(text(await t.make({ prompt: "x" }))).toBe("Drawn with Big (Google), about $0.24.");
    expect(text(await t.make({ prompt: "x", model: "flare" }))).toStartWith("Drawn with Flare (OpenAI)");
    expect(text(await t.make({ prompt: "x", model: "none-such" }))).toStartWith('There is no image model "none-such". Those here: openai/flare, google/big, google/lite.');
  }));

  test("the card's words, and the call is held to them when the choice has changed since", () => inTemp(async (temp) => {
    const w = world();
    const t = tool(w.api, { temp });
    const q = await t.quote({ prompt: "x", count: 2 });
    expect(text(q)).toBe("Lite from Google · 2 pictures · about $0.06");
    expect(q._meta).toEqual({ "moss/fixed": { model: "moss/model-google#google#google/lite", count: 2 }, "moss/sendsTo": "Google" });
    w.settings.model = "moss/model-google#google#google/big";
    await t.make({ prompt: "x", count: 4 }, { fixed: q._meta!["moss/fixed"] });
    expect(drawn(w)).toEqual([{ prompt: "x", count: 2, model: "google/lite" }]);
  }));

  test("a refusal is said as it came, and is billed only where that isn't known", () => inTemp(async (temp) => {
    const no = world({ answer: { refused: "Google refused to draw this: it is against its rules." } });
    const r = await tool(no.api, { temp }).make({ prompt: "x" }, { notice: no.notice });
    expect([text(r), r._meta, drawn(no).length]).toEqual(["Google refused to draw this: it is against its rules.", { "moss/spend": { none: true } }, 1]);
    const maybe = world({ answer: { refused: "Google didn't finish the picture.", billed: "maybe" } });
    expect((await tool(maybe.api, { temp }).make({ prompt: "x" }))._meta).toEqual({ "moss/spend": { provider: "google", model: "lite", usd: 0.03 } });
  }));

  test("the pictures given are the ones handed into its own temporary folder", () => inTemp(async (temp) => {
    await writeFile(join(temp, "1.jpg"), new Uint8Array([9]));
    const w = world();
    await tool(w.api, { temp }).make({ prompt: "bluer", images: [join(temp, "1.jpg")] });
    expect((drawn(w)[0] as { images: { format: string }[] }).images.map((i) => i.format)).toEqual(["jpeg"]);
    const other = world();
    const r = await tool(other.api, { temp }).make({ prompt: "bluer", images: [fileURLToPath(import.meta.url)] });
    expect([text(r), drawn(other).length]).toEqual(["A picture you named couldn't be given to the image model.", 0]);
  }));

  test("the server lists the one tool with its marks, answers the quote it doesn't list, and tells the spend for its call", () => inTemp(async (temp) => {
    const out: Record<string, unknown>[] = [];
    const w = world();
    const transport = { start: async () => {}, close: async () => {}, send: async (m: Record<string, unknown>) => void out.push(m) } as Parameters<typeof serve>[0];
    await serve(transport, tool(w.api, { temp }));
    const ask = async (id: number, method: string, params: Record<string, unknown>) => {
      transport.onmessage!({ jsonrpc: "2.0", id, method, params });
      for (let i = 0; i < 500 && !out.some((m) => m.id === id); i++) await Bun.sleep(2);
      return out.find((m) => m.id === id)!.result as Record<string, unknown>;
    };
    const listed = (await ask(1, "tools/list", {})).tools as { name: string; _meta: unknown }[];
    expect(listed.map((t) => [t.name, t._meta])).toEqual([["GenerateImage", { "moss/cardLine": QUOTE_TOOL, "moss/inputFiles": ["images", "mask"] }]]);
    expect(((await ask(2, "tools/call", { name: QUOTE_TOOL, arguments: { prompt: "x" } })).content as { text: string }[])[0]!.text).toContain("Lite from Google");
    await ask(3, "tools/call", { name: "GenerateImage", arguments: { prompt: "x" } });
    expect(out.filter((m) => m.method === "notifications/moss/spend").map((m) => m.params)).toEqual([{ requestId: 3, provider: "google", model: "lite", usd: 0.03 }]);
  }));

  test("the manifest names the tool and the point this code reads", () => {
    expect(Object.keys(manifest.contributes.mcpServers.pictures.tools)).toEqual(["GenerateImage"]);
    expect(Object.keys(manifest.host.declares)).toEqual(["moss.image.providers"]);
    expect(manifest.settings.model.choices).toBe("modelChoices");
    expect(INPUT_SCHEMA.required).toEqual(["prompt"]);
  });
});
