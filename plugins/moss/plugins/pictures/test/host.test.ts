// moss/pictures' host half over a stand-in for the plugin API: which model draws, what is told of its cost and when, and which files it reads.
import { describe, expect, test } from "bun:test";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { INPUT_SCHEMA, PICTURE_MAX_BYTES, modelChoices, QUOTE_TOOL, readDrawn, start, serve, tool, writeIn, type Model, type PicturesApi } from "../host/index";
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
    expect([text(none), none.isError, none._meta]).toEqual(["No image model is ready. OpenAI isn't ready: add your key in Settings first. Google isn't ready: add your key in Settings first.", true, { "moss/spend": { none: true } }]);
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
    expect(q._meta).toEqual({ "moss/fixed": { model: "moss/model-google#google#google/lite", count: 2 }, "moss/sendsTo": "Google", "moss/price": { usd: 0.06 } });
    w.settings.model = "moss/model-google#google#google/big";
    await t.make({ prompt: "x", count: 4 }, { fixed: q._meta!["moss/fixed"] });
    expect(drawn(w)).toEqual([{ prompt: "x", count: 2, model: "google/lite" }]);
  }));

  describe("a model whose price hangs on size and quality", () => {
    // A stand-in for the catalogue: a price at three sizes and two of its qualities, and none for a size or a quality that isn't named.
    const SIZES = ["1024x1024", "1536x1024", "1024x1536"], EACH: Record<string, number> = { low: 0.02, high: 0.05 };
    const row = model("openai/priced", "Priced", { usdPerMillion: 30, sizes: SIZES, qualities: ["low", "high", "max"] });
    const priced = (more: Partial<Model> = {}) => {
      const w = world(), call = w.api.points.call;
      const one = { ...row, ...more };
      w.api.points.call = (async (p: string, e: { entryId: string }, handler: string, args: Record<string, unknown>) => {
        if (e.entryId !== "openai" || (handler !== "models" && handler !== "quote")) return call(p, e as never, handler, args);
        if (handler === "models") return [one];
        if (args.aspectRatio !== undefined && !one.aspectRatios?.length) return { refused: "Priced takes no aspect ratio." };
        const count = (args.count as number | undefined) ?? 1, each = SIZES.includes(String(args.size)) ? EACH[String(args.quality)] : undefined;
        return { model: one.id, title: one.title, count, ...(args.size === undefined ? {} : { size: args.size }), ...(each === undefined ? { words: "billed by tokens" } : { usd: each * count, words: `about $${each * count}` }) };
      }) as PicturesApi["points"]["call"];
      return w;
    };
    const quoted = async (args: Record<string, unknown>, more?: Partial<Model>, shown?: unknown) => { const q = await tool(priced(more).api).quote({ prompt: "x", model: "priced", ...args }, { shown }); return [text(q).split(" · ").slice(2).join(" · "), q._meta!["moss/price"]]; };

    test("a call that names neither gets a size by its shape and high quality, and its card a price", async () => {
      expect(await quoted({})).toEqual(["1024x1024 · about $0.05", { usd: 0.05 }]);
      expect([(await quoted({ aspectRatio: "3:2" }))[0], (await quoted({ aspectRatio: "9:16" }))[0], (await quoted({ aspectRatio: "1:1" }))[0]]).toEqual(["1536x1024 · about $0.05", "1024x1536 · about $0.05", "1024x1024 · about $0.05"]);
      // What the call names stays; "auto" names nothing.
      expect([(await quoted({ quality: "low" }))[0], (await quoted({ size: "1536x1024" }))[0], (await quoted({ size: "auto", quality: "auto" }))[0]]).toEqual(["1024x1024 · about $0.02", "1536x1024 · about $0.05", "1024x1024 · about $0.05"]);
      expect(await quoted({ size: "2048x1152" })).toEqual(["2048x1152 · billed by tokens", undefined]);
      expect(await quoted({ quality: "max" })).toEqual(["1024x1024 · billed by tokens", undefined]);
    });

    test("the picture is made with exactly what the card said, and with the same where no card came", () => inTemp(async (temp) => {
      for (const carded of [true, false]) {
        const w = priced(), t = tool(w.api, { temp }), args = { prompt: "x", model: "priced", aspectRatio: "16:9" };
        const q = carded ? await t.quote(args) : undefined;
        if (q !== undefined) expect(q._meta!["moss/fixed"]).toEqual({ model: "moss/model-openai#openai#openai/priced", count: 1, size: "1536x1024", quality: "high", aspectRatio: null });
        const r = await t.make(args, { ...(q === undefined ? {} : { fixed: q._meta!["moss/fixed"] }), notice: w.notice });
        expect(drawn(w).map(({ count: _c, ...a }) => a)).toEqual([{ prompt: "x", size: "1536x1024", quality: "high", model: "openai/priced" }]);
        expect([text(r), w.said[0]]).toEqual(["Drawn with Priced (OpenAI), about $0.05.", "spend openai/priced 0.05"]);
      }
    }));

    test("a model with one price, or with none at all, is asked for what the call names and no more", () => inTemp(async (temp) => {
      const w = world({ setting: "" }), t = tool(w.api, { temp });
      await t.make({ prompt: "x" });
      await t.make({ prompt: "x", model: "flare" });
      expect(drawn(w)).toEqual([{ prompt: "x", model: "google/lite" }, { prompt: "x", model: "openai/flare" }]);
      expect((await quoted({}, { sizes: ["1k"] }))[0]).toBe("billed by tokens");
    }));

    test("a change to a picture costs from what the estimate says, on the card and in the answer", () => inTemp(async (temp) => {
      await writeFile(join(temp, "1.png"), new Uint8Array([9]));
      const w = priced(), t = tool(w.api, { temp }), args = { prompt: "bluer", model: "priced", images: [join(temp, "1.png")] };
      const shown = [{ width: 800, height: 800 }], q = await t.quote(args, { shown });
      expect([text(q), q._meta!["moss/price"]]).toEqual(["Priced from OpenAI · 1 picture · 1024x1024 · from about $0.05", { usd: 0.05, from: true }]);
      expect(text(await t.make(args, { shown }))).toBe("Drawn with Priced (OpenAI), from about $0.05.");
      // One with no price has none to begin from.
      expect(await quoted({ images: ["file_a"], quality: "max" }, {}, shown)).toEqual(["1024x1024 · billed by tokens", undefined]);
    }));

    test("a changed picture keeps its own shape: a tall, a wide and a square one, made as the card said and with no card too", () => inTemp(async (temp) => {
      await writeFile(join(temp, "1.png"), new Uint8Array([9]));
      const args = { prompt: "bluer", model: "priced", images: [join(temp, "1.png"), join(temp, "1.png")] };
      for (const [width, height, size] of [[3024, 4032, "1024x1536"], [1920, 1080, "1536x1024"], [1000, 1000, "1024x1024"], [1100, 1000, "1024x1024"]] as const) {
        // The first picture's shape counts, whatever the second's.
        const shown = [{ width, height }, { width: height, height: width }];
        for (const carded of [true, false]) {
          const w = priced(), t = tool(w.api, { temp }), q = carded ? await t.quote(args, { shown }) : undefined;
          if (q !== undefined) expect(text(q)).toBe(`Priced from OpenAI · 1 picture · ${size} · from about $0.05`);
          // What the card said holds, also were the picture another by now.
          await t.make(args, q === undefined ? { shown } : { fixed: q._meta!["moss/fixed"], shown: [{ width: height, height: width }] });
          expect([carded, drawn(w)[0]!.size, drawn(w)[0]!.quality]).toEqual([carded, size, "high"]);
        }
      }
      // A shape the call names is over the picture's own.
      expect((await quoted({ images: ["file_a"], aspectRatio: "3:2" }, {}, [{ width: 3, height: 4 }]))[0]).toBe("1536x1024 · from about $0.05");
    }));

    test("a picture whose shape nobody could tell has no size and no price on its card, and is never made square", () => inTemp(async (temp) => {
      await writeFile(join(temp, "1.png"), new Uint8Array([9]));
      for (const shown of [undefined, [null], [{ width: 0, height: 3 }]]) {
        const w = priced(), t = tool(w.api, { temp }), args = { prompt: "bluer", model: "priced", images: [join(temp, "1.png")] };
        const q = await t.quote(args, { shown });
        expect([text(q), q._meta!["moss/price"]]).toEqual(["Priced from OpenAI · 1 picture · billed by tokens", undefined]);
        // It could be told by the time it is made: the card's word holds.
        await t.make(args, { fixed: q._meta!["moss/fixed"], shown: [{ width: 3, height: 4 }] });
        expect(drawn(w)[0]).not.toHaveProperty("size");
      }
    }));

    test("the fields say what comes when they are left out", () => {
      const { size, aspectRatio, quality } = INPUT_SCHEMA.properties;
      expect([size.description, aspectRatio.description, quality.description].map((d) => d.includes("Left out"))).toEqual([true, true, true]);
      expect(quality.description).toContain('"low" for drafts, "max" only when the person asks');
    });
  });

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
    let refuses = false;
    const w = world();
    const transport = { start: async () => {}, close: async () => {}, send: async (m: Record<string, unknown>) => {
      out.push(m);
      // The engine, which writes the cost down and says so.
      if (m.method === "moss/spend") { w.said.push("written down"); queueMicrotask(() => transport.onmessage!({ jsonrpc: "2.0", id: m.id, ...(refuses ? { error: { code: -32000, message: "no" } } : { result: {} }) } as never)); }
    } } as Parameters<typeof serve>[0];
    await serve(transport, tool(w.api, { temp }));
    const ask = async (id: number, method: string, params: Record<string, unknown>) => {
      transport.onmessage!({ jsonrpc: "2.0", id, method, params });
      for (let i = 0; i < 500 && !out.some((m) => m.id === id); i++) await Bun.sleep(2);
      return out.find((m) => m.id === id)!.result as Record<string, unknown>;
    };
    const listed = (await ask(1, "tools/list", {})).tools as { name: string; _meta: unknown }[];
    expect(listed.map((t) => [t.name, t._meta])).toEqual([["GenerateImage", { "moss/costs": true, "moss/cardLine": QUOTE_TOOL, "moss/inputFiles": ["images", "mask"] }]]);
    expect(((await ask(2, "tools/call", { name: QUOTE_TOOL, arguments: { prompt: "x" } })).content as { text: string }[])[0]!.text).toContain("Lite from Google");
    await ask(3, "tools/call", { name: "GenerateImage", arguments: { prompt: "x" } });
    expect(out.filter((m) => m.method === "moss/spend").map((m) => m.params)).toEqual([{ requestId: 3, provider: "google", model: "lite", usd: 0.03 }]);
    expect(w.said).toEqual(["written down", "asked the maker"]);
    // Where it can't be written down, no picture is asked for.
    refuses = true;
    const none = await ask(4, "tools/call", { name: "GenerateImage", arguments: { prompt: "x" } });
    expect([text(none as never), none._meta, drawn(w).length]).toEqual(["What the picture would cost couldn't be written down, so none was asked for.", { "moss/spend": { none: true } }, 1]);
  }));

  test("with no model ready the card's question answers why at once, and a price that can't be learnt is no such answer", () => inTemp(async (temp) => {
    const none = await tool(world({ notReady: ["google", "openai"] }).api, { temp }).quote({ prompt: "x" });
    expect([text(none), none.isError, none._meta]).toEqual(["No image model is ready. OpenAI isn't ready: add your key in Settings first. Google isn't ready: add your key in Settings first.", true, { "moss/refused": true }]);
    expect(text(await tool(world({ notReady: ["google", "openai"] }).api, { temp }).quote({ prompt: " " }))).toBe("Say what the picture should show.");
    const w = world(), call = w.api.points.call;
    let silent = ["google"];
    const api = { ...w.api, points: { ...w.api.points, call: (async (...a: Parameters<typeof call>) => { if (a[2] === "quote" && silent.includes(a[1].entryId)) throw new Error("no answer"); return call(...a); }) as typeof call } };
    // One that doesn't answer is passed over for the next.
    const other = await tool(api, { temp }).quote({ prompt: "x" });
    expect([text(other), other._meta!["moss/price"]]).toEqual(["Flare from OpenAI · 1 picture · billed by tokens", undefined]);
    silent = ["google", "openai"];
    await expect(tool(api, { temp }).quote({ prompt: "x" })).rejects.toThrow("no answer");
    expect(text(await tool(api, { temp }).make({ prompt: "x" }))).toBe("The image model didn't answer, so no picture was asked for.");
  }));

  test("a stop before the maker's answer ends the request; one after its first word leaves the picture whole", () => inTemp(async (temp) => {
    const run = async (when: "before" | "after") => {
      const stop = new AbortController(), w = world();
      const enc = new TextEncoder();
      const api = { ...w.api, points: { ...w.api.points, stream: (async (_p: string, _e: unknown, _h: string, _a: unknown, o: { signal: AbortSignal }) => new ReadableStream<Uint8Array>({
        async start(c) {
          o.signal.addEventListener("abort", () => { try { c.error(new Error("stopped")); } catch { /* over */ } });
          if (when === "before") return void setTimeout(() => stop.abort(), 5);
          c.enqueue(enc.encode(`${JSON.stringify({ model: "google/lite", images: [{ format: "png", bytes: 3 }] })}\n`));
          setTimeout(() => { stop.abort(); try { c.enqueue(new Uint8Array([1, 2, 3])); c.close(); } catch { /* ended */ } }, 10);
        },
      })) as unknown as PicturesApi["points"]["stream"] } };
      return tool(api, { temp }).make({ prompt: "x" }, { signal: stop.signal });
    };
    const kept = await run("after");
    expect([...await readFile(fileURLToPath(String(kept.content[1]!.uri)))]).toEqual([1, 2, 3]);
    const ended = await run("before");
    expect([text(ended), ended._meta]).toEqual(["Lite didn't finish. It may still be billed, so it wasn't asked for again.", { "moss/spend": { provider: "google", model: "lite", usd: 0.03 } }]);
  }));

  test("a picture over the size that is kept is passed over and said, and the others are handed over", () => inTemp(async (temp) => {
    const one = world({ answer: { model: "google/lite", images: [{ format: "png", bytes: 11 }] }, bytes: new Array<number>(11).fill(7) });
    const r = await tool(one.api, { temp, max: 10 }).make({ prompt: "x" });
    expect([text(r), r.isError, r._meta]).toEqual(["Lite sent a picture larger than 64 MB, which is more than MOSS keeps. It is billed all the same, so it wasn't asked for again.", true, { "moss/spend": { provider: "google", model: "lite", usd: 0.03 } }]);
    const some = world({ answer: { model: "google/lite", images: [{ format: "png", bytes: 11 }, { format: "png", bytes: 2 }] }, bytes: [...new Array<number>(11).fill(7), 8, 9] });
    const half = await tool(some.api, { temp, max: 10 }).make({ prompt: "x", count: 2 });
    expect([half.content.length, half.isError, [...await readFile(fileURLToPath(String(half.content[1]!.uri)))]]).toEqual([2, undefined, [8, 9]]);
    expect(text(half)).toContain("1 of 2 were larger than 64 MB, which is more than MOSS keeps, though drawn and billed.");
    expect(PICTURE_MAX_BYTES).toBe(64 * 1024 * 1024);
    await expect(readDrawn(new Blob(["no line"]).stream())).rejects.toThrow("no first line");
    expect((await readdir(temp)).filter((f) => f.endsWith(".room"))).toEqual([]);
  }));

  test("the setting's choices: the cheapest, then the models by family, newest first, each with its maker's name; what draws unpicked is still the cheapest", async () => {
    const w = world({ notReady: ["openai"] });
    const call = w.api.points.call.bind(w.api.points);
    const listed: Record<string, Model[]> = { openai: [model("openai/gpt-image-2", "GPT Image 2"), model("openai/gpt-image-2.6-flare", "GPT Image 2.6 Flare")], google: [model("google/new-one", "New", { usd: 0.01 }), model("google/gemini-nano-banana-3", "Nano Banana 3", { usd: 0.1 })] };
    start({ ...w.api, points: { ...w.api.points, call: (async (p: string, e: { entryId: string }, handler: string, args: Record<string, unknown>) => (handler === "models" ? listed[e.entryId] : call(p, e as never, handler, args))) as never } } as never);
    const said = await modelChoices();
    expect(said.map((c) => c.title)).toEqual(["Cheapest ready", "OpenAI GPT Image 2.6 Flare", "OpenAI GPT Image 2", "Google Nano Banana 3", "Google New"]);
    expect(said[1]).toEqual({ value: "moss/model-openai#openai#openai/gpt-image-2.6-flare", title: "OpenAI GPT Image 2.6 Flare", detail: "billed by tokens", off: "add your key in Settings first", family: { id: "gpt-image", name: "GPT Image" }, maker: "OpenAI", model: "gpt-image-2.6-flare", providerName: "OpenAI" });
    expect(said[4]!.family).toBeUndefined();
  });

  test("the manifest names the tool and the point this code reads", () => {
    expect(Object.keys(manifest.contributes.mcpServers.pictures.tools)).toEqual(["GenerateImage"]);
    expect(Object.keys(manifest.host.declares)).toEqual(["moss.image.providers"]);
    expect(manifest.settings.model.choices).toBe("modelChoices");
    expect(INPUT_SCHEMA.required).toEqual(["prompt"]);
  });
});
