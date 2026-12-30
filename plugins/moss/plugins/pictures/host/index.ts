// moss/pictures' host half: `GenerateImage`, and the point the image models fill (`moss.image.providers`). Who draws is the entry's: the plugin that owns the
// key makes the request, and this one never sees it.
//
// * Nothing named: the person's choice in Settings, else the cheapest model that is ready. A picture priced by the maker comes before one billed by tokens.
// * What a picture costs is told to the engine BEFORE the maker is asked (`notifications/moss/spend`), so a call that is stopped still writes it, and again in the
//   result (`moss/spend`), where `{ none: true }` says nothing was billed. A picture is never asked for twice.
// * The pictures go back as files the engine puts in the session's outputs folder (`moss/output`); the pictures a call names are the copies the engine made in this
//   process's temporary folder (`moss/inputFiles`), and no other path is read.
import { randomUUID } from "node:crypto";
import { open, readFile, realpath, rename, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { pathToFileURL } from "node:url";
import type { HostPluginApi, McpServerTransport, PointEntry, SettingsApi } from "@waifucave/moss-plugin-sdk";

export const PROVIDERS = "moss.image.providers";
export const TOOL = "GenerateImage";
/** The tool the engine asks for a card's sentence: never listed, so no model is offered it. */
export const QUOTE_TOOL = "quote_image";
/** Under the ten minutes the engine gives a call, so this one always answers with what it cost. */
const DRAW_MS = 585_000;
const READY_TTL_MS = 60_000;

export type PicturesApi = { readonly points: Pick<HostPluginApi["points"], "entries" | "call" | "stream">; readonly settings: Pick<SettingsApi, "get"> };

interface Provider { name?: string }
export interface Model {
  id: string; title: string; words: string; usd?: number; usdPerMillion?: number;
  sizes: readonly string[]; maxCount: number; takesImages: number; mask: boolean; transparent: boolean;
}
export interface Quote { model: string; title: string; count: number; size?: string; usd?: number; words: string }
interface Picked { value: string; entry: PointEntry<Provider>; model: Model; by: "named" | "chosen" | "cheapest" }
type Args = Record<string, unknown>;

const obj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const nameOf = (e: PointEntry<Provider>): string => e.value.name ?? e.entryId;
const valueOf = (e: PointEntry<Provider>, m: Model): string => `${e.pluginId}#${e.entryId}#${m.id}`;
/** Cheapest first: a price for a picture before a price for tokens. */
const byPrice = (a: Model, b: Model): number => (a.usd ?? Infinity) - (b.usd ?? Infinity) || (a.usdPerMillion ?? Infinity) - (b.usdPerMillion ?? Infinity);

export function pictures(api: PicturesApi, now: () => number = Date.now) {
  const readiness = new Map<string, { at: number; ready: boolean; why?: string }>();

  const ready = async (e: PointEntry<Provider>): Promise<{ ready: boolean; why?: string }> => {
    const key = `${e.pluginId}#${e.entryId}`;
    const known = readiness.get(key);
    if (known !== undefined && known.ready && now() - known.at < READY_TTL_MS) return known;
    let said: { ready: boolean; why?: string };
    try {
      const r = await api.points.call<{ ready?: unknown; why?: unknown }>(PROVIDERS, e, "ready", {}, { timeoutMs: 8_000 });
      said = { ready: r?.ready === true, ...(typeof r?.why === "string" ? { why: r.why } : {}) };
    } catch {
      said = { ready: false, why: "it didn't answer" };
    }
    readiness.set(key, { at: now(), ...said });
    return said;
  };

  const offered = async (): Promise<{ entry: PointEntry<Provider>; model: Model }[]> => {
    const entries = await api.points.entries<Provider>(PROVIDERS);
    const each = await Promise.all(entries.map(async (entry) => {
      try {
        const models = await api.points.call<Model[]>(PROVIDERS, entry, "models", {}, { timeoutMs: 8_000 });
        return (Array.isArray(models) ? models : []).map((model) => ({ entry, model }));
      } catch {
        return [];
      }
    }));
    return each.flat();
  };

  /** Whether the model takes what was asked: the maker's own row is what says so. */
  const quote = async (p: { entry: PointEntry<Provider>; model: Model }, args: Args): Promise<Quote | { refused: string }> => {
    const images = Array.isArray(args.images) ? args.images.length : 0;
    if (images > p.model.takesImages) return { refused: p.model.takesImages === 0 ? `${p.model.title} makes pictures from words only.` : `${p.model.title} takes at most ${p.model.takesImages} pictures.` };
    if (args.mask !== undefined && !p.model.mask) return { refused: `${p.model.title} takes no mask.` };
    const { images: _images, mask: _mask, model: _model, ...asked } = args;
    return api.points.call<Quote | { refused: string }>(PROVIDERS, p.entry, "quote", { ...asked, model: p.model.id }, { timeoutMs: 8_000 });
  };

  /** The model a call uses, and what it would cost, or why there is none. */
  const pick = async (args: Args): Promise<(Picked & { quote: Quote }) | { refused: string }> => {
    const all = await offered();
    if (all.length === 0) return { refused: "No image model is installed." };
    const named = typeof args.model === "string" ? args.model.trim() : "";
    const chosen = named === "" ? String((await api.settings.get("model")) ?? "") : "";
    const wanted = named || chosen;
    if (wanted !== "") {
      const p = all.find((x) => valueOf(x.entry, x.model) === wanted || x.model.id === wanted || x.model.id.split("/")[1] === wanted || x.model.title === wanted);
      if (p === undefined) return { refused: `There is no image model "${wanted}". Those here: ${all.map((x) => x.model.id).join(", ")}.` };
      const can = await ready(p.entry);
      if (!can.ready) return { refused: `${p.model.title} isn't ready: ${can.why ?? "set it up in Settings"}.` };
      const q = await quote(p, args);
      return "refused" in q ? q : { ...p, value: valueOf(p.entry, p.model), by: named ? "named" : "chosen", quote: q };
    }
    const states = new Map<PointEntry<Provider>, { ready: boolean; why?: string }>();
    for (const e of new Set(all.map((x) => x.entry))) states.set(e, { ready: false });
    await Promise.all([...states.keys()].map(async (e) => states.set(e, await ready(e))));
    let refused: string | undefined;
    for (const p of all.filter((x) => states.get(x.entry)!.ready).sort((a, b) => byPrice(a.model, b.model))) {
      const q = await quote(p, args);
      if (!("refused" in q)) return { ...p, value: valueOf(p.entry, p.model), by: "cheapest", quote: q };
      refused ??= q.refused;
    }
    const why = [...states].filter(([, s]) => !s.ready).map(([e, s]) => `${nameOf(e)}: ${s.why ?? "not set up"}`);
    return { refused: refused ?? `No image model is ready. ${why.join("; ")}.` };
  };

  return { offered, ready, pick };
}

interface Choice { value: string; title: string; detail?: string; off?: string; now?: true }

let given: PicturesApi | undefined;
export function start(api: HostPluginApi): void {
  given = api;
}

/** The `model` setting's choices. */
export async function modelChoices(): Promise<Choice[]> {
  if (given === undefined) return [];
  const p = pictures(given);
  const all = await p.offered();
  const out: Choice[] = [{ value: "", title: "Cheapest ready" }];
  for (const { entry, model } of all) {
    const can = await p.ready(entry);
    out.push({ value: valueOf(entry, model), title: `${nameOf(entry)} ${model.title}`, detail: model.words, ...(can.ready ? {} : { off: can.why ?? "not set up" }) });
  }
  return out;
}

export const INPUT_SCHEMA = {
  type: "object",
  properties: {
    prompt: { type: "string", description: "What the picture should show." },
    images: { type: "array", items: { type: "string" }, description: "Pictures to change or to go by: file_… ids (a coding session may give full paths)." },
    mask: { type: "string", description: "A picture whose clear parts are the ones to change." },
    size: { type: "string" },
    aspectRatio: { type: "string" },
    quality: { type: "string" },
    count: { type: "integer", minimum: 1, maximum: 10 },
    transparent: { type: "boolean" },
    model: { type: "string", description: "Only when the person named one." },
  },
  required: ["prompt"],
  additionalProperties: false,
} as const;

export const TOOLS = [{
  name: TOOL,
  title: "Make a picture",
  description: "Makes a picture from words, or changes pictures, with an image model on the person's own account. Every call costs money. Answers the saved files: a bot sends one with SendMessage by its file_… id, a session with send_file.",
  inputSchema: INPUT_SCHEMA,
  _meta: { "moss/cardLine": QUOTE_TOOL, "moss/inputFiles": ["images", "mask"] },
}];

const slug = (prompt: string): string => prompt.normalize("NFC").replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim().split(" ").slice(0, 6).join("-").slice(0, 60) || "picture";
const MIME: Readonly<Record<string, string>> = { png: "image/png", jpeg: "image/jpeg", webp: "image/webp" };
const FORMAT: Readonly<Record<string, string>> = { png: "png", jpg: "jpeg", jpeg: "jpeg", webp: "webp", gif: "gif" };

/** Room taken for each picture before the maker is asked: a file of zeros the picture is then written over, so what is paid for can be kept. */
const ROOM_BYTES = 8 * 1024 * 1024;
export async function takeRoom(temp: string, count: number): Promise<string[] | undefined> {
  const taken: string[] = [];
  try {
    const zeros = new Uint8Array(ROOM_BYTES);
    for (let i = 0; i < count; i++) {
      const path = join(temp, `${randomUUID()}.room`);
      taken.push(path);
      await writeFile(path, zeros, { mode: 0o600, flag: "wx" });
    }
    return taken;
  } catch {
    await giveBack(taken);
    return undefined;
  }
}
const giveBack = (paths: readonly string[]): Promise<unknown> => Promise.all(paths.map((p) => unlink(p).catch(() => {})));

/** A picture written into its room, under its own name; where the room can't take it (or is gone), written as any file is, with all the room given back first. */
export async function writeIn(room: string | undefined, others: readonly string[], to: string, bytes: Uint8Array): Promise<void> {
  if (room !== undefined) {
    try {
      const h = await open(room, "r+");
      try {
        for (let at = 0; at < bytes.length; ) at += (await h.write(bytes, at, bytes.length - at, at)).bytesWritten;
        await h.truncate(bytes.length);
      } finally {
        await h.close();
      }
      await rename(room, to);
      return;
    } catch {
      // Written below.
    }
  }
  await giveBack(room === undefined ? others : [room, ...others]);
  try {
    await writeFile(to, bytes, { mode: 0o600, flag: "wx" });
  } catch (err) {
    await unlink(to).catch(() => {});
    throw err;
  }
}

/** A picture the engine handed over: a file of this process's temporary folder, and no other. */
async function handed(path: unknown, temp: string): Promise<{ bytes: Uint8Array; format: string } | undefined> {
  if (typeof path !== "string") return undefined;
  const [real, root] = await Promise.all([realpath(path).catch(() => undefined), realpath(temp)]);
  const format = FORMAT[path.slice(path.lastIndexOf(".") + 1).toLowerCase()];
  return real === undefined || format === undefined || !real.startsWith(root + sep) ? undefined : { bytes: new Uint8Array(await readFile(real)), format };
}

/** The line a draw begins with, and each picture's bytes after it. */
export async function readDrawn(stream: ReadableStream<Uint8Array>): Promise<{ head: Record<string, unknown>; pictures: { format: string; bytes: Uint8Array }[] }> {
  const all = new Uint8Array(await new Response(stream).arrayBuffer());
  const end = all.indexOf(10);
  if (end < 0) throw new Error("the answer had no first line");
  const head = JSON.parse(new TextDecoder().decode(all.subarray(0, end))) as unknown;
  if (!obj(head)) throw new Error("the answer's first line isn't an object");
  const out: { format: string; bytes: Uint8Array }[] = [];
  let at = end + 1;
  for (const i of Array.isArray(head.images) ? head.images : []) {
    const n = obj(i) && typeof i.bytes === "number" ? i.bytes : -1;
    if (!obj(i) || typeof i.format !== "string" || MIME[i.format] === undefined || n < 1 || at + n > all.length) throw new Error("the answer's pictures don't match its first line");
    out.push({ format: i.format, bytes: all.subarray(at, at + n) });
    at += n;
  }
  return { head, pictures: out };
}

export interface ToolResult { content: Record<string, unknown>[]; isError?: boolean; structuredContent?: unknown; _meta?: Record<string, unknown> }
const refusal = (text: string, billed?: Record<string, unknown>): ToolResult => ({ content: [{ type: "text", text }], isError: true, _meta: { "moss/spend": billed ?? { none: true } } });
const spendOf = (model: string, usd: number | undefined): Record<string, unknown> => {
  const slash = model.indexOf("/");
  return { provider: model.slice(0, slash), model: model.slice(slash + 1), ...(usd === undefined ? {} : { usd }) };
};
const money = (usd: number): string => `$${usd < 0.01 ? usd.toFixed(4) : Number(usd.toFixed(3)).toString()}`;

/** What a card said a call would do, kept to it: the model, the size and no more pictures than that. */
function held(args: Args, fixed: unknown): Args {
  if (!obj(fixed) || typeof fixed.model !== "string") return args;
  const count = typeof fixed.count === "number" ? Math.min(typeof args.count === "number" ? args.count : 1, fixed.count) : args.count;
  return { ...args, model: fixed.model, ...(count === undefined ? {} : { count }), ...(typeof fixed.size === "string" ? { size: fixed.size } : {}) };
}

export function tool(api: PicturesApi, o: { temp?: string; write?: typeof writeIn } = {}) {
  const p = pictures(api);
  const temp = o.temp ?? tmpdir();
  return {
    async quote(args: Args): Promise<ToolResult> {
      const picked = await p.pick(args);
      if ("refused" in picked) return { content: [{ type: "text", text: picked.refused }], isError: true };
      const q = picked.quote;
      const line = `${q.title} from ${nameOf(picked.entry)} · ${q.count} ${q.count === 1 ? "picture" : "pictures"}${q.size === undefined ? "" : ` · ${q.size}`} · ${q.words}`;
      return { content: [{ type: "text", text: line }], _meta: { "moss/fixed": { model: picked.value, count: q.count, ...(q.size === undefined ? {} : { size: q.size }) }, "moss/sendsTo": nameOf(picked.entry) } };
    },

    async make(args: Args, more: { fixed?: unknown; signal?: AbortSignal; notice?(spend: Record<string, unknown>): Promise<void> } = {}): Promise<ToolResult> {
      const asked = held(args, more.fixed);
      if (typeof asked.prompt !== "string" || asked.prompt.trim() === "") return refusal("Say what the picture should show.");
      const picked = await p.pick(asked);
      if ("refused" in picked) return refusal(picked.refused);
      const images: { bytes: Uint8Array; format: string }[] = [];
      for (const path of Array.isArray(asked.images) ? asked.images : []) {
        const read = await handed(path, temp);
        if (read === undefined) return refusal("A picture you named couldn't be given to the image model.");
        images.push(read);
      }
      const mask = asked.mask === undefined ? undefined : await handed(asked.mask, temp);
      if (asked.mask !== undefined && mask === undefined) return refusal("The mask couldn't be given to the image model.");
      const q = picked.quote;
      const estimate = spendOf(picked.model.id, q.usd);
      const may = `${q.title} didn't finish. It may still be billed, so it wasn't asked for again.`;
      const { images: _i, mask: _m, model: _model, ...rest } = asked;
      const room = await takeRoom(temp, q.count);
      if (room === undefined) return refusal("There isn't room on this environment's disk to keep a picture, so none was asked for. Free some space first.");
      try {
        await more.notice?.(estimate);
        let drawn: Awaited<ReturnType<typeof readDrawn>>;
        try {
          drawn = await readDrawn(await api.points.stream(PROVIDERS, picked.entry, "draw",
            { ...rest, model: picked.model.id, ...(images.length === 0 ? {} : { images }), ...(mask === undefined ? {} : { mask: mask.bytes }) },
            { timeoutMs: DRAW_MS, ...(more.signal === undefined ? {} : { signal: more.signal }) }));
        } catch {
          return refusal(may, estimate);
        }
        const { head, pictures: made } = drawn;
        if (typeof head.refused === "string") return refusal(head.refused, head.billed === "maybe" ? estimate : undefined);
        if (made.length === 0) return refusal(may, estimate);
        const usd = typeof head.costUsd === "number" && head.costUsd > 0 ? head.costUsd : q.usd;
        const links: Record<string, unknown>[] = [];
        let lost = 0;
        for (const [i, m] of made.entries()) {
          const path = join(temp, `${randomUUID()}.${m.format === "jpeg" ? "jpg" : m.format}`);
          // The maker has answered and is paid: what can be kept is handed over, whatever one of them does.
          try {
            await (o.write ?? writeIn)(room[i], room.slice(i + 1), path, m.bytes);
          } catch {
            lost++;
            continue;
          }
          const name = `${slug(asked.prompt)}${made.length === 1 ? "" : `-${i + 1}`}`;
          links.push({ type: "resource_link", uri: pathToFileURL(path).href, name, mimeType: MIME[m.format], _meta: { "moss/output": true } });
        }
        const cost = usd === undefined ? "billed by tokens" : `about ${money(usd)}`;
        const why = picked.by === "cheapest" ? " No image model is chosen, so the cheapest ready one was used; another can be chosen in Settings." : "";
        return {
          content: [{ type: "text", text: `Drawn with ${q.title} (${nameOf(picked.entry)}), ${cost}.${why}${lost === 0 ? "" : ` ${lost} of ${made.length} couldn't be written to this environment's disk, though drawn and billed. Free some space before asking again.`}` }, ...links],
          ...(links.length === 0 ? { isError: true } : {}),
          structuredContent: { kind: "cost", label: q.title, value: cost },
          _meta: { "moss/spend": spendOf(picked.model.id, usd) },
        };
      } finally {
        await giveBack(room);
      }
    },
  };
}

const VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];

/** A small MCP server: the one tool, and the quote the engine asks for by name. */
export async function serve(transport: McpServerTransport, t: ReturnType<typeof tool>): Promise<void> {
  const running = new Map<string | number, AbortController>();
  const send = (m: Record<string, unknown>) => transport.send({ jsonrpc: "2.0", ...m }).catch(() => {});
  transport.onmessage = (m) => {
    const method = typeof m.method === "string" ? m.method : undefined;
    const params = obj(m.params) ? m.params : {};
    if (method === "notifications/cancelled") {
      running.get(params.requestId as string | number)?.abort();
      return;
    }
    const id = m.id;
    if (typeof id !== "string" && typeof id !== "number") return;
    if (method === "initialize") {
      const version = VERSIONS.includes(String(params.protocolVersion)) ? String(params.protocolVersion) : VERSIONS[0]!;
      void send({ id, result: { protocolVersion: version, capabilities: { tools: {} }, serverInfo: { name: "moss-pictures", version: "1" } } });
    } else if (method === "ping") void send({ id, result: {} });
    else if (method === "tools/list") void send({ id, result: { tools: TOOLS } });
    else if (method === "tools/call" && (params.name === TOOL || params.name === QUOTE_TOOL)) {
      const args = obj(params.arguments) ? params.arguments : {};
      const stop = new AbortController();
      running.set(id, stop);
      const answer = params.name === QUOTE_TOOL ? t.quote(args) : t.make(args, {
        signal: stop.signal,
        ...(obj(params._meta) ? { fixed: params._meta["moss/fixed"] } : {}),
        notice: (spend) => send({ method: "notifications/moss/spend", params: { requestId: id, ...spend } }),
      });
      void answer
        .then((result) => send({ id, result }), (err: unknown) => send({ id, result: { content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }], isError: true } }))
        .finally(() => running.delete(id));
    } else void send({ id, error: { code: -32601, message: "unknown method or tool" } });
  };
  await transport.start();
}

export const mcp = {
  pictures: (transport: McpServerTransport, api: PicturesApi): Promise<void> => serve(transport, tool(api)),
};
