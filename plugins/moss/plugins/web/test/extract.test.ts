// WebFetch's video half against a fake yt-dlp: the arguments it is given, the size check between the two runs, what
// falls back to the page path, and what is never started. No network; the helper programs are test scripts.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { ResourceLinkItem } from "@waifucave/clover-web/media";
import { helperPaths, programs, setProgramsForTest, stagedPrograms, ytDlpStaged, type Programs } from "../src/programs";
import { KNOWN_VIDEO_HOSTS, isKnownVideoHost, isWeChatHost, pageShowsVideo } from "@waifucave/clover-web/media";
import { NOT_AVAILABLE_YET, type SignInSeam } from "@waifucave/clover-web/media";
import { JobManager } from "@waifucave/clover-web/media";
import { webTools, type CoreFetch, type ToolResult } from "../src/tools";
import { makeFake, type Fake, type FakeConfig } from "./fake-ytdlp";

const noSearch = { search: async () => ({ ok: true as const, results: [], tier: "anonymous" as const, tool: "web_search_exa", rawText: "", truncated: false }), close: async () => {} };
const plain = new AbortController().signal;
const MiB = 1024 * 1024;
const GiB = 1024 ** 3;

let root: string; // the test's own folder
let tmp: string; // the plugin's temp folder
let fake: Fake;
let jobs: JobManager;
beforeEach(() => {
  jobs = new JobManager({ pollMs: 20, log: () => {} });
  root = mkdtempSync(join(tmpdir(), "web-extract-test-"));
  tmp = join(root, "tmp");
  mkdirSync(tmp, { recursive: true });
});
afterEach(async () => {
  await jobs.close();
  setProgramsForTest(undefined);
  rmSync(root, { recursive: true, force: true });
});

/** The video options a test hands in: the fake script, run through Bun, reading its config from its environment. */
const vopts = (env: NodeJS.ProcessEnv = {}, more: { signIn?: SignInSeam } = {}) => ({ programs: progs, env: { FAKE_YTDLP_CFG: join(root, "fake", "fake-ytdlp.json"), FAKE_YTDLP_LOG: join(root, "fake", "fake-ytdlp.log"), ...env }, interpreter: process.execPath, jobs, ...more });
const progs = (): Programs => ({ ytDlp: fake.exe, jsRuntime: { kind: "deno", path: "/staged/deno" }, ffmpegDir: "/staged/ffmpeg" });
const info = (over: Record<string, unknown> = {}) => ({
  _type: "video", id: "abc123", title: "A video", uploader: "Someone", extractor_key: "Youtube", duration: 125, width: 3840, height: 2160, fps: 60, ext: "webm",
  requested_formats: [{ filesize: 100 * MiB }, { filesize: 5 * MiB }], ...over,
});

const ok = (body: string, type = "text/html") => new Response(body, { headers: { "content-type": type } });
const page = (body: string, head = "") => ok(`<html><head><title>Post</title>${head}</head><body>${body}</body></html>`);
function host(table: Record<string, () => Response> = {}, more: Partial<Parameters<typeof webTools>[0]> = {}, withPrograms = true) {
  const fetched: string[] = [];
  const fetch: CoreFetch = async (url) => {
    fetched.push(url);
    const make = table[url];
    return make === undefined ? new Response("nope", { status: 404, statusText: "Not Found" }) : make();
  };
  const t = webTools({
    fetch, search: noSearch, tmpDir: () => tmp, freeBytes: async () => 100 * GiB,
    video: withPrograms ? vopts() : { programs: () => undefined, env: {} },
    ...more,
  });
  return { t, fetched };
}
function tools(cfg: FakeConfig, table: Record<string, () => Response> = {}, more: Partial<Parameters<typeof webTools>[0]> = {}, withPrograms = true) {
  fake = makeFake(join(root, "fake"), cfg);
  return host(table, more, withPrograms);
}
const textOf = (r: ToolResult) => r.content.filter((c) => c.type === "text").map((c) => c.text ?? "").join("\n");
/** The saved media files (the document link is `docLink`'s). */
const links = (r: ToolResult) => r.content.filter((c): c is ResourceLinkItem => c.type === "resource_link" && !c.name.endsWith(".md"));
const docLink = (r: ToolResult) => r.content.find((c): c is ResourceLinkItem => c.type === "resource_link" && c.name.endsWith(".md"));
const docText = (r: ToolResult) => readFileSync(fileURLToPath(docLink(r)!.uri), "utf8");
const flag = (args: string[], name: string) => args[args.indexOf(name) + 1];
const YT = "https://www.youtube.com/watch?v=abc123";

describe("the helper seam", () => {
  test("programs() answers what is staged under the tree's top, undefined unless every helper is there, and a test seam gives it paths", () => {
    const { files } = helperPaths("/p", "linux");
    expect(stagedPrograms("/p", "linux", () => false)).toBeUndefined();
    expect(stagedPrograms("/p", "linux", (f) => files.includes(f) && f !== join("/p", "bin", "ffmpeg", "ffprobe"))).toBeUndefined();
    expect(stagedPrograms("/p", "linux", (f) => files.includes(f))).toEqual({ ytDlp: join("/p", "bin", "yt-dlp", "yt-dlp"), jsRuntime: { kind: "deno", path: join("/p", "bin", "deno", "deno") }, ffmpegDir: join("/p", "bin", "ffmpeg") });
    const p: Programs = { ytDlp: "/x/yt-dlp", jsRuntime: { kind: "deno", path: "/x/deno" }, ffmpegDir: "/x" };
    setProgramsForTest(p);
    expect(programs()).toEqual(p);
    setProgramsForTest(undefined);
    expect(programs()).toEqual(stagedPrograms(resolve(import.meta.dir, "..", "..", "..")));
  });

  test("the staged layout, per platform: where each helper is looked for", () => {
    const at = (platform: NodeJS.Platform) => { const { files, ...p } = helperPaths("/p", platform); return { p, files }; };
    const b = (...parts: string[]) => join("/p", "bin", ...parts);
    // Each helper in a folder of its own at the tree's top (the sign-in child's `staged:` check covers that folder).
    const mac = at("darwin");
    expect(mac.p).toEqual({ ytDlp: b("yt-dlp", "yt-dlp_macos"), jsRuntime: { kind: "deno", path: b("deno", "deno") }, ffmpegDir: b("ffmpeg") });
    expect(mac.files).toEqual([b("yt-dlp", "yt-dlp_macos"), b("deno", "deno"), b("ffmpeg", "ffmpeg"), b("ffmpeg", "ffprobe")]);
    const linux = at("linux");
    expect(linux.p).toEqual({ ytDlp: b("yt-dlp", "yt-dlp"), jsRuntime: { kind: "deno", path: b("deno", "deno") }, ffmpegDir: b("ffmpeg") });
    expect(linux.files).toEqual([b("yt-dlp", "yt-dlp"), b("deno", "deno"), b("ffmpeg", "ffmpeg"), b("ffmpeg", "ffprobe")]);
    const win = at("win32");
    expect(win.p).toEqual({ ytDlp: b("yt-dlp", "yt-dlp.exe"), jsRuntime: { kind: "deno", path: b("deno", "deno.exe") }, ffmpegDir: b("ffmpeg") });
    expect(win.files).toEqual([b("yt-dlp", "yt-dlp.exe"), b("deno", "deno.exe"), b("ffmpeg", "ffmpeg.exe"), b("ffmpeg", "ffprobe.exe")]);
    // The sign-in child names the same file, `staged:` and this path (signin.test.ts reads its manifest).
    expect(["darwin", "linux", "win32"].map((p) => ytDlpStaged(p as NodeJS.Platform))).toEqual(["bin/yt-dlp/yt-dlp_macos", "bin/yt-dlp/yt-dlp", "bin/yt-dlp/yt-dlp.exe"]);
  });

  test("the staged helpers are answered only when every one exists", () => {
    for (const platform of ["darwin", "linux", "win32"] as const) {
      const { files } = helperPaths("/p", platform);
      expect(stagedPrograms("/p", platform, (f) => files.includes(f))).toBeDefined();
      for (const missing of files) expect(stagedPrograms("/p", platform, (f) => f !== missing && files.includes(f))).toBeUndefined();
      expect(stagedPrograms("/p", platform, () => false)).toBeUndefined();
    }
  });

  test("a tree staged as the installer stages it (all four programs on disk) is answered, so WebFetch's 'not installed' line does not show for it", async () => {
    const root = mkdtempSync(join(tmpdir(), "web-staged-tree-"));
    try {
      for (const f of helperPaths(root, process.platform).files) { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, "x"); }
      const found = stagedPrograms(root);
      expect(found).toBeDefined();
      const t = webTools({ fetch: async () => page("<p>just text</p>"), search: noSearch, tmpDir: () => tmp, freeBytes: async () => 100 * GiB, video: { programs: () => stagedPrograms(root), env: {} } });
      const r = await t.call("WebFetch", { url: "https://blog.example/post" }, plain);
      expect(textOf(r)).not.toContain("aren't installed");
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test("with no helpers a video address falls back to the page and says the tools aren't installed", async () => {
    const { t, fetched } = tools({}, { [YT]: () => page("<p>watch this</p>") }, {}, false);
    const r = await t.call("WebFetch", { url: YT }, plain);
    expect(r.isError).toBeUndefined();
    expect(docText(r)).toContain("watch this");
    expect(textOf(r)).toContain("The video tools aren't installed in this build yet");
    expect(fetched).toEqual([YT]);
    expect(fake.runs()).toEqual([]);
  });

  test("with nothing staged under the tree's top WebFetch's own lookup is also 'not installed'", async () => {
    // The default seam is `stagedPrograms(<the tree's top>)`; here it looks at a folder with no bin/, whatever a build staged where the tests run.
    const t = webTools({ fetch: async () => page("<video src='/v.mp4'></video>"), search: noSearch, tmpDir: () => tmp, freeBytes: async () => 100 * GiB, video: { programs: () => stagedPrograms(join(tmp, "no-tree")), env: {} } });
    const r = await t.call("WebFetch", { url: "https://blog.example/post" }, plain);
    expect(textOf(r)).toContain("The video tools aren't installed in this build yet");
  });
});

describe("a known video site", () => {
  test("is saved at the best quality by default: the full argument list of both runs", async () => {
    const { t, fetched } = tools({ info: info(), ext: "webm", fileBytes: 4096 });
    const r = await t.call("WebFetch", { url: YT }, plain);
    expect(r.isError).toBeUndefined();
    expect(fetched).toEqual([]); // the page was never read: yt-dlp took it
    const runs = fake.runs();
    expect(runs).toHaveLength(2);
    const [asked, took] = runs;
    for (const run of [asked!, took!]) {
      const a = run.args;
      expect(a).toContain("--ignore-config");
      expect(a).toContain("--no-playlist");
      expect(flag(a, "-I")).toBe("1");
      expect(flag(a, "--match-filters")).toBe("!is_live");
      expect(flag(a, "--js-runtimes")).toBe("deno:/staged/deno");
      expect(flag(a, "--ffmpeg-location")).toBe("/staged/ffmpeg");
      expect(flag(a, "--downloader")).toBe("native");
      expect(flag(a, "--socket-timeout")).toBe("30");
      expect(flag(a, "--retries")).toBe("3");
      expect(flag(a, "--fragment-retries")).toBe("3");
      expect(flag(a, "-N")).toBe("4");
      // the best, with yt-dlp's own default sort: no limit of any kind
      expect(flag(a, "-f")).toBe("bv*+ba/b");
      expect(a).not.toContain("-S");
      expect(a.join(" ")).not.toMatch(/res:|height<=|1080|720/);
      expect(flag(a, "--merge-output-format")).toBe("mp4/mkv");
      // remux only, and nothing signed in
      expect(a).not.toContain("-x");
      expect(a.join(" ")).not.toMatch(/--recode|--embed|--cookies|--proxy|--audio-format/);
      expect(a.slice(-2)).toEqual(["--", YT]);
      expect(run.deno).toBe(join(tmp, "extract-cache", "deno"));
      expect(run.xdg).toBe(join(tmp, "extract-cache", "xdg"));
    }
    expect(asked!.args).toContain("-J");
    expect(took!.args).not.toContain("-J");
    expect(took!.args).toContain("--no-simulate");
    expect(flag(took!.args, "--print")).toBe("after_move:filepath");
    // the answer: a file in the temp folder, described, with the work folder gone
    const [link] = links(r);
    expect(link).toBeDefined();
    const path = fileURLToPath(link!.uri);
    expect(dirname(path)).toBe(tmp);
    expect(statSync(path).size).toBe(4096);
    expect(readdirSync(tmp).filter((n) => n.startsWith("job-"))).toEqual([]);
    const text = textOf(r);
    expect(text).toContain("2160p 60 fps");
    expect(text).toContain("A video");
    expect(text).toContain("Someone");
    expect(text).toContain("2:05 long");
  });

  test("the optional fields, one by one", async () => {
    const sortOf = async (args: Record<string, unknown>) => {
      const { t } = tools({ info: info() });
      await t.call("WebFetch", { url: YT, video: args }, plain);
      const a = fake.runs()[0]!.args;
      return { sort: a.includes("-S") ? flag(a, "-S") : undefined, merge: flag(a, "--merge-output-format"), f: flag(a, "-f") };
    };
    expect(await sortOf({ maxHeight: 720 })).toEqual({ sort: "res:720", merge: "mp4/mkv", f: "bv*+ba/b" });
    expect(await sortOf({ fps: 30 })).toEqual({ sort: "fps:30", merge: "mp4/mkv", f: "bv*+ba/b" });
    expect(await sortOf({ maxHeight: 1080, fps: 30 })).toEqual({ sort: "res:1080,fps:30", merge: "mp4/mkv", f: "bv*+ba/b" });
  });

  test("a field that can't be read is refused before anything runs", async () => {
    const { t } = tools({ info: info() });
    for (const bad of [{ video: { maxHeight: 0 } }, { video: { maxHeight: "tall" } }, { video: { fps: -5 } }, { container: "avi" }, { video: { audioOnly: "yes" } }]) {
      const r = await t.call("WebFetch", { url: YT, ...bad }, plain);
      expect(r.isError).toBe(true);
    }
    expect(fake.runs()).toEqual([]);
  });

  test("audio only takes the best audio as it is: no conversion, no merge, its format named", async () => {
    const { t } = tools({ info: info({ requested_formats: [{ filesize: 3 * MiB }], height: null, width: null, fps: null }), ext: "m4a", fileBytes: 900 });
    const r = await t.call("WebFetch", { url: YT, video: { audioOnly: true, maxHeight: 360 } }, plain);
    const a = fake.runs()[1]!.args;
    expect(flag(a, "-f")).toBe("ba/b");
    expect(a).toContain("-x");
    expect(flag(a, "--audio-format")).toBe("best");
    expect(a).not.toContain("--merge-output-format");
    expect(a).not.toContain("-S");
    expect(a.join(" ")).not.toMatch(/mp3|--recode|--audio-quality/);
    const [link] = links(r);
    expect(link!.name.endsWith(".m4a")).toBe(true);
    expect(link!.mimeType).toBe("audio/mp4");
    expect(textOf(r)).toContain("audio/mp4");
  });

  test("a download that wouldn't fit is refused with its size and the free space, and nothing is downloaded", async () => {
    const { t } = tools({ info: info({ requested_formats: [{ filesize: 600 * MiB }, { filesize: 100 * MiB }] }) }, {}, { freeBytes: async () => 1 * GiB });
    const r = await t.call("WebFetch", { url: YT }, plain);
    const text = textOf(r);
    expect(text).toContain("needs 1.4 GB (its parts and the merged file); 1.0 GB free on the disk");
    expect(text).toContain("wasn't downloaded");
    expect(text).toContain("lower maxHeight");
    expect(links(r)).toHaveLength(0);
    expect(fake.runs()).toHaveLength(1); // only the `-J` run
    expect(readdirSync(tmp).filter((n) => n.startsWith("job-"))).toEqual([]);
  });

  test("what fits is not refused, whatever its quality: a 1.5 GB 4K file with room for it", async () => {
    const { t } = tools({ info: info({ requested_formats: [{ filesize: 1500 * MiB }, { filesize: 20 * MiB }] }), fileBytes: 1000 }, {}, { freeBytes: async () => 10 * GiB });
    const r = await t.call("WebFetch", { url: YT }, plain);
    expect(links(r)).toHaveLength(1);
    expect(fake.runs()).toHaveLength(2);
  });

  test("a video over 2 GiB is not refused for its size: there is no cap, and the quality is not lowered", async () => {
    const { t } = tools({ info: info({ requested_formats: [{ filesize: 3 * GiB }, { filesize: 10 * MiB }] }), fileBytes: 1000 }, {}, { freeBytes: async () => 100 * GiB });
    const r = await t.call("WebFetch", { url: YT }, plain);
    expect(links(r)).toHaveLength(1);
    expect(textOf(r)).not.toContain("more than");
    expect(fake.downloads()[0]!.args).not.toContain("-S");
  });

  test("the maxVideoMB setting is the person's own limit; unset holds nothing back", async () => {
    const big = info({ requested_formats: [{ filesize: 300 * MiB }] });
    const limited = tools({ info: big }, {}, { maxVideoMB: () => 100 });
    const r = await limited.t.call("WebFetch", { url: YT }, plain);
    expect(textOf(r)).toContain("over the 100.0 MB limit");
    expect(fake.runs()).toHaveLength(1);
    for (const unset of [undefined, 0]) {
      const open = tools({ info: big, fileBytes: 500 }, {}, { maxVideoMB: () => unset });
      const r2 = await open.t.call("WebFetch", { url: YT }, plain);
      expect(links(r2)).toHaveLength(1);
    }
  });

  test("a live stream is left out and said so", async () => {
    const { t } = tools({ infoSilentStderr: "[download] Live now does not pass filter (!is_live), skipping ..\n" }, { [YT]: () => page("<p>live</p>") });
    const r = await t.call("WebFetch", { url: YT }, plain);
    expect(textOf(r)).toContain("live stream");
    expect(links(r)).toHaveLength(0);
    expect(fake.runs()).toHaveLength(1);
  });

  test("a refusal that needs the person's sign-in is said plainly: no cookies are used, no second try", async () => {
    const { t } = tools({ infoExit: 1, infoStderr: "ERROR: [youtube] abc123: Sign in to confirm you're not a bot\n" }, { [YT]: () => page("<p>page</p>") });
    const r = await t.call("WebFetch", { url: YT }, plain);
    const text = textOf(r);
    expect(text).toContain("www.youtube.com needs the person's sign-in for this video");
    expect(text).toContain("can't use the person's sign-in for video sites yet");
    expect(text).toContain("page"); // the page path still answers
    const runs = fake.runs();
    expect(runs).toHaveLength(2);
    for (const run of runs) expect(run.args.join(" ")).not.toMatch(/cookies|browser/);
  });

  test("a sign-in seam that is not the default is the one asked for the refusal's words", async () => {
    const seam: SignInSeam = { ...NOT_AVAILABLE_YET, refusedText: (host) => `custom words for ${host}` };
    const { t } = tools({ infoExit: 1, infoStderr: "ERROR: Private video. Sign in\n" }, { [YT]: () => page("<p>x</p>") }, { video: vopts({}, { signIn: seam }) });
    const r = await t.call("WebFetch", { url: YT }, plain);
    expect(textOf(r)).toContain("custom words for www.youtube.com");
  });

  test("a removed video says so; DRM says so; a generic failure says what the tool said", async () => {
    for (const [stderr, words] of [["ERROR: Video unavailable\n", "isn't available"], ["ERROR: This video is DRM protected\n", "DRM-protected"], ["ERROR: HTTP Error 429: Too Many Requests\n", "usually temporary"], ["ERROR: weird breakage\n", "weird breakage"]] as const) {
      const { t } = tools({ infoExit: 1, infoStderr: stderr }, { [YT]: () => page("<p>x</p>") });
      const r = await t.call("WebFetch", { url: YT }, plain);
      expect(textOf(r)).toContain(words);
    }
  });

  test("Unsupported URL falls back to the page path with nothing said about it", async () => {
    const { t } = tools({ infoExit: 1, infoStderr: "ERROR: Unsupported URL: https://www.youtube.com/nothing\n" }, { "https://www.youtube.com/nothing": () => page("<p>just a page</p>") });
    const r = await t.call("WebFetch", { url: "https://www.youtube.com/nothing" }, plain);
    expect(docText(r)).toContain("just a page");
    expect(textOf(r)).not.toContain("No video was saved");
    expect(fake.runs()).toHaveLength(2);
  });

  test("the old media option gets the new-shape line and yt-dlp is not started", async () => {
    const { t } = tools({ info: info() }, { [YT]: () => page("<p>x</p>") });
    const r = await t.call("WebFetch", { url: YT, media: "none" }, plain);
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain("new shape");
    expect(fake.runs()).toEqual([]);
  });

  test("video: false on a video site saves its document only: one info run, nothing downloaded", async () => {
    const { t, fetched } = tools({ info: info({ description: "the description" }) });
    const r = await t.call("WebFetch", { url: YT, video: false }, plain);
    expect(r.isError).toBeUndefined();
    expect(fetched).toEqual([]);
    expect(fake.runs()).toHaveLength(1);
    expect(fake.runs()[0]!.args).toContain("-J");
    expect(fake.downloads()).toEqual([]);
    expect(links(r)).toEqual([]);
    expect(docText(r)).toContain("# A video");
    expect(docText(r)).toContain("the description");
    expect(textOf(r)).toContain("saved as a document file");
  });

  test("the proxy is passed on only when the environment has one", async () => {
    const withEnv = async (env: NodeJS.ProcessEnv) => {
      const { t } = tools({ info: info() }, {}, { video: vopts(env) });
      await t.call("WebFetch", { url: YT }, plain);
      return fake.runs().map((r) => (r.args.includes("--proxy") ? flag(r.args, "--proxy") : undefined));
    };
    expect(await withEnv({})).toEqual([undefined, undefined]);
    expect(await withEnv({ HTTPS_PROXY: "http://proxy.invalid:3128" })).toEqual(["http://proxy.invalid:3128", "http://proxy.invalid:3128"]);
    expect(await withEnv({ https_proxy: "http://lower.invalid:1" })).toEqual(["http://lower.invalid:1", "http://lower.invalid:1"]);
    expect(await withEnv({ HTTP_PROXY: "http://not-this.invalid:1" })).toEqual([undefined, undefined]);
  });

  test("a call that is cancelled leaves the download going: the tool is not tied to the call", async () => {
    const { t } = tools({ info: info(), hangMs: 60_000 });
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 300);
    const started = Date.now();
    const r = await t.call("WebFetch", { url: YT }, ac.signal);
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(textOf(r)).toBe("Cancelled.");
    expect(jobs.jobs.size).toBe(1);
    await jobs.close(); // stops the tool it started
    expect(fake.runs()).toHaveLength(1);
  });
});

describe("an X post with a video", () => {
  test("goes to the video tools on the post's own address, and the document keeps the video page link", async () => {
    const oembed = `https://publish.x.com/oembed?url=${encodeURIComponent("https://x.com/u/status/20")}`;
    const htmlBody = `<blockquote class="twitter-tweet"><p lang="en">watch <a href="https://t.co/abc">this</a></p>&mdash; U Ser (@u) <a href="https://twitter.com/u/status/20">March 1, 2024</a></blockquote>`;
    const { t } = tools({ info: info({ title: "X clip", extractor_key: "Twitter" }), fileBytes: 900 }, {
      [oembed]: () => new Response(JSON.stringify({ html: htmlBody, author_name: "U Ser" }), { headers: { "content-type": "application/json" } }),
      "https://t.co/abc": () => new Response("", { status: 302, headers: { location: "https://x.com/u/status/20/video/1" } }),
    });
    const r = await t.call("WebFetch", { url: "https://x.com/u/status/20" }, plain);
    expect(r.isError).toBeUndefined();
    expect(links(r)).toHaveLength(1);
    expect(textOf(r)).toContain("by the video tools from this post");
    expect(docText(r)).toContain("https://x.com/u/status/20/video/1");
    expect(fake.runs()).toHaveLength(2);
    expect(fake.runs()[0]!.args.at(-1)).toBe("https://x.com/u/status/20");
  });
});

describe("which addresses and pages the video tools are tried on", () => {
  test("the known list: each host and its sub-domains, nothing that only looks like one", () => {
    expect(KNOWN_VIDEO_HOSTS).toEqual(expect.arrayContaining(["youtube.com", "youtu.be", "tiktok.com", "instagram.com", "x.com", "twitter.com", "reddit.com", "v.redd.it", "vimeo.com", "twitch.tv", "dailymotion.com", "bsky.app", "streamable.com"]));
    for (const h of ["youtube.com", "www.youtube.com", "m.youtube.com", "youtu.be", "vm.tiktok.com", "x.com", "mobile.twitter.com", "old.reddit.com", "v.redd.it", "player.vimeo.com", "clips.twitch.tv", "www.dailymotion.com", "bsky.app", "streamable.com"]) expect(isKnownVideoHost(h)).toBe(true);
    for (const h of ["notyoutube.com", "youtube.com.evil.example", "fox.com", "mix.com", "example.org", "twitch.tv.example"]) expect(isKnownVideoHost(h)).toBe(false);
    expect(isWeChatHost("weixin.qq.com")).toBe(true);
    expect(isWeChatHost("channels.weixin.qq.com")).toBe(true);
    expect(isWeChatHost("qq.com")).toBe(false);
  });

  test("page hints: a <video>, a known iframe, an .m3u8 or .mpd address; an article shows none", () => {
    expect(pageShowsVideo("<p>text</p><video src='/a'></video>")).toBe(true);
    expect(pageShowsVideo("<iframe width=1 src=\"https://www.youtube.com/embed/x\"></iframe>")).toBe(true);
    expect(pageShowsVideo("<iframe src='https://player.vimeo.com/video/1'></iframe>")).toBe(true);
    expect(pageShowsVideo("<script>var u='https://c.example/a/master.m3u8?t=1'</script>")).toBe(true);
    expect(pageShowsVideo("<link href=\"/a/manifest.mpd\">")).toBe(true);
    expect(pageShowsVideo("<p>text</p>", true)).toBe(true);
    expect(pageShowsVideo("<iframe src='https://ads.example/frame'></iframe><p>about the m3u8 format</p><a href='/guide.html'>mpd guide</a>")).toBe(false);
    expect(pageShowsVideo("<html><body><article><h1>News</h1><p>Long article text.</p><img src='/x.jpg'></article></body></html>")).toBe(false);
  });

  test("a plain article never starts the tool", async () => {
    const { t } = tools({ info: info() }, { "https://news.example/a": () => page("<article><p>words</p><img src='/i.jpg'></article>") });
    const r = await t.call("WebFetch", { url: "https://news.example/a" }, plain);
    expect(docText(r)).toContain("words");
    expect(fake.runs()).toEqual([]);
  });

  test("a page that shows a video its tags didn't hand over goes to the generic extractor, on the page's address", async () => {
    const A = "https://blog.example/post";
    for (const hint of ["<video src='/clip'></video>", "<iframe src='https://www.youtube.com/embed/zz'></iframe>", "<script>load('https://cdn.example/s.m3u8')</script>"]) {
      const { t } = tools({ info: info({ extractor_key: "Generic", title: "Clip", uploader: null, height: 720, fps: 30 }), fileBytes: 600 }, { [A]: () => page(`<p>post</p>${hint}`) });
      const r = await t.call("WebFetch", { url: A }, plain);
      expect(links(r)).toHaveLength(1);
      expect(textOf(r)).toContain("by the video tools from this page");
      expect(docText(r)).toContain("post");
      expect(fake.runs()[0]!.args.at(-1)).toBe(A);
    }
  });

  test("a refused og:video is a hint too; the tool saying Unsupported URL leaves the page answer alone", async () => {
    const A = "https://blog.example/clip";
    const { t } = tools({ infoExit: 1, infoStderr: "ERROR: Unsupported URL: https://blog.example/clip\n" }, { [A]: () => page("<p>hi</p>", "<meta property=\"og:video\" content=\"http://127.0.0.1/v.mp4\">") });
    const r = await t.call("WebFetch", { url: A }, plain);
    expect(fake.runs()).toHaveLength(1);
    expect(docText(r)).toContain("hi");
    expect(textOf(r)).not.toContain("No video was saved");
    expect(r.isError).toBeUndefined();
  });

  test("a video the page's own tags gave goes to the generic extractor once, on the page's address, and is never fetched as a file", async () => {
    const A = "https://blog.example/own";
    const { t, fetched } = tools({ info: info(), fileBytes: 900 }, {
      [A]: () => page("<p>x</p><video src='/v.mp4'></video>", "<meta property=\"og:video\" content=\"https://cdn.example/v.mp4\">"),
    });
    const r = await t.call("WebFetch", { url: A }, plain);
    expect(links(r)).toHaveLength(1);
    expect(fetched).toEqual([A]);
    expect(fake.runs()).toHaveLength(2);
    expect(fake.runs()[0]!.args.at(-1)).toBe(A);
    expect(textOf(r)).toContain("by the video tools from this page");
  });
});

describe("DASH", () => {
  test("an .mpd address the tool can't take says DASH isn't supported yet", async () => {
    const M = "https://cdn.example/stream/manifest.mpd";
    const { t } = tools({ infoExit: 1, infoStderr: "ERROR: Unsupported URL: manifest\n" }, { [M]: () => ok("<MPD/>", "application/dash+xml") });
    const r = await t.call("WebFetch", { url: M }, plain);
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain("DASH isn't supported yet");
    expect(links(r)).toHaveLength(0);
  });

  test("with no video tools it says both", async () => {
    const M = "https://cdn.example/stream/manifest.mpd";
    const { t } = tools({}, { [M]: () => ok("<MPD/>", "application/dash+xml") }, {}, false);
    const r = await t.call("WebFetch", { url: M }, plain);
    expect(textOf(r)).toContain("DASH isn't supported yet");
    expect(textOf(r)).toContain("aren't installed");
  });

  test("a page that names a .mpd the tool can't take says so", async () => {
    const A = "https://blog.example/dash";
    const { t } = tools({ infoExit: 1, infoStderr: "ERROR: Unsupported URL: x\n" }, { [A]: () => page("<script>player.load('/m/manifest.mpd')</script>") });
    const r = await t.call("WebFetch", { url: A }, plain);
    expect(textOf(r)).toContain("DASH isn't supported yet");
  });
});

describe("an HLS stream the plain path can't join", () => {
  test("goes to the tool when the helpers are there, and says why it failed when they aren't", async () => {
    const H = "https://cdn.example/live/master.m3u8";
    const master = "#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",URI=\"audio.m3u8\"\n#EXT-X-STREAM-INF:BANDWIDTH=1000,AUDIO=\"a\"\nv.m3u8\n";
    const table = { [H]: () => ok(master, "application/vnd.apple.mpegurl") };
    const { t } = tools({ info: info(), fileBytes: 700 }, table);
    const r = await t.call("WebFetch", { url: H }, plain);
    expect(links(r)).toHaveLength(1);
    expect(fake.runs()[0]!.args.at(-1)).toBe(H);
    const none = tools({}, table, {}, false);
    const r2 = await none.t.call("WebFetch", { url: H }, plain);
    expect(r2.isError).toBe(true);
    expect(textOf(r2)).toContain("separate stream");
  });
});

describe("WeChat Channels", () => {
  const W = "https://weixin.qq.com/sph/abc";
  test("says the site needs the person's sign-in and that MOSS can't use it yet; the video tools are not involved", async () => {
    const { t, fetched } = tools({ info: info() });
    const r = await t.call("WebFetch", { url: W }, plain);
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain("needs the person's signed-in yuanbao.tencent.com session");
    expect(textOf(r)).toContain("can't use the person's sign-in for video sites yet");
    expect(fake.runs()).toEqual([]);
    expect(fetched).toEqual([]);
  });

  test("with a session the seam gives, the engine's own resolver saves the video", async () => {
    const seam: SignInSeam = { ...NOT_AVAILABLE_YET, wechat: { hasConfigured: () => true, forget: () => {}, acquire: async () => ({ ok: true, cred: { header: "hy_token=t; hy_user=u", origin: "wechat_cookie" } }) } };
    const bodies: unknown[] = [];
    const table: Record<string, (init?: RequestInit) => Response> = {
      "https://yuanbao.tencent.com/api/weixin/get_parse_result": () => new Response(JSON.stringify({ code: 0, msg: "success", data: { wx_export_id: "export/ABC", author: "Tester", desc: "A channel video" } })),
      "https://yuanbao.tencent.com/api/findergetobjecturl": () => new Response(JSON.stringify({ videoUrl: "https://finder.video.qq.com/x/stodownload?token=t" })),
      "https://finder.video.qq.com/x/stodownload?token=t": () => new Response(new Uint8Array(3000).fill(5), { headers: { "content-type": "video/mp4" } }),
    };
    const seen: { url: string; cookie: string | null; download: boolean }[] = [];
    const fetch: CoreFetch = async (url, init, opts) => {
      seen.push({ url, cookie: new Headers(init?.headers).get("cookie"), download: opts?.download === true });
      if (init?.body !== undefined) bodies.push(JSON.parse(String(init.body)));
      const make = table[url];
      return make === undefined ? new Response("nope", { status: 404 }) : make(init);
    };
    const t = webTools({ fetch, search: noSearch, tmpDir: () => tmp, freeBytes: async () => 100 * GiB, video: { programs: () => undefined, signIn: seam, env: {} } });
    const r = await t.call("WebFetch", { url: W }, plain);
    expect(r.isError).toBeUndefined();
    expect(links(r)).toHaveLength(1);
    expect(textOf(r)).toContain("WeChat Channels");
    expect(textOf(r)).toContain("A channel video");
    expect(bodies[1]).toEqual({ exportId: "export/ABC" }); // the singular string, not a list
    expect(seen.at(-1)).toEqual({ url: "https://finder.video.qq.com/x/stodownload?token=t", cookie: null, download: true });
    expect(readdirSync(tmp).filter((n) => n.startsWith("wechat-"))).toEqual([]);
  });
});

describe("the person's sign-in: only after a refusal, through MOSS's sign-in child", () => {
  /** A dummy cookie value: the rows look for it in every answer, log line and leftover file. */
  const DUMMY = "PROBE_COOKIE_dummy123";
  const JAR = `# Netscape HTTP Cookie File\n.youtube.com\tTRUE\t/\tTRUE\t0\tSID\t${DUMMY}\n`;
  /** A sign-in seam that counts what it is asked; `cookies` answers `answer`. */
  const seamOf = (answer: () => Promise<{ kind: "jar"; jar: string } | { kind: "stopped"; text: string }> = async () => ({ kind: "jar", jar: JAR })) => {
    const asked = { cookies: [] as string[], signIn: [] as string[] };
    const seam: SignInSeam = {
      ...NOT_AVAILABLE_YET,
      cookies: async (url) => { asked.cookies.push(url); return answer(); },
      signIn: async (url, browser) => { asked.signIn.push(browser === undefined ? url : `${url} in ${browser}`); return "opened the sign-in page: sign in there, then call WebFetch again"; },
    };
    return { seam, asked };
  };
  const logged: string[] = [];
  const withLog = () => { logged.length = 0; jobs = new JobManager({ pollMs: 20, log: (l: string) => logged.push(l) }); };
  /** Every file left under the plugin's temp folder, and whether any holds the dummy value. */
  const leftovers = (): { jars: string[]; dummyOnDisk: boolean } => {
    const all: string[] = [];
    const walk = (d: string): void => { for (const n of readdirSync(d)) { const p = join(d, n); if (statSync(p).isDirectory()) walk(p); else all.push(p); } };
    walk(tmp);
    return { jars: all.filter((f) => /signin-|cookies\.txt/.test(f)), dummyOnDisk: all.some((f) => readFileSync(f, "utf8").includes(DUMMY)) };
  };

  test("a video that needs no sign-in never reaches the cookie step, and neither does a failure that a sign-in changes nothing about", async () => {
    for (const cfg of [{ info: info() }, { infoExit: 1, infoStderr: "ERROR: Video unavailable\n" }, { infoExit: 1, infoStderr: "ERROR: This video is DRM protected\n" }] as FakeConfig[]) {
      const { seam, asked } = seamOf();
      const { t } = tools(cfg, { [YT]: () => page("<p>x</p>") }, { video: vopts({}, { signIn: seam }) });
      await t.call("WebFetch", { url: YT }, plain);
      expect(asked).toEqual({ cookies: [], signIn: [] });
      // No cookie flag (a folder's own name may hold the word, so the flags are matched, not the text).
      expect(fake.runs().every((r) => !r.args.includes("--cookies") && !r.args.includes("--cookies-from-browser"))).toBe(true);
    }
  });

  test("video: false, and the site holds the page back: read once more with the person's cookies, and nothing downloaded", async () => {
    const { seam, asked } = seamOf();
    const { t } = tools({ info: info(), needsCookie: { at: "info", value: DUMMY } }, { [YT]: () => page("<p>x</p>") }, { video: vopts({}, { signIn: seam }) });
    const r = await t.call("WebFetch", { url: YT, video: false }, plain);
    expect(textOf(r)).toContain("saved as a document file");
    expect(asked).toEqual({ cookies: [YT], signIn: [] });
    expect(fake.runs().at(-1)!.args).toContain("--cookies");
    expect(fake.downloads()).toEqual([]);
    expect(leftovers()).toEqual({ jars: [], dummyOnDisk: false });
  });

  test("refused for want of sign-in at the info run: asked once, retried with the one jar, which is gone after and never said or logged", async () => {
    withLog();
    const { seam, asked } = seamOf();
    const { t } = tools({ info: info(), needsCookie: { at: "info", value: DUMMY } }, {}, { video: vopts({}, { signIn: seam }) });
    const r = await t.call("WebFetch", { url: YT }, plain);
    expect(asked).toEqual({ cookies: [YT], signIn: [] });
    expect(links(r)).toHaveLength(1);
    const runs = fake.runs();
    expect(runs.map((x) => x.signedIn)).toEqual([false, false, true, true]);
    expect(runs[0]!.args).not.toContain("--cookies");
    const jarPath = flag(runs[2]!.args, "--cookies")!;
    expect(jarPath.startsWith(tmp)).toBe(true);
    expect(existsSync(dirname(jarPath))).toBe(false);
    expect(leftovers()).toEqual({ jars: [], dummyOnDisk: false });
    expect(textOf(r)).not.toContain(DUMMY);
    expect(JSON.stringify(r)).not.toContain(DUMMY);
    expect(logged.join("\n")).not.toContain(DUMMY);
    expect(readFileSync(join(root, "fake", "fake-ytdlp.log"), "utf8")).not.toContain(DUMMY);
  });

  test("refused at the download itself: asked once there, the download carried on with the jar, the jar gone after", async () => {
    const { seam, asked } = seamOf();
    const { t } = tools({ info: info(), needsCookie: { at: "download", value: DUMMY } }, {}, { video: vopts({}, { signIn: seam }) });
    const r = await t.call("WebFetch", { url: YT }, plain);
    expect(asked.cookies).toEqual([YT]);
    expect(links(r)).toHaveLength(1);
    const dls = fake.downloads();
    expect(dls.map((x) => x.signedIn)).toEqual([false, true]);
    expect(dls[1]!.args).toContain("--continue");
    expect(leftovers()).toEqual({ jars: [], dummyOnDisk: false });
    expect(JSON.stringify(r)).not.toContain(DUMMY);
  });

  test("still refused with the person's cookies: the site's sign-in page is opened and the answer says to call again; the jar is gone", async () => {
    const { seam, asked } = seamOf(async () => ({ kind: "jar", jar: JAR.replace(DUMMY, "not-the-one"), browser: "chrome" }));
    const { t } = tools({ info: info(), needsCookie: { at: "info", value: DUMMY } }, { [YT]: () => page("<p>x</p>") }, { video: vopts({}, { signIn: seam }) });
    const r = await t.call("WebFetch", { url: YT }, plain);
    expect(asked).toEqual({ cookies: [YT], signIn: [`${YT} in chrome`] });
    expect(textOf(r)).toContain("sign in there, then call WebFetch again");
    expect(fake.runs()).toHaveLength(3);
    expect(leftovers().jars).toEqual([]);
  });

  test("a stop of the download ends the wait for the cookies at once; their late answer is dropped and no jar is written", async () => {
    let release: (v: { kind: "jar"; jar: string }) => void = () => {};
    const held = new Promise<{ kind: "jar"; jar: string }>((r) => { release = r; });
    const { seam, asked } = seamOf(() => held);
    const { t } = tools({ info: info(), needsCookie: { at: "info", value: DUMMY } }, {}, { video: vopts({}, { signIn: seam }) });
    const ac = new AbortController();
    const call = t.call("WebFetch", { url: YT }, ac.signal);
    while (asked.cookies.length === 0) await new Promise((r) => setTimeout(r, 10));
    ac.abort();
    expect(textOf(await call)).toBe("Cancelled.");
    const started = Date.now();
    await jobs.close(); // the job is stopped while the cookies are still being waited for (close gives up after 5 s)
    expect(Date.now() - started).toBeLessThan(2_000);
    release({ kind: "jar", jar: JAR });
    await new Promise((r) => setTimeout(r, 50));
    expect(fake.runs()).toHaveLength(2);
    expect(leftovers()).toEqual({ jars: [], dummyOnDisk: false });
  });

  test("the sign-in child's plain line is the answer when it has no cookies to give, and nothing is retried", async () => {
    const { seam } = seamOf(async () => ({ kind: "stopped", text: "Chrome on Windows locks its cookies to itself (app-bound encryption), so MOSS can't read them" }));
    const { t } = tools({ info: info(), needsCookie: { at: "info", value: DUMMY } }, { [YT]: () => page("<p>x</p>") }, { video: vopts({}, { signIn: seam }) });
    const r = await t.call("WebFetch", { url: YT }, plain);
    expect(textOf(r)).toContain("app-bound encryption");
    expect(fake.runs()).toHaveLength(2);
    expect(leftovers().jars).toEqual([]);
  });

  test("nothing web's host imports reaches a browser's cookie code: that lives in moss/sign-in", () => {
    const web = resolve(import.meta.dir, "..");
    const seen = new Set<string>();
    const walk = (file: string): void => {
      if (seen.has(file) || !existsSync(file)) return;
      seen.add(file);
      const src = readFileSync(file, "utf8");
      for (const m of src.matchAll(/(?:from|import)\s*\(?\s*["'](\.[^"']*)["']/g)) {
        const base = resolve(dirname(file), m[1]!);
        const next = [base, `${base}.ts`, join(base, "index.ts")].find((p) => existsSync(p) && statSync(p).isFile());
        if (next !== undefined) walk(next);
      }
    };
    walk(join(web, "host", "index.ts"));
    const files = [...seen].map((f) => f.slice(web.length + 1));
    // The video engine is the web package's now: no copy of it is walked in this tree.
    expect(files.some((f) => f.startsWith(join("src", "extract")))).toBe(false);
    expect(files).toContain(join("src", "signin.ts"));
    expect(files.filter((f) => /browsers|sign-in[\\/]/.test(f) || /cookies-from-browser/.test(readFileSync(join(web, f), "utf8")))).toEqual([]);
    expect(existsSync(join(web, "src", "extract", "signin"))).toBe(false);
  });
});

describe("download jobs: one per address and options, in the background", () => {
  const HOLD: FakeConfig = { fileBytes: 5000, partBytes: 1000, hold: true };
  const PLAN = info({ requested_formats: [{ filesize: 5000 }] });
  // A manager with a short wait: the rows that need a job still going. Rows that need it to be over use the long default.
  const quick = (more: ConstructorParameters<typeof JobManager>[0] = {}) => { jobs = new JobManager({ waitMs: 250, pollMs: 20, log: () => {}, ...more }); };
  const patient = (more: ConstructorParameters<typeof JobManager>[0] = {}) => { jobs = new JobManager({ waitMs: 60_000, pollMs: 20, log: () => {}, ...more }); };
  const jobFolders = () => readdirSync(tmp).filter((n) => n.startsWith("job-"));
  const sizeOf = (r: ToolResult) => statSync(fileURLToPath(links(r)[0]!.uri)).size;
  const AGAIN = "Call WebFetch again with the same URL and options to keep waiting; it does not restart or lower the quality.";
  /** Waits for a condition the fake or the job makes true (on a slow machine that takes longer, never a fixed time). */
  const until = async (what: string, ok: () => boolean) => {
    for (let i = 0; i < 1500; i++) { if (ok()) return; await new Promise((r) => setTimeout(r, 10)); }
    throw new Error(`gave up waiting for ${what}`);
  };
  const partOf = () => { const [f] = jobFolders(); return f === undefined ? undefined : join(tmp, f, "Some_title-abc123.mp4.part"); };
  const partIs = (n: number) => () => { const p = partOf(); return p !== undefined && existsSync(p) && statSync(p).size === n; };
  /** What a bot does: asks again until the file comes. */
  const askUntilSaved = async (t: ReturnType<typeof host>["t"], args: Record<string, unknown> = { url: YT }) => {
    let r: ToolResult = await t.call("WebFetch", args, plain);
    for (let i = 0; i < 100 && links(r).length === 0 && r.isError !== true; i++) r = await t.call("WebFetch", args, plain);
    return r;
  };

  test("a second call attaches to the running job: one launch, no restart; the first says started, the second still downloading", async () => {
    quick();
    const { t } = tools({ info: PLAN, ...HOLD });
    const r1 = await t.call("WebFetch", { url: YT }, plain);
    expect(r1.isError).toBeUndefined();
    // Either honest first answer: a progress line had arrived inside the quick wait, or (a slow runner) none had yet and only the bytes so far (none) are said.
    expect(textOf(r1)).toMatch(/^Download started: (0 bytes so far\.|[\d.]+ (bytes|KB) of 4\.9 KB \(\d+%\))/);
    expect(textOf(r1)).toContain(AGAIN);
    expect(links(r1)).toHaveLength(0);
    await until("the partial file to reach 1000 bytes", partIs(1000));
    const r2 = await t.call("WebFetch", { url: YT }, plain);
    expect(textOf(r2)).toMatch(/^Still downloading: 1000 bytes of 4\.9 KB \(20%\)/);
    expect(textOf(r2)).toContain(AGAIN);
    expect(fake.downloads()).toHaveLength(1);
    expect(fake.runs().filter((r) => r.args.includes("-J"))).toHaveLength(1);
    fake.set({ info: PLAN, fileBytes: 5000 }); // let it go
    const r3 = await askUntilSaved(t);
    expect(sizeOf(r3)).toBe(5000);
    expect(fake.downloads()).toHaveLength(1);
    // Handed back: the job's folder is gone, the file is in the temp folder.
    expect(jobFolders()).toEqual([]);
    expect(readdirSync(tmp).some((n) => n.endsWith("Some_title-abc123.mp4"))).toBe(true);
  }, 30_000);

  test("another set of options is another job; the same address and options (as the bot spells them) is the same one", async () => {
    quick();
    const { t } = tools({ info: PLAN, ...HOLD });
    await t.call("WebFetch", { url: YT }, plain);
    await until("the first download to start", () => fake.downloads().length === 1);
    await t.call("WebFetch", { url: YT, video: { maxHeight: 720 } }, plain);
    await until("the second download to start", () => fake.downloads().length === 2);
    await t.call("WebFetch", { url: YT, video: {} }, plain); // the first job again
    expect(jobs.jobs.size).toBe(2);
    expect(fake.downloads()).toHaveLength(2);
  }, 30_000);

  test("a restart of the host half continues the partial file: the new run is given --continue and the .part grows from its old size", async () => {
    quick();
    const { t } = tools({ info: PLAN, ...HOLD });
    expect(textOf(await t.call("WebFetch", { url: YT }, plain))).toStartWith("Download started");
    await until("the partial file to reach 1000 bytes", partIs(1000));
    const part = partOf()!;
    await jobs.close(); // the host half goes: its tool stops, its files stay
    expect(existsSync(part)).toBe(true);
    patient(); // a new host half
    fake.set({ info: PLAN, fileBytes: 5000 });
    const { t: again } = host();
    const r = await again.call("WebFetch", { url: YT }, plain);
    expect(sizeOf(r)).toBe(5000);
    expect(fake.downloads()).toHaveLength(2);
    expect(fake.downloads()[1]!.args).toContain("--continue");
    expect(fake.resumes()).toEqual([0, 1000]);
    expect(jobFolders()).toEqual([]);
  }, 30_000);

  test("after the engine restarts (the temp folder is emptied) the same call starts again from zero and says it started", async () => {
    quick();
    const { t } = tools({ info: PLAN, ...HOLD });
    expect(textOf(await t.call("WebFetch", { url: YT }, plain))).toStartWith("Download started");
    await until("the partial file to reach 1000 bytes", partIs(1000));
    await jobs.close();
    for (const n of readdirSync(tmp)) rmSync(join(tmp, n), { recursive: true, force: true }); // clearPluginTemp
    quick();
    const { t: again } = host();
    const r = await again.call("WebFetch", { url: YT }, plain);
    expect(textOf(r)).toStartWith("Download started");
    expect(r.isError).toBeUndefined();
    await until("the new download to start", () => fake.resumes().length === 2);
    expect(fake.resumes()).toEqual([0, 0]); // no .part to carry on from
    expect(fake.downloads()).toHaveLength(2);
  }, 30_000);

  test("the progress answer carries the rate and the time left", async () => {
    quick({ waitMs: 400 });
    const { t } = tools({ info: info({ requested_formats: [{ filesize: 60_000_000 }] }), fileBytes: 60_000_000, stepBytes: 100_000, stepMs: 40 });
    let text = "";
    for (let i = 0; i < 40 && !/\/s/.test(text); i++) text = textOf(await t.call("WebFetch", { url: YT }, plain));
    expect(text).toMatch(/^(Download started|Still downloading): [\d.]+ (KB|MB) of 57\.2 MB \(\d+%\), [\d.]+ (KB|MB)\/s, about (under a minute|\d+ minutes?) left\. /);
    expect(text).toContain("it does not restart or lower the quality");
  }, 30_000);

  test("the hour clean-up removes exactly what was recorded and leaves a file nobody recorded, with a log line", async () => {
    let clock = 5_000_000;
    const logs: string[] = [];
    quick({ now: () => clock, log: (l) => logs.push(l) });
    const { t } = tools({ info: PLAN, ...HOLD });
    expect(textOf(await t.call("WebFetch", { url: YT }, plain))).toStartWith("Download started");
    await until("the partial file to reach 1000 bytes", partIs(1000));
    const dir = join(tmp, jobFolders()[0]!);
    await until("the job to record the file", () => existsSync(join(dir, ".moss-job.json")));
    writeFileSync(join(dir, "someone-elses.txt"), "kept");
    clock += 30 * 60_000;
    await jobs.sweep(); // half an hour: still there
    expect(readdirSync(dir).sort()).toEqual([".moss-job.json", "Some_title-abc123.mp4.part", "someone-elses.txt"]);
    clock += 31 * 60_000;
    await jobs.sweep(); // an hour with no call for the key
    expect(readdirSync(dir)).toEqual(["someone-elses.txt"]);
    expect(logs.some((l) => l.includes("was left"))).toBe(true);
    expect(jobs.jobs.size).toBe(0);
  }, 30_000);

  test("a job that gets no new byte for the stall limit is ended with where it got to, and keeps its partial for the next call", async () => {
    patient({ stallMs: 1500 });
    const { t } = tools({ info: PLAN, fileBytes: 5000, partBytes: 100, hold: true });
    const r = await t.call("WebFetch", { url: YT }, plain);
    expect(textOf(r)).toMatch(/No video was saved: no new data came for \d+ seconds?, so the download was ended at \d+ bytes/);
    expect(jobFolders()).toHaveLength(1); // the partial stays
    fake.set({ info: PLAN, fileBytes: 5000 });
    const again = await t.call("WebFetch", { url: YT }, plain); // the next call carries on from it
    expect(sizeOf(again)).toBe(5000);
    expect(fake.downloads()[1]!.args).toContain("--continue");
    expect(fake.resumes().at(-1)).toBeGreaterThan(0);
    expect(jobFolders()).toEqual([]);
  }, 30_000);

  test("the disk is looked at before a byte is fetched: a download that can't fit starts nothing", async () => {
    patient();
    const { t } = tools({ info: PLAN, ...HOLD }, {}, { freeBytes: async () => 100 });
    const r = await t.call("WebFetch", { url: YT }, plain);
    expect(textOf(r)).toContain("needs 4.9 KB; 100 bytes free on the disk");
    expect(fake.downloads()).toHaveLength(0);
    expect(jobFolders()).toEqual([]);
  });

  test("with no size given the download starts anyway, and a disk that fills says how far it got", async () => {
    patient();
    const { t } = tools({ info: info({ requested_formats: [{}], filesize: null, filesize_approx: null }), dlExit: 1, dlStderr: "ERROR: unable to write data: [Errno 28] No space left on device\n" });
    const r = await t.call("WebFetch", { url: YT }, plain);
    expect(textOf(r)).toContain("the disk filled up at 0 bytes, so the download stopped");
    expect(fake.downloads()).toHaveLength(1);
  });

  test("two calls that wait on one job: the first takes the file, the other is told so", async () => {
    patient();
    const { t } = tools({ info: PLAN, ...HOLD });
    const first = t.call("WebFetch", { url: YT }, plain);
    await until("the partial file to reach 1000 bytes", partIs(1000));
    const second = t.call("WebFetch", { url: YT }, plain);
    fake.set({ info: PLAN, fileBytes: 5000 });
    const both = await Promise.all([first, second]);
    expect(both.filter((r) => links(r).length === 1)).toHaveLength(1);
    expect(textOf(both.find((r) => links(r).length === 0)!)).toContain("took the finished file");
  }, 30_000);
});
