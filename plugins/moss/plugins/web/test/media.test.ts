// WebFetch's media: addresses and pages saved as files through a fake core fetch, in a temp folder of the test's own.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { fileDuration, IMAGE_MAX_BYTES, notAvailableYet, videoCapBytes, videoLimitBytes, type CookieFetch, type SignInSeam } from "@waifucave/clover-web/media";
import type { ResourceLinkItem } from "@waifucave/clover-web/media";
import { JobManager } from "@waifucave/clover-web/media";
import { webTools, type CoreFetch, type ToolResult } from "../src/tools";

const noSearch = { search: async () => ({ ok: true as const, results: [], tier: "anonymous" as const, tool: "web_search_exa", rawText: "", truncated: false }), close: async () => {} };

let dir: string;
const opened: JobManager[] = [];
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "web-media-test-")); });
afterEach(async () => {
  for (const j of opened.splice(0)) await j.close();
  rmSync(dir, { recursive: true, force: true });
});

const bytes = (n: number, v = 7) => new Uint8Array(n).fill(v);
const ok = (body: BodyInit | Buffer | null, type: string, extra: Record<string, string> = {}) => new Response(Buffer.isBuffer(body) ? new Uint8Array(body) : body, { headers: { "content-type": type, ...extra } });
const html = (head: string, body = "<p>the post</p>") => ok(`<html><head><title>Post</title>${head}</head><body>${body}</body></html>`, "text/html");
const plain = new AbortController().signal;

interface Call { url: string; download: boolean }
/** A fake core fetch over a table of address -> response maker; every call is recorded. */
function fake(table: Record<string, () => Response>, free = 100 * 1024 ** 3, more: Partial<Parameters<typeof webTools>[0]> = {}) {
  const calls: Call[] = [];
  const fetch: CoreFetch = async (url, _init, opts) => {
    calls.push({ url, download: opts?.download === true });
    const make = table[url];
    return make === undefined ? new Response("nope", { status: 404, statusText: "Not Found" }) : make();
  };
  const jobs = new JobManager({ pollMs: 20, log: () => {} });
  opened.push(jobs);
  const tools = webTools({ fetch, search: noSearch, tmpDir: () => dir, freeBytes: async () => free, video: { jobs }, ...more });
  return { tools, calls, jobs };
}
/** A body that delivers `first` and then breaks, as a dropped connection does. */
const brokenAfter = (first: Uint8Array) => {
  let sent = false;
  return new ReadableStream<Uint8Array>({ pull(c) { if (!sent) { sent = true; c.enqueue(first); return; } c.error(new Error("connection reset")); } });
};
/** The saved media files (the document link is `docLink`'s). */
const links = (r: ToolResult) => r.content.filter((c): c is ResourceLinkItem => c.type === "resource_link" && !c.name.endsWith(".md"));
const docLink = (r: ToolResult) => r.content.find((c): c is ResourceLinkItem => c.type === "resource_link" && c.name.endsWith(".md"));
const docText = (r: ToolResult) => readFileSync(pathOf(docLink(r)!), "utf8");
const textOf = (r: ToolResult) => r.content.filter((c) => c.type === "text").map((c) => c.text ?? "").join("\n");
const files = () => readdirSync(dir);
const pathOf = (l: { uri?: string }) => fileURLToPath(l.uri!);

// A small MP4: ftyp, then moov (mvhd: timescale 1000, 10000 units = 10 s) and mdat in either order.
const box = (type: string, ...payload: Uint8Array[]) => {
  const len = payload.reduce((n, p) => n + p.length, 0);
  const b = Buffer.alloc(8 + len);
  b.writeUInt32BE(8 + len, 0);
  b.write(type, 4, "latin1");
  let at = 8;
  for (const p of payload) { b.set(p, at); at += p.length; }
  return b;
};
function mp4(moovFirst: boolean): Buffer {
  const mvhd = Buffer.alloc(100);
  mvhd.writeUInt32BE(1000, 12);
  mvhd.writeUInt32BE(10_000, 16);
  const ftyp = box("ftyp", Buffer.from("isom\0\0\0\0isom", "latin1"));
  const moov = box("moov", box("mvhd", mvhd.subarray(0, 100 - 8)));
  const mdat = box("mdat", bytes(5000));
  return Buffer.concat(moovFirst ? [ftyp, moov, mdat] : [ftyp, mdat, moov]);
}
// A WebM: EBML header, Segment (unknown size) holding Info (TimecodeScale 1 ms, Duration 12500 ticks = 12.5 s).
const el = (id: number[], payload: Buffer) => Buffer.concat([Buffer.from(id), Buffer.from([0x80 | payload.length]), payload]);
function webm(): Buffer {
  const dur = Buffer.alloc(8);
  dur.writeDoubleBE(12_500);
  const info = el([0x15, 0x49, 0xa9, 0x66], Buffer.concat([el([0x2a, 0xd7, 0xb1], Buffer.from([0x0f, 0x42, 0x40])), el([0x44, 0x89], dur)]));
  const header = el([0x1a, 0x45, 0xdf, 0xa3], el([0x42, 0x82], Buffer.from("webm")));
  const segment = Buffer.concat([Buffer.from([0x18, 0x53, 0x80, 0x67, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]), info, Buffer.from([0x1f, 0x43, 0xb6, 0x75, 0x80])]);
  return Buffer.concat([header, segment]);
}

describe("WebFetch on a media address", () => {
  test("a direct image is saved and linked", async () => {
    const { tools } = fake({ "https://img.example/cat.png": () => ok(bytes(300), "image/png", { "content-length": "300" }) });
    const r = await tools.call("WebFetch", { url: "https://img.example/cat.png" }, plain);
    expect(r.isError).toBeUndefined();
    const [l] = links(r);
    expect(l).toMatchObject({ type: "resource_link", mimeType: "image/png" });
    expect(l!.name).toMatch(/^cat-[0-9a-f]{8}\.png$/);
    expect(pathOf(l!).startsWith(dir)).toBe(true);
    expect(readFileSync(pathOf(l!)).length).toBe(300);
    expect(textOf(r)).toContain("image, image/png, 300 bytes");
  });

  test("a direct video is fetched with download: true", async () => {
    const { tools, calls } = fake({ "https://v.example/clip.mp4": () => ok(mp4(true), "video/mp4") });
    const r = await tools.call("WebFetch", { url: "https://v.example/clip.mp4" }, plain);
    expect(calls.map((c) => c.download)).toEqual([false, true]);
    expect(links(r)).toHaveLength(1);
    expect(textOf(r)).toContain("video, video/mp4");
    expect(textOf(r)).toContain("0:10 long");
  });

  test("the old media option gets the new-shape line and saves nothing", async () => {
    const { tools, calls } = fake({ "https://v.example/clip.mp4": () => ok(mp4(true), "video/mp4", { "content-length": "5300" }) });
    const r = await tools.call("WebFetch", { url: "https://v.example/clip.mp4", media: "none" }, plain);
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain("new shape");
    expect(links(r)).toEqual([]);
    expect(files()).toEqual([]);
    expect(calls).toEqual([]);
  });

  test("video: false on a media address saves its document only, and fetches no body", async () => {
    const { tools, calls } = fake({
      "https://v.example/clip.mp4": () => ok(mp4(true), "video/mp4", { "content-length": "5300" }),
      "https://img.example/cat.png": () => ok(bytes(300), "image/png", { "content-length": "300" }),
    });
    const r = await tools.call("WebFetch", { url: "https://v.example/clip.mp4", video: false }, plain);
    expect(r.isError).toBeUndefined();
    expect(links(r)).toEqual([]);
    expect(docLink(r)).toBeDefined();
    expect(docText(r)).toContain("video/mp4");
    expect(textOf(r)).toContain("saved as a document file");
    expect(calls.filter((c) => c.download)).toEqual([]);
    const img = await tools.call("WebFetch", { url: "https://img.example/cat.png", video: false }, plain);
    expect(links(img)).toEqual([]);
    expect(docText(img)).toContain("image/png");
  });

  test("a video whose Content-Length passes the cap is refused before reading", async () => {
    let pulled = 0;
    const body = () => new ReadableStream<Uint8Array>({ pull(c) { pulled += 1; c.enqueue(bytes(1024)); } });
    const { tools } = fake({ "https://v.example/big.mp4": () => new Response(body(), { headers: { "content-type": "video/mp4", "content-length": String(5 * 1024 * 1024) } }) }, undefined, { maxVideoMB: () => 1 });
    const r = await tools.call("WebFetch", { url: "https://v.example/big.mp4" }, plain);
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain("5.0 MB, over the 1.0 MB limit");
    expect(pulled).toBeLessThanOrEqual(2); // the streams' own first fill; nothing was read from them
    expect(files()).toEqual([]);
  });

  test("one without Content-Length stops at the cap and leaves no file", async () => {
    let pulls = 0;
    const body = () => new ReadableStream<Uint8Array>({ pull(c) { pulls += 1; if (pulls > 50) { c.close(); return; } c.enqueue(bytes(300 * 1024)); } });
    const { tools } = fake({ "https://v.example/endless.mp4": () => new Response(body(), { headers: { "content-type": "video/mp4" } }) }, undefined, { maxVideoMB: () => 1 });
    const r = await tools.call("WebFetch", { url: "https://v.example/endless.mp4" }, plain);
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain("past the 1.0 MB limit");
    expect(pulls).toBeLessThan(10);
    expect(files()).toEqual([]);
  });

  test("an image is held to 25 MB", async () => {
    const { tools } = fake({ "https://img.example/huge.jpg": () => ok(bytes(10), "image/jpeg", { "content-length": String(IMAGE_MAX_BYTES + 1) }) });
    const r = await tools.call("WebFetch", { url: "https://img.example/huge.jpg" }, plain);
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain("over the 25.0 MB limit");
  });

  test("a video that wouldn't fit is refused before a byte is fetched, naming the size and the free space", async () => {
    const { tools, calls } = fake({ "https://v.example/clip.mp4": () => ok(mp4(true), "video/mp4", { "content-length": "5300" }) }, 1000);
    const r = await tools.call("WebFetch", { url: "https://v.example/clip.mp4" }, plain);
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain("needs 5.2 KB; 1000 bytes free on the disk");
    expect(calls.filter((c) => c.download)).toEqual([]);
    expect(files()).toEqual([]);
  });

  test("a direct link over two Range requests is one whole file, saved as the bytes the server holds", async () => {
    const whole = mp4(true);
    const ranges: string[] = [];
    const jobs = new JobManager({ pollMs: 20, rangeBytes: 3000, log: () => {} });
    opened.push(jobs);
    const fetch: CoreFetch = async (_url, init, opts) => {
      if (opts?.download !== true) return ok(whole, "video/mp4", { "content-length": String(whole.length) });
      const range = new Headers(init?.headers).get("range") ?? "";
      ranges.push(range);
      const [a, b] = /bytes=(\d+)-(\d+)/.exec(range)!.slice(1).map(Number) as [number, number];
      const end = Math.min(b, whole.length - 1);
      return new Response(new Uint8Array(whole.subarray(a, end + 1)), { status: 206, headers: { "content-type": "video/mp4", "content-range": `bytes ${a}-${end}/${whole.length}`, "content-length": String(end - a + 1) } });
    };
    const tools = webTools({ fetch, search: noSearch, tmpDir: () => dir, freeBytes: async () => 100 * 1024 ** 3, video: { jobs } });
    const r = await tools.call("WebFetch", { url: "https://v.example/clip.mp4" }, plain);
    expect(r.isError).toBeUndefined();
    expect(ranges).toEqual([`bytes=0-2999`, `bytes=3000-5999`]);
    const [link] = links(r);
    expect(readFileSync(pathOf(link!)).equals(whole)).toBe(true);
    expect(textOf(r)).toContain("0:10 long");
    expect(files().filter((n) => n.startsWith("job-"))).toEqual([]);
  });

  test("a request that ends early is carried on by the next one; a body cut short on a server that takes no range is refused, not kept", async () => {
    const whole = mp4(true);
    let requests = 0;
    const jobs = new JobManager({ pollMs: 20, rangeBytes: 4000, log: () => {} });
    opened.push(jobs);
    const cutting: CoreFetch = async (_url, init, opts) => {
      if (opts?.download !== true) return ok(whole, "video/mp4", { "content-length": String(whole.length) });
      requests += 1;
      const [a, b] = /bytes=(\d+)-(\d+)/.exec(new Headers(init?.headers).get("range") ?? "")!.slice(1).map(Number) as [number, number];
      const end = Math.min(b, whole.length - 1);
      const slice = new Uint8Array(whole.subarray(a, end + 1));
      // The first request's connection breaks after 1500 bytes.
      const body = requests === 1
        ? brokenAfter(slice.subarray(0, 1500))
        : slice;
      return new Response(body, { status: 206, headers: { "content-type": "video/mp4", "content-range": `bytes ${a}-${end}/${whole.length}` } });
    };
    const t1 = webTools({ fetch: cutting, search: noSearch, tmpDir: () => dir, freeBytes: async () => 100 * 1024 ** 3, video: { jobs } });
    const r = await t1.call("WebFetch", { url: "https://v.example/cut.mp4" }, plain);
    expect(r.isError).toBeUndefined();
    expect(readFileSync(pathOf(links(r)[0]!)).equals(whole)).toBe(true);
    // A server that answers 200 to a range and then breaks: nothing is passed off as whole.
    const noRange: CoreFetch = async (_url, _init, opts) => {
      if (opts?.download !== true) return ok(whole, "video/mp4");
      return new Response(brokenAfter(whole.subarray(0, 2000)), { status: 200, headers: { "content-type": "video/mp4" } });
    };
    const t2 = webTools({ fetch: noRange, search: noSearch, tmpDir: () => dir, freeBytes: async () => 100 * 1024 ** 3, video: { jobs } });
    const r2 = await t2.call("WebFetch", { url: "https://v.example/nocut.mp4" }, plain);
    expect(r2.isError).toBe(true);
    expect(textOf(r2)).toContain("this server doesn't answer a range, so the file can't be carried on");
    expect(links(r2)).toEqual([]);
  });

  test("a server that answers a different range than asked is not appended to the file, and nothing is passed off as whole", async () => {
    const whole = mp4(true);
    const jobs = new JobManager({ pollMs: 20, rangeBytes: 3000, log: () => {} });
    opened.push(jobs);
    const fetch: CoreFetch = async (_url, _init, opts) => {
      if (opts?.download !== true) return ok(whole, "video/mp4", { "content-length": String(whole.length) });
      // Whatever is asked, it answers the first 3000 bytes again.
      return new Response(new Uint8Array(whole.subarray(0, 3000)), { status: 206, headers: { "content-type": "video/mp4", "content-range": `bytes 0-2999/${whole.length}` } });
    };
    const tools = webTools({ fetch, search: noSearch, tmpDir: () => dir, freeBytes: async () => 100 * 1024 ** 3, video: { jobs } });
    const r = await tools.call("WebFetch", { url: "https://v.example/wrong.mp4" }, plain);
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain("answered a different part of the file than the one asked for (it began at 0 bytes, not at 2.9 KB)");
    expect(links(r)).toEqual([]);
    // What was kept is the 3000 bytes it had, never more (the next call asks again from there).
    const [folder] = files();
    expect(statSync(join(dir, folder!, "wrong.mp4.part")).size).toBe(3000);
  });

  test("a server that ignores Range and has more than 2 GiB to send is refused plainly, naming the size", async () => {
    const jobs = new JobManager({ pollMs: 20, log: () => {} });
    opened.push(jobs);
    let downloads = 0;
    const big = String(3 * 1024 ** 3);
    const fetch: CoreFetch = async (_url, _init, opts) => {
      if (opts?.download === true) downloads += 1;
      return new Response(new ReadableStream<Uint8Array>({ pull() { return new Promise(() => {}); } }), { status: 200, headers: { "content-type": "video/mp4", "content-length": big } });
    };
    const tools = webTools({ fetch, search: noSearch, tmpDir: () => dir, freeBytes: async () => 100 * 1024 ** 3, video: { jobs } });
    const r = await tools.call("WebFetch", { url: "https://v.example/huge.mp4" }, plain);
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain("the server sends the whole of its 3.0 GB file in one go (it doesn't answer a range)");
    expect(downloads).toBe(1);
    expect(files()).toEqual([]);
  });

  test("a call that is cancelled leaves its download going in the job's own folder; the idle hour removes it", async () => {
    let clock = 1_000_000;
    const ac = new AbortController();
    let sent = 0;
    const body = () => new ReadableStream<Uint8Array>({ pull(c) { sent += 1; if (sent === 1) { c.enqueue(bytes(1000)); return; } return new Promise(() => {}); } });
    const jobs = new JobManager({ pollMs: 20, now: () => clock, log: () => {} });
    opened.push(jobs);
    const { tools } = fake({ "https://v.example/slow.mp4": () => new Response(body(), { headers: { "content-type": "video/mp4" } }) }, undefined, { video: { jobs } });
    const call = tools.call("WebFetch", { url: "https://v.example/slow.mp4" }, ac.signal);
    for (let i = 0; i < 100 && sent < 2; i++) await new Promise((r) => setTimeout(r, 10));
    ac.abort();
    const r = await call;
    expect(textOf(r)).toBe("Cancelled.");
    const [folder, ...rest] = files();
    expect(rest).toEqual([]);
    expect(folder).toMatch(/^job-[0-9a-f]{24}$/);
    for (let i = 0; i < 500 && readdirSync(join(dir, folder!)).length < 2; i++) await new Promise((r) => setTimeout(r, 10));
    expect(readdirSync(join(dir, folder!)).sort()).toEqual([".moss-job.json", "slow.mp4.part"]);
    clock += 61 * 60_000;
    await jobs.sweep();
    expect(files()).toEqual([]);
  });

  test("the call's own time limit ends the call, not the download", async () => {
    const body = () => new ReadableStream<Uint8Array>({ pull(c) { c.enqueue(bytes(10)); return new Promise(() => {}); } });
    const { tools, jobs } = fake({ "https://v.example/stall.mp4": () => new Response(body(), { headers: { "content-type": "video/mp4" } }) }, undefined, { totalMs: 150 });
    const r = await tools.call("WebFetch", { url: "https://v.example/stall.mp4" }, plain);
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain("WebFetch stopped after 0.15 s, its time limit.");
    expect(textOf(r)).toContain("Keep the same video choices to continue a download.");
    expect(jobs.jobs.size).toBe(1);
  });

  test("maxVideoMB is no limit by default; a number is the person's own limit, and the core's 2 GiB still holds a direct save", () => {
    const GiB2 = 2 * 1024 ** 3;
    expect(videoLimitBytes(undefined)).toBeUndefined();
    expect(videoLimitBytes(0)).toBeUndefined();
    expect(videoLimitBytes(-3)).toBeUndefined();
    expect(videoLimitBytes("512")).toBe(512 * 1024 * 1024);
    expect(videoLimitBytes(99_999)).toBe(99_999 * 1024 * 1024);
    expect(videoCapBytes(undefined)).toBe(GiB2);
    expect(videoCapBytes(0)).toBe(GiB2);
    expect(videoCapBytes("512")).toBe(512 * 1024 * 1024);
    expect(videoCapBytes(99_999)).toBe(GiB2);
  });
});

describe("WebFetch on a page: the document only, nothing saved from it", () => {
  const VID = "https://cdn.example/v/post.mp4";
  test("a page with og:video saves only its document; the video address is never fetched", async () => {
    const { tools, calls } = fake({
      "https://post.example/p/1": () => html(`<meta property="og:video" content="${VID}"><meta property="og:video:type" content="video/mp4">`, `<p>the post</p><video src="/clip.mp4"></video>`),
    });
    const r = await tools.call("WebFetch", { url: "https://post.example/p/1" }, plain);
    expect(r.isError).toBeUndefined();
    expect(textOf(r)).toContain("saved as a document file");
    expect(docText(r)).toContain("the post");
    expect(links(r)).toEqual([]);
    expect(calls.map((c) => c.url)).toEqual(["https://post.example/p/1"]);
    // og:video is a hint to the video tools: with none in this build that is said once, beside the document.
    expect(textOf(r)).toContain("aren't installed");
  });

  test("a page's images stay as addresses in its document and nothing is fetched for them", async () => {
    const imgs = [1, 2, 3].map((n) => `<img src="https://cdn.example/i${n}.jpg" alt="i${n}">`).join("");
    const { tools, calls } = fake({ "https://post.example/p/2": () => html("", imgs) });
    const r = await tools.call("WebFetch", { url: "https://post.example/p/2" }, plain);
    expect(r.isError).toBeUndefined();
    expect(docText(r)).toContain("https://cdn.example/i1.jpg");
    expect(docText(r)).toContain("https://cdn.example/i3.jpg");
    expect(textOf(r)).toContain("3 image addresses");
    expect(links(r)).toEqual([]);
    expect(calls).toHaveLength(1);
    expect(files()).toHaveLength(1);
  });

  test("meta and JSON-LD media are never fetched; the document is the page's own words", async () => {
    const ld = JSON.stringify({ "@graph": [{ "@type": "VideoObject", contentUrl: "/m/a.webm", encodingFormat: "video/webm" }, { "@type": "NewsArticle", image: ["/m/x.png", { url: "/m/y.png" }] }] });
    const { tools, calls } = fake({
      "https://post.example/p/3": () => html(`<meta name="twitter:image" content="/m/x.png"><script type="application/ld+json">${ld}</script>`),
    });
    const r = await tools.call("WebFetch", { url: "https://post.example/p/3" }, plain);
    expect(r.isError).toBeUndefined();
    expect(docText(r)).toContain("the post");
    expect(links(r)).toEqual([]);
    expect(calls.map((c) => c.url)).toEqual(["https://post.example/p/3"]);
  });

  test("a blocked image domain is never fetched for, and the page still reads", async () => {
    const { tools, calls } = fake(
      { "https://post.example/p/5": () => html("", `<p>the post</p><img src="https://evil.example/a.jpg">`) },
      undefined,
      { blockedDomains: () => ["evil.example"] },
    );
    const r = await tools.call("WebFetch", { url: "https://post.example/p/5" }, plain);
    expect(r.isError).toBeUndefined();
    expect(docText(r)).toContain("the post");
    expect(docText(r)).toContain("https://evil.example/a.jpg");
    expect(calls.some((c) => c.url.includes("evil.example"))).toBe(false);
  });

  test("an og:video that is an embed page is not downloaded", async () => {
    const { tools, calls } = fake({
      "https://post.example/p/6": () => html(`<meta property="og:video" content="https://player.example/embed/1"><meta property="og:video:type" content="text/html">`),
    });
    const r = await tools.call("WebFetch", { url: "https://post.example/p/6" }, plain);
    expect(r.isError).toBeUndefined();
    expect(calls.some((c) => c.url.includes("player.example"))).toBe(false);
    expect(docText(r)).toContain("the post");
  });

  test("video: false on a page with a video saves the document only and says nothing about video tools", async () => {
    const { tools, calls } = fake({
      "https://post.example/p/7": () => html(`<meta property="og:video" content="${VID}">`, `<p>the post</p><video src="/clip.mp4"></video>`),
    });
    const r = await tools.call("WebFetch", { url: "https://post.example/p/7", video: false }, plain);
    expect(r.isError).toBeUndefined();
    expect(docText(r)).toContain("the post");
    expect(textOf(r)).not.toContain("aren't installed");
    expect(calls.map((c) => c.url)).toEqual(["https://post.example/p/7"]);
    expect(files()).toHaveLength(1);
  });

  test("a page with no media hints says nothing about video tools", async () => {
    const { tools } = fake({ "https://plain.example/": () => html("") });
    const r = await tools.call("WebFetch", { url: "https://plain.example/" }, plain);
    expect(textOf(r)).toContain("saved as a document file");
    expect(textOf(r)).not.toContain("aren't installed");
    expect(docText(r)).toContain("the post");
  });

  test("the old media options get the new-shape line and fetch nothing", async () => {
    const { tools, calls } = fake({ "https://post.example/p/8": () => html("") });
    for (const args of [{ url: "https://post.example/p/8", media: "all" }, { url: "https://post.example/p/8", media: "none" }, { urls: [{ url: "https://post.example/p/8", media: "all" }] }]) {
      const r = await tools.call("WebFetch", args, plain);
      expect(r.isError).toBe(true);
      expect(textOf(r)).toContain("new shape");
    }
    expect(calls).toEqual([]);
    expect(files()).toEqual([]);
  });
});

describe("HLS", () => {
  const MASTER = [
    "#EXTM3U",
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="en",URI="audio.m3u8"',
    '#EXT-X-STREAM-INF:BANDWIDTH=5000000,AUDIO="aud"', "hi.m3u8",
    "#EXT-X-STREAM-INF:BANDWIDTH=2000000", "mid.m3u8",
    "#EXT-X-STREAM-INF:BANDWIDTH=900000", "low.m3u8",
  ].join("\n");
  const HLS = "application/vnd.apple.mpegurl";
  const seg = (v: number) => () => ok(bytes(10, v), "video/mp2t");

  test("a TS HLS playlist is joined in order, from the best variant that carries its audio", async () => {
    const { tools, calls } = fake({
      "https://s.example/master.m3u8": () => ok(MASTER, HLS),
      "https://s.example/mid.m3u8": () => ok("#EXTM3U\n#EXTINF:4.0,\nseg1.ts\n#EXTINF:4.0,\nseg2.ts\n#EXTINF:3.5,\nseg3.ts\n#EXT-X-ENDLIST\n", HLS),
      "https://s.example/seg1.ts": seg(1), "https://s.example/seg2.ts": seg(2), "https://s.example/seg3.ts": seg(3),
    });
    const r = await tools.call("WebFetch", { url: "https://s.example/master.m3u8" }, plain);
    expect(r.isError).toBeUndefined();
    const [l] = links(r);
    expect(l!.name.endsWith(".ts")).toBe(true);
    const out = readFileSync(pathOf(l!));
    expect([...out]).toEqual([...bytes(10, 1), ...bytes(10, 2), ...bytes(10, 3)]);
    expect(calls.some((c) => c.url.endsWith("hi.m3u8"))).toBe(false);
    expect(calls.filter((c) => c.url.endsWith(".ts")).every((c) => c.download)).toBe(true);
    expect(textOf(r)).toContain("0:12 long");
  });

  test("an fMP4 playlist starts with its map", async () => {
    const { tools } = fake({
      "https://s.example/f.m3u8": () => ok('#EXTM3U\n#EXT-X-MAP:URI="init.mp4"\n#EXTINF:2.0,\na.m4s\n#EXTINF:2.0,\nb.m4s\n#EXT-X-ENDLIST\n', HLS),
      "https://s.example/init.mp4": () => ok(bytes(4, 9), "video/mp4"),
      "https://s.example/a.m4s": () => ok(bytes(4, 1), "video/iso.segment"),
      "https://s.example/b.m4s": () => ok(bytes(4, 2), "video/iso.segment"),
    });
    const r = await tools.call("WebFetch", { url: "https://s.example/f.m3u8" }, plain);
    const [l] = links(r);
    expect(l!.name.endsWith(".mp4")).toBe(true);
    expect([...readFileSync(pathOf(l!))]).toEqual([...bytes(4, 9), ...bytes(4, 1), ...bytes(4, 2)]);
  });

  test("an encrypted playlist is refused", async () => {
    const { tools } = fake({ "https://s.example/e.m3u8": () => ok('#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="k"\n#EXTINF:2.0,\na.ts\n#EXT-X-ENDLIST\n', HLS) });
    const r = await tools.call("WebFetch", { url: "https://s.example/e.m3u8" }, plain);
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain("it is encrypted");
    expect(files()).toEqual([]);
  });

  test("an HLS playlist with EXT-X-KEY METHOD=NONE is joined", async () => {
    const { tools } = fake({
      "https://s.example/n.m3u8": () => ok("#EXTM3U\n#EXT-X-KEY:METHOD=NONE\n#EXTINF:2.0,\na.ts\n#EXTINF:2.0,\nb.ts\n#EXT-X-ENDLIST\n", HLS),
      "https://s.example/a.ts": seg(1), "https://s.example/b.ts": seg(2),
    });
    const r = await tools.call("WebFetch", { url: "https://s.example/n.m3u8" }, plain);
    expect(r.isError).toBeUndefined();
    expect([...readFileSync(pathOf(links(r)[0]!))]).toEqual([...bytes(10, 1), ...bytes(10, 2)]);
  });

  test("a live playlist is refused", async () => {
    const { tools } = fake({ "https://s.example/live.m3u8": () => ok("#EXTM3U\n#EXTINF:2.0,\na.ts\n", "text/plain") });
    const r = await tools.call("WebFetch", { url: "https://s.example/live.m3u8" }, plain);
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain("live stream");
  });

  test("a stream whose every variant keeps audio apart says so", async () => {
    const master = ['#EXTM3U', '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",URI="a.m3u8"', '#EXT-X-STREAM-INF:BANDWIDTH=1,AUDIO="a"', "v.m3u8"].join("\n");
    const { tools } = fake({ "https://s.example/m.m3u8": () => ok(master, HLS) });
    const r = await tools.call("WebFetch", { url: "https://s.example/m.m3u8" }, plain);
    expect(textOf(r)).toContain("separate stream");
  });

  test("a segment on a blocked domain stops the save and leaves no file", async () => {
    const { tools } = fake({ "https://s.example/b.m3u8": () => ok("#EXTM3U\n#EXTINF:2.0,\nhttps://evil.example/a.ts\n#EXT-X-ENDLIST\n", HLS) }, undefined, { blockedDomains: () => ["evil.example"] });
    const r = await tools.call("WebFetch", { url: "https://s.example/b.m3u8" }, plain);
    expect(r.isError).toBe(true);
    expect(files()).toEqual([]);
  });
});

describe("durations", () => {
  test("the mp4 duration is read (moov at the start and at the end)", async () => {
    const a = join(dir, "a.mp4");
    const b = join(dir, "b.mp4");
    writeFileSync(a, mp4(true));
    writeFileSync(b, mp4(false));
    expect(await fileDuration(a)).toBe(10);
    expect(await fileDuration(b)).toBe(10);
  });

  test("the webm duration is read", async () => {
    const f = join(dir, "c.webm");
    writeFileSync(f, webm());
    expect(await fileDuration(f)).toBe(12.5);
  });

  test("an mp4 with a version-1 (64-bit) mvhd gives its duration", async () => {
    const mvhd = Buffer.alloc(120);
    mvhd.writeUInt8(1, 0);
    mvhd.writeUInt32BE(600, 20); // timescale
    mvhd.writeBigUInt64BE(6000n * 3n, 24); // 30 s
    const f = join(dir, "v1.mp4");
    writeFileSync(f, Buffer.concat([box("ftyp", Buffer.from("isom\0\0\0\0isom", "latin1")), box("moov", box("mvhd", mvhd))]));
    expect(await fileDuration(f)).toBe(30);
  });

  test("a truncated or malformed mp4/webm gives no duration and no error, and the file is still saved", async () => {
    const cut = mp4(true).subarray(0, 40);
    const badWebm = webm().subarray(0, 20);
    writeFileSync(join(dir, "t.mp4"), cut);
    writeFileSync(join(dir, "t.webm"), badWebm);
    expect(await fileDuration(join(dir, "t.mp4"))).toBeUndefined();
    expect(await fileDuration(join(dir, "t.webm"))).toBeUndefined();
    const { tools } = fake({
      "https://v.example/cut.mp4": () => ok(cut, "video/mp4"),
      "https://v.example/cut.webm": () => ok(badWebm, "video/webm"),
    });
    for (const n of ["cut.mp4", "cut.webm"]) {
      const r = await tools.call("WebFetch", { url: `https://v.example/${n}` }, plain);
      expect(r.isError).toBeUndefined();
      expect(links(r)).toHaveLength(1);
      expect(textOf(r)).not.toContain("long");
    }
  });

  test("a file with no header it knows has no duration", async () => {
    const f = join(dir, "d.bin");
    writeFileSync(f, bytes(100));
    expect(await fileDuration(f)).toBeUndefined();
    expect(existsSync(f)).toBe(true);
  });
});

describe("posts, prompts and the reader", () => {
  const postUrl = "https://x.com/u/status/20";
  const embedUrl = `https://publish.x.com/oembed?url=${encodeURIComponent(postUrl)}`;
  const detailsUrl = "https://cdn.syndication.twimg.com/tweet-result?id=20&lang=en";
  const postPage = () => Response.json({ html: "<blockquote><p>New in the shop</p></blockquote>" });

  test("a public post without a photo marker still distinguishes absent, available and withheld pictures", async () => {
    let signed = false;
    for (const [details, expected] of [
      [{ photos: [] }, "no pictures. Video count unknown"],
      [{ mediaDetails: [{ type: "photo" }] }, "Some picture addresses were unavailable"],
      [{ mediaDetails: [{ type: "photo", media_url_https: "https://pbs.twimg.com/media/kite.jpg" }] }, "Picture 1: https://pbs.twimg.com/media/kite.jpg"],
    ] as const) {
      const { tools } = fake({ [embedUrl]: postPage, [detailsUrl]: () => Response.json({ id_str: "20", ...details }) },
        undefined, { xApi: async () => { signed = true; return new Response(null, { status: 401 }); } });
      const post = await tools.call("WebFetch", { url: postUrl }, plain);
      for (const result of [docText(post), textOf(post)]) expect(result).toContain(expected);
    }
    expect(signed).toBe(false);
  });

  test("requested X replies reach the saved post and reader, without quotes or replies to another post", async () => {
    const calls: URL[] = [];
    let read = "";
    const { tools } = fake({ [embedUrl]: postPage }, undefined, {
      xApi: async address => {
        const url = new URL(address);
        calls.push(url);
        if (url.pathname === "/2/tweets/20") return Response.json({ data: { id: "20", public_metrics: { reply_count: 3 } } });
        return Response.json({
          data: [
            { id: "21", author_id: "1", text: "Short", note_tweet: { text: "Does the kite come in green?" }, referenced_tweets: [{ type: "replied_to", id: "20" }] },
            { id: "22", text: "Another thread", referenced_tweets: [{ type: "replied_to", id: "21" }] },
            { id: "23", text: "A quote", referenced_tweets: [{ type: "quoted", id: "20" }] },
          ], includes: { users: [{ id: "1", username: "reader" }] },
        });
      },
      complete: async req => { read = req.messages.map(m => m.content).join("\n"); return { text: "One shown.", model: "fake" }; },
    });
    const r = await tools.call("WebFetch", { url: postUrl, comments: true, prompt: "What do the replies ask?" }, plain);
    expect(calls.map(c => c.origin + c.pathname)).toEqual(["https://api.x.com/2/tweets/20", "https://api.x.com/2/tweets/search/recent"]);
    expect(calls[1]!.searchParams.get("query")).toBe("in_reply_to_tweet_id:20");
    for (const result of [read, docText(r)]) {
      expect(result).toContain("@reader");
      expect(result).toContain("Does the kite come in green?");
      expect(result).toContain("https://x.com/i/web/status/21");
      expect(result).not.toMatch(/Another thread|A quote|only to a signed-in reader/);
    }
    expect(textOf(r)).toContain("comments (1 of 3)");
    expect(textOf(r)).toContain("Some replies are missing");
    expect(textOf(r)).not.toContain("gives no replies");
  });

  test("X gives a count without access to the replies and confirms no attachments", async () => {
    const { tools } = fake({
      [embedUrl]: postPage, [detailsUrl]: () => Response.json({ id_str: "20", conversation_count: 4, mediaDetails: [] }),
    }, undefined, { xApi: async () => { throw Object.assign(new Error("not configured"), { code: "no_credential" }); } });
    const r = await tools.call("WebFetch", { urls: [{ url: postUrl, comments: true }] }, plain);
    for (const result of [textOf(r), docText(r)]) {
      expect(result).toContain("Post attachments: no pictures or videos.");
      expect(result).toContain("X reports 4 replies that could not be read");
      expect(result).toContain("Keys and sign-ins");
      expect(result).not.toContain("not configured");
    }
  });

  test("zero replies needs no account and an unavailable picture stays distinct from none", async () => {
    const { tools, calls } = fake({
      [embedUrl]: () => Response.json({ html: "<blockquote><p>pic.twitter.com/example</p></blockquote>" }),
      [detailsUrl]: () => Response.json({ id_str: "20", reply_count: 0, mediaDetails: [{ type: "photo" }] }),
    });
    const r = await tools.call("WebFetch", { url: postUrl, comments: true }, plain);
    expect(calls.filter(c => c.url === detailsUrl)).toHaveLength(1);
    for (const result of [textOf(r), docText(r)]) {
      expect(result).toContain("1 picture, 0 videos. Some picture addresses were unavailable.");
      expect(result).toContain("X reports no replies.");
      expect(result).not.toContain("no pictures or videos");
    }
  });

  test("an empty recent search, unavailable access and a post-only request are distinct", async () => {
    let reads = 0;
    const { tools } = fake({
      [embedUrl]: postPage, [detailsUrl]: () => Response.json({ id_str: "20", reply_count: 2 }),
    }, undefined, { xApi: async () => ++reads === 1 ? Response.json({ meta: { result_count: 0 } }) : new Response(null, { status: 401 }) });
    const empty = await tools.call("WebFetch", { url: postUrl, comments: true }, plain);
    expect(textOf(empty)).toContain("2 replies that could not be read in the last seven days of results");
    const expired = await tools.call("WebFetch", { url: postUrl, comments: true }, plain);
    expect(textOf(expired)).toContain("connect your own X API account");
    const off = await tools.call("WebFetch", { comments: true, urls: [{ url: postUrl, comments: false }] }, plain);
    expect(textOf(off)).toContain("replies were not requested");
    const bad = await tools.call("WebFetch", { url: postUrl, comments: "yes" }, plain);
    expect(bad.isError).toBe(true);
    expect(reads).toBe(2);
  });

  test("what's this? Follow the X post's last link, then fetch the shop's main picture", async () => {
    const url = "https://x.com/u/status/20";
    const embed = `https://publish.x.com/oembed?url=${encodeURIComponent(url)}`;
    const shop = "https://shop.example/items/42";
    const photo = "https://shop.example/products/kite.svg?w=800&h=600";
    const kite = '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><path fill="green" d="M50 0L100 40L50 95L0 40Z"/></svg>';
    let read = "";
    const { tools, calls } = fake({
      [embed]: () => Response.json({ html: '<blockquote><p><a href="https://x.com/maker">@maker</a> New today! <a href="https://t.co/abc">shop.example/items/42</a></p></blockquote>' }),
      "https://t.co/abc": () => new Response(null, { status: 302, headers: { location: shop } }),
      [shop]: () => html(`<meta property="og:title" content="Swallow kite">
        <meta name="twitter:image" content="/small.png">
        <meta content='../products/kite.svg?w=800&amp;h=600' property='og:image'>`, "<p>Handmade in spring.</p>"),
      [photo]: () => ok(kite, "image/svg+xml"),
    }, undefined, { complete: async req => {
      read = req.messages.map(m => m.content).join("\n");
      return { text: "The text shows no pictures.", model: "fake/reader" };
    } });
    const post = await tools.call("WebFetch", { url, prompt: "What's this?" }, plain);
    for (const result of [read, docText(post), textOf(post)]) {
      expect(result).toContain("Post attachments: unknown (X supplied no media details).");
      expect(result).toContain(`Linked page: ${shop}`);
    }
    expect(textOf(post)).toContain("Reader's answer:\nThe text shows no pictures.");
    const link = /^Linked page: (.+)$/m.exec(textOf(post))?.[1];
    expect(link).toBe(shop);
    expect(calls.map(c => c.url)).toEqual([embed, "https://t.co/abc", detailsUrl]);
    const page = await tools.call("WebFetch", { url: link }, plain);
    expect(textOf(page)).toContain("Swallow kite");
    expect(docText(page)).toContain("Handmade in spring.");
    expect(textOf(page).match(/^Main image: .+$/gm)).toEqual([`Main image: ${photo}`]);
    expect(calls.map(c => c.url)).toEqual([embed, "https://t.co/abc", detailsUrl, shop]);
    const image = await tools.call("WebFetch", { url: /^Main image: (.+)$/m.exec(textOf(page))![1] }, plain);
    expect(readFileSync(pathOf(links(image)[0]!), "utf8")).toBe(kite);
  });

  test("a card picture in X's public answer is separate from the post's own media", async () => {
    const url = "https://x.com/u/status/20";
    const embed = `https://publish.x.com/oembed?url=${encodeURIComponent(url)}`;
    const image = "https://pbs.twimg.com/card_img/42/kite.jpg";
    const { tools, calls } = fake({
      [embed]: () => Response.json({ html: `<blockquote><p><a href="https://shop.example/42"><img src="${image}">Kite</a></p></blockquote>` }),
    });
    const post = await tools.call("WebFetch", { url }, plain);
    for (const result of [docText(post), textOf(post)]) {
      expect(result).toContain("Post attachments: unknown");
      expect(result).toContain(`Link preview image: ${image}`);
      expect(result).toContain("Linked page: https://shop.example/42");
    }
    expect(calls.map(c => c.url)).toEqual([embed, detailsUrl]);
  });

  test("X's media details give counts even when video saving is off", async () => {
    const url = "https://x.com/u/status/20";
    const { tools } = fake({
      [`https://publish.x.com/oembed?url=${encodeURIComponent(url)}`]: () => Response.json({ html: "<blockquote><p>pic.twitter.com/example</p></blockquote>" }),
      "https://cdn.syndication.twimg.com/tweet-result?id=20&lang=en": () => Response.json({
        id_str: "20", mediaDetails: [{ type: "photo", media_url_https: "https://pbs.twimg.com/media/example.jpg" }, { type: "video" }],
        card: { binding_values: { summary_photo_image_original: { image_value: { url: "https://pbs.twimg.com/card_img/42/kite.jpg" } } } },
      }),
    });
    const post = await tools.call("WebFetch", { url, video: false }, plain);
    for (const result of [docText(post), textOf(post)]) {
      expect(result).toContain("Post attachments: 1 picture, 1 video.");
      expect(result).toContain("Link preview image: https://pbs.twimg.com/card_img/42/kite.jpg");
    }
  });

  test("X withholds the pictures or the entire post, neither means no attachments", async () => {
    const url = "https://x.com/u/status/20";
    const embed = `https://publish.x.com/oembed?url=${encodeURIComponent(url)}`;
    const partial = fake({ [embed]: () => Response.json({ html: "<blockquote><p>pic.twitter.com/example</p></blockquote>" }) });
    const post = await partial.tools.call("WebFetch", { url }, plain);
    for (const result of [docText(post), textOf(post)]) expect(result).toContain("pictures without public addresses. Total unknown");
    const missing = fake({ [embed]: () => new Response(null, { status: 404 }) });
    const failure = await missing.tools.call("WebFetch", { url }, plain);
    expect(failure.isError).toBe(true);
    expect(textOf(failure)).toContain("X does not show this post");
    expect(docLink(failure)).toBeUndefined();
  });

  test("only a usable public image is named, with Twitter as the fallback", async () => {
    const url = "https://shop.example/item";
    const { tools, calls } = fake({
      [url]: () => html(`<!-- <meta property="og:image" content="/comment.jpg"> -->
        <meta property="og:image" content="data:image/png,none">
        <meta property="og:image" content="https://127.0.0.1/local.jpg">
        <meta property="og:image" content="//blocked.example/a.png">
        <META NAME="twitter:image" CONTENT="//images.example/b.jpg">`),
      [url + "/plain"]: () => html('<meta property="og:image" content=" ">'),
    }, undefined, { blockedDomains: () => ["blocked.example"] });
    const page = await tools.call("WebFetch", { url, video: false }, plain);
    expect(textOf(page).match(/^Main image: .+$/gm)).toEqual(["Main image: https://images.example/b.jpg"]);
    expect(textOf(await tools.call("WebFetch", { url: url + "/plain" }, plain))).not.toContain("Main image:");
    expect(calls).toHaveLength(2);
  });

  test("X photo metadata to the post document and then an image file", async () => {
    const url = "https://x.com/u/status/20";
    const photo = "https://pbs.twimg.com/media/example.jpg";
    const { tools } = fake({
      [`https://publish.x.com/oembed?url=${encodeURIComponent(url)}`]: () => Response.json({ html: '<blockquote><p>Hello <a href="https://t.co/abc">pic.twitter.com/abc</a></p></blockquote>' }),
      "https://t.co/abc": () => new Response(null, { status: 302, headers: { location: url + "/photo/1" } }),
      [url]: () => html(`<meta property="og:image" content="${photo}">`),
      [photo]: () => ok(bytes(300), "image/jpeg"),
    });
    const post = await tools.call("WebFetch", { url }, plain);
    expect(docText(post)).toContain("Hello");
    expect(docText(post)).toContain(photo);
    for (const result of [docText(post), textOf(post)]) expect(result).toContain("X shows 1 picture. Total unknown.");
    expect(textOf(post)).not.toContain("Linked page:");
    expect(textOf(post)).toContain("1 image address");
    const image = await tools.call("WebFetch", { url: photo }, plain);
    expect(readFileSync(pathOf(links(image)[0]!)).length).toBe(300);
  });

  test("Channels document and guarded session requests accompany a full quality fallback", async () => {
    const { pointSignIn } = await import("../src/signin");
    const signIn = pointSignIn({
      entries: async () => [{ pluginId: "moss/sign-in", entryId: "browser", value: {} }] as never,
      call: async () => ({ jar: "yuanbao.tencent.com\tFALSE\t/\tTRUE\t0\tsession\tfictional\n", browser: "firefox" }) as never,
    }, async (url, init) => {
      if (!new Headers(init?.headers).has("cookie")) throw new Error("session required");
      if (url.endsWith("getuserinfo")) return Response.json({});
      if (url.endsWith("get_parse_result")) return Response.json({ data: { wx_export_id: "post", author: "Example", desc: "Here we go", create_time: 1704067200 } });
      return Response.json({ videoUrl: "https://finder.video.qq.com/video.mp4" });
    });
    const { tools, calls } = fake({ "https://finder.video.qq.com/video.mp4": () => ok(mp4(true), "video/mp4") }, undefined, { video: { signIn } });
    const post = await tools.call("WebFetch", { url: "https://weixin.qq.com/sph/abc", video: { maxHeight: 720, fps: 30 } }, plain);
    expect(textOf(post)).toContain("the full file was saved");
    expect(textOf(post)).toContain("size and frame-rate");
    expect(docText(post)).toContain("Author: Example");
    expect(docText(post)).toContain("Here we go");
    expect(docText(post)).toContain("Posted: 2024-01-01");
    expect(docText(post)).not.toContain("fictional");
    const doc = await tools.call("WebFetch", { url: "https://weixin.qq.com/sph/abc", video: false }, plain);
    for (const result of [textOf(post), docText(post), textOf(doc), docText(doc)]) {
      expect(result).toContain("WebFetch can’t read WeChat Channels comments");
      expect(result).not.toContain("No comments");
    }
    expect(docText(doc)).toContain("Author: Example");
    expect(links(doc)).toHaveLength(0);
    expect(calls.map(c => c.url)).toEqual(["https://finder.video.qq.com/video.mp4"]);
    expect(links(post)).toHaveLength(1);
  });

  test("Channels saves the offered version within both requested limits", async () => {
    const selected = "https://finder.video.qq.com/selected.mp4";
    const signIn: SignInSeam = {
      ...notAvailableYet("MOSS"),
      wechat: {
        hasConfigured: () => true, forget() {},
        acquire: async () => ({ ok: true, cred: { header: "session=fictional", origin: "wechat_cookie" } }),
        fetch: async url => url.endsWith("get_parse_result")
          ? Response.json({ data: { wx_export_id: "post", desc: "Choice" } })
          : Response.json({ variants: [
            { videoUrl: "https://finder.video.qq.com/tall.mp4", height: 1080, fps: 30 },
            { videoUrl: "https://finder.video.qq.com/fast.mp4", height: 720, fps: 60 },
            { videoUrl: selected, height: 720, fps: 30 },
          ] }),
      },
    };
    const { tools, calls } = fake({ [selected]: () => ok(mp4(true), "video/mp4") }, undefined, { video: { signIn } });
    const post = await tools.call("WebFetch", { url: "https://weixin.qq.com/sph/abc", video: { maxHeight: 720, fps: 30 } }, plain);
    expect(links(post)).toHaveLength(1);
    expect(calls.map(c => c.url)).toEqual([selected]);
    expect(textOf(post)).not.toContain("the full file was saved");
  });

  test("an X post is read from its public answer as a document, with its short link expanded", async () => {
    const oembed = `https://publish.x.com/oembed?url=${encodeURIComponent("https://x.com/u/status/20")}`;
    const htmlBody = `<blockquote class="twitter-tweet"><p lang="en">hello <a href="https://t.co/abc">world</a></p>&mdash; U Ser (@u) <a href="https://twitter.com/u/status/20">March 1, 2024</a></blockquote>`;
    const { tools, calls } = fake({
      [oembed]: () => new Response(JSON.stringify({ html: htmlBody, author_name: "U Ser" }), { headers: { "content-type": "application/json" } }),
      "https://t.co/abc": () => new Response("", { status: 302, headers: { location: "https://example.com/story" } }),
    });
    const r = await tools.call("WebFetch", { url: "https://x.com/u/status/20" }, plain);
    expect(r.isError).toBeUndefined();
    expect(textOf(r)).toContain("X post");
    expect(docText(r)).toContain("hello");
    expect(docText(r)).toContain("U Ser");
    expect(docText(r)).toContain("2024-03-01");
    expect(docText(r)).toContain("https://example.com/story");
    expect(textOf(r)).toContain("Linked page: https://example.com/story");
    expect(calls.map((c) => c.url)).toEqual([oembed, "https://t.co/abc", detailsUrl]);
  });

  test("an X post with a video goes to the video tools for its file (here: not installed, said once)", async () => {
    const oembed = `https://publish.x.com/oembed?url=${encodeURIComponent("https://x.com/u/status/20")}`;
    const htmlBody = `<blockquote class="twitter-tweet"><p lang="en">watch <a href="https://t.co/abc">this</a></p>&mdash; U Ser (@u) <a href="https://twitter.com/u/status/20">March 1, 2024</a></blockquote>`;
    const { tools } = fake({
      [oembed]: () => new Response(JSON.stringify({ html: htmlBody, author_name: "U Ser" }), { headers: { "content-type": "application/json" } }),
      "https://t.co/abc": () => new Response("", { status: 302, headers: { location: "https://x.com/u/status/20/video/1" } }),
    });
    const r = await tools.call("WebFetch", { url: "https://x.com/u/status/20" }, plain);
    expect(r.isError).toBeUndefined();
    expect(docText(r)).toContain("https://x.com/u/status/20/video/1");
    for (const result of [docText(r), textOf(r)]) expect(result).toContain("X shows 1 video. Total unknown.");
    expect(textOf(r)).toContain("aren't installed");
    expect(links(r)).toEqual([]);
  });

  test("a Reddit post without sign-in gives its title, author and community only", async () => {
    const R = "https://www.reddit.com/r/example/comments/abc123/a_title/";
    const oembed = `https://www.reddit.com/oembed?url=${encodeURIComponent(R)}`;
    const { tools } = fake({
      [oembed]: () => new Response(JSON.stringify({ title: "A title", author_name: "someone", html: `<a href="${R}">x</a>` }), { headers: { "content-type": "application/json" } }),
    });
    const r = await tools.call("WebFetch", { url: R }, plain);
    expect(r.isError).toBeUndefined();
    expect(textOf(r)).toContain("Reddit post");
    expect(docText(r)).toContain("# A title");
    expect(docText(r)).toContain("u/someone");
    expect(docText(r)).toContain("r/example");
    expect(docText(r)).toContain("only to a signed-in reader");
    for (const result of [docText(r), textOf(r)]) expect(result).toContain("Post attachments: unknown");
  });

  test("Reddit's gallery, video preview and text post have different attachment counts", async () => {
    const url = "https://www.reddit.com/r/example/comments/abc123/a_title/";
    const jsonUrl = "https://www.reddit.com/comments/abc123.json?raw_json=1&limit=100&depth=2";
    const signIn = { ...notAvailableYet("MOSS"), cookies: async () => { throw Error("not needed"); }, cookieFetch: async () => { throw Error("not needed"); } };
    for (const [data, expected] of [
      [{ is_gallery: true, media_metadata: { a: { e: "Image" }, b: { e: "Image" } } }, "2 pictures, 0 videos"],
      [{ is_video: true, preview: { images: [{ source: { url: "https://i.redd.it/thumb.jpg" } }] } }, "0 pictures, 1 video"],
      [{ is_self: true, is_video: false, selftext: "Hello" }, "no pictures or videos"],
    ] as const) {
      const { tools } = fake({ [jsonUrl]: () => Response.json([{ data: { children: [{ data }] } }, { data: { children: [] } }]) }, undefined, { video: { signIn } });
      const post = await tools.call("WebFetch", { url }, plain);
      for (const result of [docText(post), textOf(post)]) expect(result).toContain(`Post attachments: ${expected}.`);
    }
  });

  test("a Bluesky reply picture and a video thumbnail are not attached pictures of the post", async () => {
    const api = `https://public.api.bsky.app/xrpc/app.bsky.feed.getPostThread?uri=${encodeURIComponent("at://u.bsky.social/app.bsky.feed.post/3lxyz")}&depth=2&parentHeight=1`;
    const reply = { $type: "app.bsky.feed.defs#threadViewPost", post: { embed: { $type: "app.bsky.embed.images#view", images: [{ fullsize: "https://cdn.bsky.app/reply.jpg" }] } } };
    for (const [embed, expected] of [
      [undefined, "no pictures or videos"],
      [{ $type: "app.bsky.embed.video#view", playlist: "https://video.example/a.m3u8", thumbnail: "https://cdn.bsky.app/thumb.jpg" }, "0 pictures, 1 video"],
      [{ $type: "unknown" }, "unknown (no attachment details)"],
    ] as const) {
      const { tools } = fake({ [api]: () => Response.json({ thread: { post: { record: { text: "hello" }, embed }, replies: [reply] } }) });
      const post = await tools.call("WebFetch", { url: "https://bsky.app/profile/u.bsky.social/post/3lxyz", video: false }, plain);
      expect(docText(post)).toContain("https://cdn.bsky.app/reply.jpg");
      for (const result of [docText(post), textOf(post)]) expect(result).toContain(`Post attachments: ${expected}.`);
    }
  });

  test("a Bluesky post gives its text, images as addresses and its replies", async () => {
    const api = `https://public.api.bsky.app/xrpc/app.bsky.feed.getPostThread?uri=${encodeURIComponent("at://u.bsky.social/app.bsky.feed.post/3lxyz")}&depth=2&parentHeight=1`;
    const body = {
      thread: {
        $type: "app.bsky.feed.defs#threadViewPost",
        post: {
          uri: "at://u.bsky.social/app.bsky.feed.post/3lxyz", likeCount: 2, replyCount: 1, repostCount: 0, quoteCount: 0,
          author: { handle: "u.bsky.social", displayName: "U Ser" },
          record: { $type: "app.bsky.feed.post", text: "hello bluesky", createdAt: "2026-01-02T03:04:05.000Z" },
          embed: { $type: "app.bsky.embed.images#view", images: [{ fullsize: "https://cdn.bsky.app/img/1.jpg", thumb: "https://cdn.bsky.app/img/1t.jpg", alt: "pic" }] },
        },
        replies: [{
          $type: "app.bsky.feed.defs#threadViewPost",
          post: {
            uri: "at://v.bsky.social/app.bsky.feed.post/9", likeCount: 1, replyCount: 0,
            author: { handle: "v.bsky.social", displayName: "Vee" },
            record: { $type: "app.bsky.feed.post", text: "a reply", createdAt: "2026-01-02T04:00:00.000Z" },
          },
        }],
      },
    };
    const { tools } = fake({ [api]: () => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } }) });
    const r = await tools.call("WebFetch", { url: "https://bsky.app/profile/u.bsky.social/post/3lxyz" }, plain);
    expect(r.isError).toBeUndefined();
    expect(textOf(r)).toContain("Bluesky post");
    for (const result of [docText(r), textOf(r)]) expect(result).toContain("Post attachments: 1 picture, 0 videos.");
    expect(textOf(r)).toContain("1 image address");
    expect(docText(r)).toContain("hello bluesky");
    expect(docText(r)).toContain("https://cdn.bsky.app/img/1.jpg");
    expect(docText(r)).toContain("a reply");
  });

  test("a Reddit post Reddit refuses without sign-in is retried once with the person's cookies and read whole", async () => {
    const LISTING = [
      { kind: "Listing", data: { children: [{ kind: "t3", data: {
        title: "A title", author: "someone", subreddit: "example", permalink: "/r/example/comments/abc123/a_title/",
        score: 42, num_comments: 3, created_utc: 1709251200, selftext: "the body text", is_video: false,
        preview: { images: [{ source: { url: "https://i.redd.it/pic.jpg" } }] }, media_metadata: {},
      } }] } },
      { kind: "Listing", data: { children: [{ kind: "t1", data: {
        author: "commenter", body: "a comment", created_utc: 1709254800, score: 5,
        replies: { data: { children: [{ kind: "t1", data: { author: "replier", body: "a reply", created_utc: 1709258400, score: 2, replies: "" } }] } },
      } }] } },
    ];
    const asked: { url: string; what?: string }[] = [];
    const cookieSeen: (string | null)[] = [];
    const seam: SignInSeam = {
      ...notAvailableYet("MOSS"),
      cookies: async (url, what) => {
        asked.push({ url, ...(what === undefined ? {} : { what }) });
        return { kind: "jar", jar: `# Netscape HTTP Cookie File\n.reddit.com\tTRUE\t/\tFALSE\t0\tsession\tPROBE_SESSION\n.other.example\tTRUE\t/\tFALSE\t0\ts\tPROBE_OTHER\n` };
      },
    };
    const cookieFetch: CookieFetch = async (_url, init) => {
      cookieSeen.push(new Headers(init?.headers).get("cookie"));
      return new Response(JSON.stringify(LISTING), { headers: { "content-type": "application/json" } });
    };
    const jsonUrl = "https://www.reddit.com/comments/abc123.json?raw_json=1&limit=100&depth=2";
    const { tools, calls } = fake({ [jsonUrl]: () => new Response("blocked", { status: 403 }) }, undefined, { video: { signIn: { ...seam, cookieFetch } } });
    const r = await tools.call("WebFetch", { url: "https://www.reddit.com/r/example/comments/abc123/a_title/" }, plain);
    expect(r.isError).toBeUndefined();
    expect(asked).toEqual([{ url: "https://www.reddit.com/r/example/comments/abc123/a_title/", what: "post" }]);
    expect(cookieSeen).toHaveLength(1);
    expect(cookieSeen[0]).toContain("session=PROBE_SESSION");
    expect(cookieSeen[0]).not.toContain("PROBE_OTHER");
    expect(calls.map((c) => c.url)).toEqual([jsonUrl]);
    expect(textOf(r)).toContain("Reddit post");
    expect(textOf(r)).toContain("read with the person's reddit.com cookies");
    expect(docText(r)).toContain("# A title");
    expect(docText(r)).toContain("the body text");
    expect(docText(r)).toContain("![Picture 1](https://i.redd.it/pic.jpg)");
    expect(docText(r)).toContain("a comment");
    expect(docText(r)).toContain("a reply");
    expect(docText(r)).not.toContain("PROBE_SESSION");
  });

  test("a prompt is answered by the reader over the document, the file still named; model overrides the reader", async () => {
    const asked: { content: string; model?: string }[] = [];
    const complete = async (req: { messages: { content: string }[]; model?: string }) => {
      asked.push({ content: req.messages.map((m) => m.content).join("\n"), ...(req.model === undefined ? {} : { model: req.model }) });
      return { text: "reader says hi", model: req.model ?? "fake/light-1" };
    };
    const { tools } = fake({ "https://post.example/p/1": () => html("", "<p>the whole post text</p>") }, undefined, { complete });
    const r = await tools.call("WebFetch", { url: "https://post.example/p/1", prompt: "summarize it" }, plain);
    expect(r.isError).toBeUndefined();
    expect(textOf(r)).toContain("saved as a document file");
    expect(textOf(r)).toContain("reader says hi");
    expect(asked).toHaveLength(1);
    expect(asked[0]!.content).toContain("the whole post text");
    expect(asked[0]!.content).toContain("summarize it");
    expect(asked[0]!.model).toBeUndefined();
    const r2 = await tools.call("WebFetch", { urls: [{ url: "https://post.example/p/1", prompt: "again" }], model: "other/small-1" }, plain);
    expect(textOf(r2)).toContain("reader says hi");
    expect(asked[1]!.model).toBe("other/small-1");
  });

  test("a reader that fails (or answers nothing) gives the paths and one line, never an error for the call", async () => {
    const table = { "https://post.example/p/1": () => html("", "<p>the whole post text</p>") };
    const throwing = fake(table, undefined, { complete: async () => { throw new Error("no reader here"); } });
    const r = await throwing.tools.call("WebFetch", { url: "https://post.example/p/1", prompt: "summarize" }, plain);
    expect(r.isError).toBeUndefined();
    expect(textOf(r)).toContain("saved as a document file");
    expect(textOf(r)).toContain("No reader answer. Read the saved file.");
    expect(docLink(r)).toBeDefined();
    const empty = fake(table, undefined, { complete: async () => ({ text: "  ", model: "fake/light-1" }) });
    const r2 = await empty.tools.call("WebFetch", { url: "https://post.example/p/1", prompt: "summarize" }, plain);
    expect(r2.isError).toBeUndefined();
    expect(textOf(r2)).toContain("No reader answer. Read the saved file.");
  });

  for (const shared of [false, true]) {
    test(`individual questions stay with their own addresses (shared question: ${shared})`, async () => {
      const asked: string[] = [];
      const urls = ["https://a.example/", "https://b.example/", "https://c.example/"];
      const { tools } = fake(Object.fromEntries(urls.map((url, i) => [url, () => html("<title>Page</title>", `<p>body number ${i}</p>`)])), undefined, {
        complete: async (req) => {
          asked.push(req.messages.map(m => m.content).join("\n"));
          return { text: `reply ${asked.length}`, model: "fake/light-1" };
        },
      });
      const result = await tools.call("WebFetch", {
        urls: [{ url: urls[0], prompt: "first question" }, { url: urls[1] }, { url: urls[2], prompt: "last question" }],
        ...(shared ? { prompt: "compare pages" } : {}),
      }, plain);
      expect(asked).toHaveLength(shared ? 3 : 2);
      expect(result.content.filter(c => c.type === "resource_link")).toHaveLength(3);
      for (const [i, index] of [0, 2].entries()) {
        expect(asked[i]).toContain(i ? "last question" : "first question");
        expect(asked[i]).toContain(`body number ${index}`);
        expect(asked[i]).not.toContain("body number 1");
        expect(asked[i]).not.toContain(`body number ${2 - index}`);
        expect(textOf(result)).toContain(`Answer for ${urls[index]}\nreply ${i + 1}`);
      }
      if (shared) {
        expect(asked[2]).toContain("compare pages");
        for (const i of [0, 1, 2]) expect(asked[2]).toContain(`body number ${i}`);
        expect(textOf(result)).toContain("Shared answer\nreply 3");
      }
    });
  }

  test("several addresses with a top-level prompt get one answer over all their documents", async () => {
    const asked: string[] = [];
    const complete = async (req: { messages: { content: string }[] }) => {
      const content = req.messages.map((m) => m.content).join("\n");
      asked.push(content);
      return { text: "both answered", model: "fake/light-1" };
    };
    const { tools } = fake({
      "https://a.example/": () => html("<title>A</title>", "<p>alpha body</p>"),
      "https://b.example/": () => html("<title>B</title>", "<p>beta body</p>"),
    }, undefined, { complete });
    const r = await tools.call("WebFetch", { urls: [{ url: "https://a.example/" }, { url: "https://b.example/" }], prompt: "compare them" }, plain);
    expect(r.isError).toBeUndefined();
    expect(textOf(r)).toContain("both answered");
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain("alpha body");
    expect(asked[0]).toContain("beta body");
    expect(asked[0]).toContain("Document 1 of 2");
    expect(asked[0]).toContain("compare them");
  });
});
