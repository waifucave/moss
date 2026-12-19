// WebFetch's media: addresses and pages saved as files through a fake core fetch, in a temp folder of the test's own.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { fileDuration, IMAGE_MAX_BYTES, videoCapBytes, videoLimitBytes, WEB_FETCH_TOTAL_MS } from "@waifucave/clover-web/media";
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
const links = (r: ToolResult) => r.content.filter((c): c is ResourceLinkItem => c.type === "resource_link");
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

  test("media none says what it is and saves nothing", async () => {
    const { tools, calls } = fake({ "https://v.example/clip.mp4": () => ok(mp4(true), "video/mp4", { "content-length": "5300" }) });
    const r = await tools.call("WebFetch", { url: "https://v.example/clip.mp4", media: "none" }, plain);
    expect(links(r)).toHaveLength(0);
    expect(files()).toEqual([]);
    expect(calls).toHaveLength(1);
    expect(textOf(r)).toContain("a video (video/mp4, 5.2 KB)");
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
    expect(textOf(r)).toContain(`${WEB_FETCH_TOTAL_MS / 60_000}-minute limit`);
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

describe("WebFetch on a page with media", () => {
  const VID = "https://cdn.example/v/post.mp4";
  test("a page with og:video saves the video and keeps the page's text", async () => {
    const { tools, calls } = fake({
      "https://post.example/p/1": () => html(`<meta property="og:video" content="${VID}"><meta property="og:video:type" content="video/mp4">`),
      [VID]: () => ok(mp4(false), "video/mp4"),
    });
    const r = await tools.call("WebFetch", { url: "https://post.example/p/1" }, plain);
    expect(textOf(r)).toContain("<page>");
    expect(textOf(r)).toContain("the post");
    expect(textOf(r)).toContain("Media the page declares, saved as files");
    expect(textOf(r)).toContain("video, video/mp4");
    expect(links(r)).toHaveLength(1);
    expect(calls.find((c) => c.url === VID)?.download).toBe(true);
  });

  test("a page with og:image saves up to 4 images", async () => {
    const tags = [1, 2, 3, 4, 5, 6].map((n) => `<meta property="og:image" content="https://cdn.example/i${n}.jpg">`).join("");
    const table: Record<string, () => Response> = { "https://post.example/p/2": () => html(tags) };
    for (let n = 1; n <= 6; n++) table[`https://cdn.example/i${n}.jpg`] = () => ok(bytes(50 + n), "image/jpeg");
    const { tools } = fake(table);
    const r = await tools.call("WebFetch", { url: "https://post.example/p/2" }, plain);
    expect(links(r)).toHaveLength(4);
    expect(files()).toHaveLength(4);
  });

  test("JSON-LD media and twitter:image are found, and a repeated address is saved once", async () => {
    const ld = JSON.stringify({ "@graph": [{ "@type": "VideoObject", contentUrl: "/m/a.webm", encodingFormat: "video/webm" }, { "@type": "NewsArticle", image: ["/m/x.png", { url: "/m/y.png" }] }] });
    const { tools } = fake({
      "https://post.example/p/3": () => html(`<meta name="twitter:image" content="/m/x.png"><script type="application/ld+json">${ld}</script>`),
      "https://post.example/m/a.webm": () => ok(webm(), "video/webm"),
      "https://post.example/m/x.png": () => ok(bytes(9), "image/png"),
      "https://post.example/m/y.png": () => ok(bytes(9), "image/png"),
    });
    const r = await tools.call("WebFetch", { url: "https://post.example/p/3" }, plain);
    expect(links(r)).toHaveLength(3);
    expect(textOf(r)).toContain("0:13 long");
  });

  test("media none saves nothing and lists the addresses", async () => {
    const { tools, calls } = fake({ "https://post.example/p/4": () => html(`<meta property="og:video" content="${VID}"><meta property="og:image" content="https://cdn.example/a.jpg">`) });
    const r = await tools.call("WebFetch", { url: "https://post.example/p/4", media: "none" }, plain);
    expect(links(r)).toHaveLength(0);
    expect(textOf(r)).toContain(`video: ${VID}`);
    expect(textOf(r)).toContain("image: https://cdn.example/a.jpg");
    expect(calls).toHaveLength(1);
    expect(files()).toEqual([]);
  });

  test("a blocked media domain is refused and the page still reads", async () => {
    const { tools, calls } = fake(
      { "https://post.example/p/5": () => html(`<meta property="og:image" content="https://evil.example/a.jpg">`) },
      undefined,
      { blockedDomains: () => ["evil.example"] },
    );
    const r = await tools.call("WebFetch", { url: "https://post.example/p/5" }, plain);
    expect(r.isError).toBeUndefined();
    expect(textOf(r)).toContain("the post");
    expect(textOf(r)).toContain("https://evil.example/a.jpg was not saved: it is on the list of domains MOSS never fetches (evil.example)");
    expect(calls.some((c) => c.url.includes("evil.example"))).toBe(false);
  });

  test("an og:video that is an embed page is not downloaded", async () => {
    const { tools, calls } = fake({
      "https://post.example/p/6": () => html(`<meta property="og:video" content="https://player.example/embed/1"><meta property="og:video:type" content="text/html">`),
    });
    const r = await tools.call("WebFetch", { url: "https://post.example/p/6" }, plain);
    expect(calls.some((c) => c.url.includes("player.example"))).toBe(false);
    expect(textOf(r)).toContain("a player page");
    expect(textOf(r)).toContain("Media: none found");
  });

  test("an og:video with no type that answers with a page is not saved, and says why", async () => {
    const { tools } = fake({
      "https://post.example/p/7": () => html(`<meta property="og:video" content="https://player.example/e/2">`),
      "https://player.example/e/2": () => ok("<html></html>", "text/html"),
    });
    const r = await tools.call("WebFetch", { url: "https://post.example/p/7" }, plain);
    expect(textOf(r)).toContain("was not saved: is text/html, not a video file");
    expect(links(r)).toHaveLength(0);
    expect(files()).toEqual([]);
  });

  test("a page with no media says none was found, and (with no video tools in this build) nothing else", async () => {
    const { tools } = fake({ "https://plain.example/": () => html("") });
    const r = await tools.call("WebFetch", { url: "https://plain.example/" }, plain);
    expect(textOf(r)).toContain("Media: none found");
    expect(textOf(r)).not.toContain("aren't installed");
  });

  test("media all also saves what main holds, the largest srcset entry, up to 10 images", async () => {
    const imgs = Array.from({ length: 12 }, (_, n) => `<img src="/s${n}.jpg" srcset="/s${n}-small.jpg 320w, /s${n}-big.jpg 1280w">`).join("");
    const table: Record<string, () => Response> = { "https://post.example/p/8": () => html(`<meta property="og:image" content="/og.jpg">`, `<main><video src="/v.mp4"></video>${imgs}</main>`) };
    table["https://post.example/og.jpg"] = () => ok(bytes(4), "image/jpeg");
    table["https://post.example/v.mp4"] = () => ok(mp4(true), "video/mp4");
    for (let n = 0; n < 12; n++) table[`https://post.example/s${n}-big.jpg`] = () => ok(bytes(4), "image/jpeg");
    const { tools, calls } = fake(table);
    const auto = await tools.call("WebFetch", { url: "https://post.example/p/8" }, plain);
    expect(links(auto)).toHaveLength(1);
    const all = await tools.call("WebFetch", { url: "https://post.example/p/8", media: "all" }, plain);
    expect(links(all)).toHaveLength(11);
    expect(calls.some((c) => c.url.endsWith("-small.jpg"))).toBe(false);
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
