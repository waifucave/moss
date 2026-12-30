// A download whose server is briefly unwell (`ask-again.ts`): an adapter's packages over the engine's own https fetch, from a registry on this computer
// that answers as each row says. The waits are counted, not waited.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PinnedFetchRefused } from "../../plugin-host/pinned-fetch";
import { streamDownload } from "../../plugin-downloads/fetch";
import { httpsFetch } from "../../registry/indexes/client";
import { AdapterStore, adaptersRoot } from "../adapter/store";
import { FakeRegistry, publishAdapter } from "../testing/fake-npm";

type Said = number | "break" | "right" | "other" | { status: number; after: string };
/** What the registry says to each request in turn, for a path that ends so; the last one stands for every later request. */
const says = new Map<string, Said[]>();
let asked: string[] = [];
const files = new Map<string, Uint8Array>();
let server: Server;
beforeAll(async () => {
  server = createServer((socket) => {
    socket.on("error", () => undefined);
    socket.once("data", (head) => {
      const path = decodeURIComponent(/^GET (\S+)/.exec(head.toString("latin1"))![1]!);
      asked.push(path);
      const turns = says.get([...says.keys()].find((k) => path.endsWith(k)) ?? "") ?? ["right"];
      const said = turns.length > 1 ? turns.shift()! : turns[0]!;
      const body = said === "other" ? new TextEncoder().encode("another file") : files.get(path);
      const status = typeof said === "number" ? said : typeof said === "object" ? said.status : body === undefined ? 404 : 200;
      const after = typeof said === "object" ? `retry-after: ${said.after}\r\n` : "";
      if (status !== 200) return void socket.end(`HTTP/1.1 ${status} No\r\n${after}content-length: 2\r\nconnection: close\r\n\r\nno`);
      socket.write(`HTTP/1.1 200 OK\r\ncontent-length: ${body!.byteLength}\r\nconnection: close\r\n\r\n`);
      // Broken off: half of what it said it would send.
      if (said === "break") return void socket.write(body!.subarray(0, body!.byteLength >> 1), () => socket.destroy());
      socket.end(body!);
    });
  });
  await new Promise<void>((up) => server.listen(0, "127.0.0.1", up));
});
const temps: string[] = [];
afterAll(() => {
  server.close();
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
});

const here = (url: string, init: RequestInit) => fetch(url.replace(/^https:\/\/[^/]+/, `http://127.0.0.1:${(server.address() as { port: number }).port}`), init);

/** One adapter with a package it needs, and a store that asks this registry. */
function world(turns: Record<string, Said[]>) {
  asked = [];
  says.clear();
  for (const [k, v] of Object.entries(turns)) says.set(k, [...v]);
  const reg = new FakeRegistry();
  const decl = publishAdapter(reg, { deps: [{ name: "zod", version: "4.6.7" }] });
  for (const [url, bytes] of reg.files) files.set(new URL(url).pathname, bytes);
  const home = mkdtempSync(join(tmpdir(), "moss-again-"));
  temps.push(home);
  const waits: number[] = [];
  const store = new AdapterStore({ home, download: httpsFetch({ headersMs: 5_000, stallMs: 5_000, totalMs: 300_000 }, here, { sleep: async (ms) => { waits.push(ms); } }) });
  const place = () => store.ensure(decl).then((r) => r.state as string, (e: Error) => e.message);
  const kept = () => readdirSync(join(adaptersRoot(home), "@fake__adapter"));
  const times = (end: string) => asked.filter((p) => p.endsWith(end)).length;
  return { place, waits, kept, times };
}
const ADAPTER = "adapter-1.0.0.tgz", ZOD = "zod-4.6.7.tgz";

describe("an adapter from a registry that is briefly unwell", () => {
  test("a 502, then the package: asked again after 2 s, and the adapter is placed", async () => {
    const w = world({ [ZOD]: [502, "right"] });
    expect(await w.place()).toBe("ready");
    expect([w.times(ZOD), w.times(ADAPTER), w.waits]).toEqual([2, 1, [2000]]);
  });

  test("a 429 waits as long as the registry asks; a connection that breaks off mid-file is asked again from its start", async () => {
    const a = world({ [ZOD]: [{ status: 429, after: "7" }, "right"] });
    expect([await a.place(), a.waits]).toEqual(["ready", [7000]]);
    const b = world({ [ZOD]: ["break", "right"] });
    expect([await b.place(), b.times(ZOD), b.waits]).toEqual(["ready", 2, [2000]]);
  });

  test("a 502 for ever: asked four times with growing pauses, then it says which package didn't come and why, and nothing is kept", async () => {
    const w = world({ [ZOD]: [502] });
    expect(await w.place()).toBe("zod 4.6.7 couldn't be downloaded from registry.npmjs.org (it answered 502, asked 4 times), so nothing was kept");
    expect([w.times(ZOD), w.waits, w.kept()]).toEqual([4, [2000, 4000, 8000], []]);
  });

  test("a 404 is a clear no: asked once", async () => {
    const w = world({ [ZOD]: [404] });
    expect(await w.place()).toBe("zod 4.6.7 couldn't be downloaded from registry.npmjs.org (it answered 404), so nothing was kept");
    expect([w.times(ZOD), w.waits, w.kept()]).toEqual([1, [], []]);
  });

  test("a wrong fingerprint is refused at once, also after a 502, and never fetched again", async () => {
    for (const [turns, times, waits] of [[["other", "right"], 1, []], [[502, "other", "right"], 2, [2000]]] as [Said[], number, number[]][]) {
      const w = world({ [ZOD]: turns });
      expect(await w.place()).toContain("doesn't match the fingerprint MOSS expects for it");
      expect([w.times(ZOD), w.waits, w.kept()]).toEqual([times, waits, []]);
    }
  });
});

describe("the same rule elsewhere", () => {
  test("a plugin's own archive: a break or a 503 is asked again, from the first byte where the server gives only the whole, another size is refused at once", async () => {
    const bytes = new Uint8Array(200_000).map((_, i) => i % 251);
    files.set("/a.zip", bytes);
    const get = async (turns: Said[], size = bytes.byteLength) => {
      asked = [];
      says.clear();
      says.set("/a.zip", turns);
      const dir = mkdtempSync(join(tmpdir(), "moss-again-"));
      temps.push(dir);
      const waits: number[] = [], seen: number[] = [];
      const dest = join(dir, "a.part");
      const came = await streamDownload("https://dl.test/a.zip", { size, dest, platform: here, progress: (n) => seen.push(n), again: { sleep: async (ms) => { waits.push(ms); } } }).then((r) => r.sha256, (e: Error) => e.message);
      return { came, waits, asked: asked.length, whole: readFileSync(dest).equals(Buffer.from(bytes)), last: seen.at(-1) };
    };
    const sha = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
    expect(await get(["break", 503, "right"])).toEqual({ came: sha, waits: [2000, 4000], asked: 3, whole: true, last: bytes.byteLength });
    expect(await get(["right"], bytes.byteLength + 1)).toMatchObject({ came: `it is ${bytes.byteLength} bytes, not the ${bytes.byteLength + 1} its manifest pins`, asked: 1, waits: [] });
  });

  test("a plugin's own archive whose connection breaks goes on where it ended; a server that only gives the whole file is taken from the beginning", async () => {
    const bytes = new Uint8Array(90_000).map((_, i) => i % 251), cut = 30_000;
    for (const parts of [true, false]) {
      const ranges: (string | undefined)[] = [], seen: number[] = [], before: (number | undefined)[] = [];
      const breaking = async (_url: string, init: RequestInit): Promise<Response> => {
        const range = new Headers(init.headers).get("range") ?? undefined;
        ranges.push(range);
        const from = parts ? Number(/^bytes=(\d+)-$/.exec(range ?? "")?.[1] ?? 0) : 0;
        // Each of the first two answers says its whole length and ends a third further on.
        const end = ranges.length > 2 ? bytes.byteLength : from + cut;
        return new Response(new ReadableStream({ start(c) { c.enqueue(bytes.slice(from, end)); c.close(); } }), {
          status: from > 0 ? 206 : 200, headers: { "content-length": String(bytes.byteLength - from), ...(from > 0 ? { "content-range": `bytes ${from}-${bytes.byteLength - 1}/${bytes.byteLength}` } : {}) },
        });
      };
      const dir = mkdtempSync(join(tmpdir(), "moss-again-"));
      temps.push(dir);
      const dest = join(dir, "a.part");
      const { sha256 } = await streamDownload("https://dl.test/a.zip", { size: bytes.byteLength, dest, platform: breaking, progress: (n) => seen.push(n), again: { sleep: async () => { before.push(seen.at(-1)); } } });
      expect([sha256, readFileSync(dest).equals(Buffer.from(bytes))]).toEqual([new Bun.CryptoHasher("sha256").update(bytes).digest("hex"), true]);
      expect(ranges).toEqual([undefined, `bytes=${cut}-`, `bytes=${parts ? cut * 2 : cut}-`]);
      expect(before).toEqual([cut, parts ? cut * 2 : cut]);
    }
  });

  test("the part asked for isn't there any more: the file is taken from the beginning, not given up", async () => {
    const bytes = new Uint8Array(90_000).map((_, i) => i % 251), cut = 60_000;
    const ranges: (string | undefined)[] = [];
    const shorter = async (_url: string, init: RequestInit): Promise<Response> => {
      const range = new Headers(init.headers).get("range") ?? undefined;
      ranges.push(range);
      if (range !== undefined) return new Response(null, { status: 416 });
      const end = ranges.length > 1 ? bytes.byteLength : cut;
      return new Response(new ReadableStream({ start(c) { c.enqueue(bytes.slice(0, end)); c.close(); } }), { headers: { "content-length": String(bytes.byteLength) } });
    };
    const dir = mkdtempSync(join(tmpdir(), "moss-again-"));
    temps.push(dir);
    const dest = join(dir, "a.part");
    const came = await streamDownload("https://dl.test/a.zip", { size: bytes.byteLength, dest, platform: shorter, again: { sleep: async () => undefined } }).then((r) => r.sha256, (e: Error) => e.message);
    expect(ranges).toEqual([undefined, `bytes=${cut}-`, undefined]);
    expect([came, readFileSync(dest).equals(Buffer.from(bytes))]).toEqual([new Bun.CryptoHasher("sha256").update(bytes).digest("hex"), true]);
  });

  test("all tries and waits stay within the download's own time; a cancelled one ends in its wait; a place it may not reach is asked once", async () => {
    says.clear();
    says.set("/i.json", [502]);
    const waits: number[] = [];
    const sleep = async (ms: number) => { waits.push(ms); };
    asked = [];
    // 5 s in all: the first wait (2 s) fits; the clock here doesn't move, so the third (8 s) is the one that doesn't.
    expect(await httpsFetch(5_000, here, { sleep })("https://i.test/i.json", 100).then(() => "", (e: Error) => e.message)).toBe("it answered 502, asked 3 times");
    expect(waits).toEqual([2000, 4000]);

    const ctl = new AbortController();
    const waiting = httpsFetch(60_000, here, { sleep: () => { ctl.abort(); return new Promise(() => undefined); } })("https://i.test/i.json", 100, ctl.signal);
    expect(await waiting.then(() => "", (e: Error) => e.message)).toBe("it was cancelled");

    let tries = 0;
    const refused = httpsFetch(60_000, async () => { tries++; throw new PinnedFetchRefused("lan.test is a private address"); }, { sleep });
    expect(await refused("https://lan.test/x", 100).then(() => "", (e: Error) => e.message)).toBe("lan.test is a private address");
    expect(tries).toBe(1);
  });
});
