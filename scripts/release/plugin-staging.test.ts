// A bundled plugin's build file (scripts/release/plugin-staging.ts): its declarations read and checked, a pinned
// fetch made and refused, and the bundled build staging them for its target. No network: the downloads are stand-ins.
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { buildBundledPlugins } from "./bundled-plugins";
import { botCodeSourceProblems, BUILD_FILE, FETCH_STAMP, parseBuildFile, stagePluginArtifacts, unpackFetched, fetchDeclared, tarProgram, type FetchDecl } from "./plugin-staging";

const temps: string[] = [];
afterAll(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });
const temp = (prefix: string) => { const d = mkdtempSync(join(tmpdir(), prefix)); temps.push(d); return d; };
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

function write(root: string, files: Record<string, string>): void {
  for (const [f, body] of Object.entries(files)) { mkdirSync(dirname(join(root, f)), { recursive: true }); writeFileSync(join(root, f), body); }
}

/** A gzipped tar of `files` under one top folder (or `tops` of them), with optional symlinks. */
function archive(files: Record<string, string>, o: { links?: Record<string, string>; tops?: string[] } = {}): Uint8Array {
  const dir = temp("moss-arch-");
  const tops = o.tops ?? ["upstream-0123"];
  for (const top of tops) {
    write(join(dir, top), files);
    for (const [at, to] of Object.entries(o.links ?? {})) symlinkSync(to, join(dir, top, at));
  }
  const r = spawnSync("tar", ["-czf", "-", "-C", dir, ...tops], { maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(String(r.stderr));
  return new Uint8Array(r.stdout);
}

/** A gzipped tar with no top folder (`strip: 0`): `files` with their modes. */
function flatArchive(files: Record<string, [string, number]>): Uint8Array {
  const dir = temp("moss-flat-");
  for (const [f, [body, mode]] of Object.entries(files)) { write(dir, { [f]: body }); chmodSync(join(dir, f), mode); }
  const r = spawnSync("tar", ["-czf", "-", "-C", dir, ...Object.keys(files)], { maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(String(r.stderr));
  return new Uint8Array(r.stdout);
}
/** A zip of `files` with their modes (bsdtar writes one on macOS and Linux alike), under `top` when given. */
function zipArchive(files: Record<string, [string, number]>, top?: string): Uint8Array {
  const dir = temp("moss-zip-");
  const root = top === undefined ? dir : join(dir, top);
  for (const [f, [body, mode]] of Object.entries(files)) { write(root, { [f]: body }); chmodSync(join(root, f), mode); }
  const r = spawnSync("bsdtar", ["--format", "zip", "-cf", "-", "-C", dir, ...(top === undefined ? Object.keys(files) : [top])], { maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(String(r.stderr));
  return new Uint8Array(r.stdout);
}
const FFMPEG = { ffmpeg: ["binary\n", 0o755], ffprobe: ["binary\n", 0o755], "LICENSE.LGPL-2.1": ["text\n", 0o644], "SOURCE.txt": ["text\n", 0o644] } as Record<string, [string, number]>;
const modeOf = (path: string) => statSync(path).mode & 0o777;

/** A download that answers `bytes` and records what it was asked, refusing any credential. */
function standIn(bytes: Uint8Array, urls: string[] = []): typeof fetch {
  return (async (url: string | URL | Request, init?: RequestInit) => {
    urls.push(String(url));
    const h = new Headers(init?.headers);
    if (h.has("authorization") || h.has("cookie")) throw new Error("a credential was sent");
    return new Response(new Uint8Array(bytes).buffer as ArrayBuffer);
  }) as typeof fetch;
}

const UPSTREAM = { "src/cli.mjs": "export {};\n", "src/browser/page.mjs": "export {};\n", "package.json": "{}\n", "LICENSE": "MIT\n", "README.md": "not kept\n" };

describe("the build file", () => {
  const ok = { build: 1, fetch: { "darwin-arm64": [{ url: "https://example.com/a.tar.gz", sha256: "a".repeat(64), into: "runtime", include: ["src", "LICENSE"], exclude: ["src/browser"] }] }, helper: { "darwin-arm64": { command: ["bun", "scripts/build.ts"], app: "helper/Tool.app" } } };

  test("a well-formed one is read, keyed by target", () => {
    const bf = parseBuildFile(JSON.stringify(ok), BUILD_FILE);
    expect(bf.fetch["darwin-arm64"]![0]).toEqual({ url: "https://example.com/a.tar.gz", sha256: "a".repeat(64), into: "runtime", format: "tar.gz", include: ["src", "LICENSE"], exclude: ["src/browser"] });
    expect(bf.helper["darwin-arm64"]).toEqual({ command: ["bun", "scripts/build.ts"], app: "helper/Tool.app" });
  });

  test("a URL that isn't https, a missing or short SHA-256, a folder outside the plugin, an unknown target, a helper for another OS and two outputs that overlap are each refused", () => {
    const bad = (patch: (v: typeof ok) => unknown, says: string) => {
      const v = structuredClone(ok);
      const text = JSON.stringify(patch(v) ?? v);
      expect([says, (() => { try { parseBuildFile(text, BUILD_FILE); return ""; } catch (e) { return (e as Error).message; } })().includes(says)]).toEqual([says, true]);
    };
    bad((v) => { v.fetch["darwin-arm64"][0]!.url = "http://example.com/a.tar.gz"; }, "an https URL");
    bad((v) => { v.fetch["darwin-arm64"][0]!.sha256 = "abc"; }, "64 lower-case hex digits");
    bad((v) => { v.fetch["darwin-arm64"][0]!.into = "../outside"; }, "a plain relative path");
    bad((v) => ({ ...v, fetch: { "darwin-x64": v.fetch["darwin-arm64"] } }), "fetch.darwin-x64: not a target");
    bad((v) => ({ ...v, helper: { "linux-x64": v.helper["darwin-arm64"] } }), "a helper app is built for darwin-arm64 only");
    bad((v) => { v.fetch["darwin-arm64"][0]!.into = "helper"; }, "helper and helper/Tool.app overlap for darwin-arm64");
    bad((v) => ({ ...v, run: "anything" }), "unknown field run");
  });
});

describe("a pinned fetch", () => {
  const decl = (bytes: Uint8Array, extra: Partial<FetchDecl> = {}): FetchDecl => ({ url: "https://example.com/upstream.tar.gz", sha256: sha(bytes), into: "runtime", format: "tar.gz", include: ["src", "package.json", "LICENSE"], exclude: ["src/browser"], ...extra });

  test("keeps the included paths of the archive's one top folder, less what exclude names, with a stamp; no credential is sent", async () => {
    const bytes = archive(UPSTREAM);
    const unit = temp("moss-unit-");
    const urls: string[] = [];
    const dest = await fetchDeclared(unit, decl(bytes), standIn(bytes, urls));
    expect(urls).toEqual(["https://example.com/upstream.tar.gz"]);
    expect(readdirSync(dest).sort()).toEqual([FETCH_STAMP, "LICENSE", "package.json", "src"]);
    expect(readdirSync(join(dest, "src"))).toEqual(["cli.mjs"]);
    expect(JSON.parse(readFileSync(join(dest, FETCH_STAMP), "utf8"))).toEqual({ url: "https://example.com/upstream.tar.gz", sha256: sha(bytes) });
    expect(readdirSync(unit).filter((n) => n.startsWith(".moss-fetch-"))).toEqual([]);
  });

  test("a download whose SHA-256 isn't the build file's is refused before anything is unpacked", async () => {
    const bytes = archive(UPSTREAM);
    const unit = temp("moss-unit-");
    const e = await fetchDeclared(unit, { ...decl(bytes), sha256: "0".repeat(64) }, standIn(bytes)).then(() => new Error("no refusal"), (x: unknown) => x as Error);
    expect(e.message).toBe(`https://example.com/upstream.tar.gz: SHA-256 ${sha(bytes)}, but the build file says ${"0".repeat(64)}`);
    expect(existsSync(join(unit, "runtime"))).toBe(false);
  });

  test("a symlink in what is kept, two top folders, an exclude that isn't there, or a bundle (.app, .framework) refuses it, and nothing is unpacked", () => {
    const cases: [Uint8Array, Partial<FetchDecl>, string][] = [
      [archive(UPSTREAM, { links: { "src/linked.mjs": "../../outside" } }), {}, "what it unpacks holds a symlink, src/linked.mjs: it is refused, and nothing was unpacked"],
      [archive(UPSTREAM, { tops: ["a", "b"] }), {}, "the archive has 2 top entries, not one folder"],
      [archive(UPSTREAM), { exclude: ["src/missing"] }, "exclude names src/missing, which isn't in what is kept"],
      [archive({ ...UPSTREAM, "src/Tool.framework/Tool": "binary\n" }), {}, "what it unpacks holds a bundle, src/Tool.framework: a fetch brings loose files only (a helper app is built, and named in helper.bin), so it is refused, and nothing was unpacked"],
      [archive({ ...UPSTREAM, "Other.app/Contents/Info.plist": "<plist/>\n" }), { include: ["src", "Other.app"] }, "what it unpacks holds a bundle, Other.app: a fetch brings loose files only (a helper app is built, and named in helper.bin), so it is refused, and nothing was unpacked"],
    ];
    for (const [bytes, extra, says] of cases) {
      const unit = temp("moss-unit-");
      let message = "";
      try { unpackFetched(bytes, decl(bytes, extra), join(unit, "runtime"), { stamp: {} }); } catch (e) { message = (e as Error).message; }
      expect([message, existsSync(join(unit, "runtime"))]).toEqual([says, false]);
    }
  });

  test("a tar.gz with no top folder (strip 0) keeps its own layout, and its programs keep their executable bit with none declared", async () => {
    const bytes = flatArchive(FFMPEG);
    const unit = temp("moss-unit-");
    const dest = await fetchDeclared(unit, { url: "https://example.com/ffmpeg.tar.gz", sha256: sha(bytes), into: "bin/ffmpeg", format: "tar.gz", strip: 0 }, standIn(bytes));
    expect(readdirSync(dest).sort()).toEqual([FETCH_STAMP, "LICENSE.LGPL-2.1", "SOURCE.txt", "ffmpeg", "ffprobe"]);
    expect([modeOf(join(dest, "ffmpeg")), modeOf(join(dest, "ffprobe")), modeOf(join(dest, "SOURCE.txt"))]).toEqual([0o755, 0o755, 0o644]);
    // The default (one top folder, dropped) refuses the same archive.
    const e = await fetchDeclared(temp("moss-unit-"), { url: "https://example.com/ffmpeg.tar.gz", sha256: sha(bytes), into: "bin/ffmpeg", format: "tar.gz" }, standIn(bytes)).then(() => new Error("no refusal"), (x: unknown) => x as Error);
    expect(e.message).toBe("the archive has 4 top entries, not one folder");
  });

  test("a zip unpacks as its own layout (strip 0) or its one top folder (strip 1), its programs still executable; a bundle in it is refused", async () => {
    const files = { "yt-dlp": ["binary\n", 0o755], "lib/a.so": ["binary\n", 0o644], "LICENSE": ["text\n", 0o644] } as Record<string, [string, number]>;
    const flat = zipArchive(files);
    const flatDest = await fetchDeclared(temp("moss-unit-"), { url: "https://example.com/yt.zip", sha256: sha(flat), into: "bin/yt", format: "zip", strip: 0 }, standIn(flat));
    expect(readdirSync(flatDest).sort()).toEqual([FETCH_STAMP, "LICENSE", "lib", "yt-dlp"]);
    expect([modeOf(join(flatDest, "yt-dlp")), modeOf(join(flatDest, "lib", "a.so"))]).toEqual([0o755, 0o644]);
    const topped = zipArchive(files, "yt-dlp-2026.12.01");
    const toppedDest = await fetchDeclared(temp("moss-unit-"), { url: "https://example.com/yt.zip", sha256: sha(topped), into: "bin/yt", format: "zip" }, standIn(topped));
    expect(readdirSync(toppedDest).sort()).toEqual([FETCH_STAMP, "LICENSE", "lib", "yt-dlp"]);
    expect(modeOf(join(toppedDest, "yt-dlp"))).toBe(0o755);
    const bundled = zipArchive({ ...files, "Python.framework/Python": ["binary\n", 0o755] });
    const unit = temp("moss-unit-");
    const e = await fetchDeclared(unit, { url: "https://example.com/yt.zip", sha256: sha(bundled), into: "bin/yt", format: "zip", strip: 0 }, standIn(bundled)).then(() => new Error("no refusal"), (x: unknown) => x as Error);
    expect([e.message, existsSync(join(unit, "bin", "yt"))]).toEqual(["what it unpacks holds a bundle, Python.framework: a fetch brings loose files only (a helper app is built, and named in helper.bin), so it is refused, and nothing was unpacked", false]);
  });

  test("a single pinned file is saved under its name, a declared program executable", async () => {
    const bytes = new TextEncoder().encode("#!/bin/sh\necho tool\n");
    const unit = temp("moss-unit-");
    const d: FetchDecl = { url: "https://example.com/tool", sha256: sha(bytes), into: "bin", format: "file", name: "tool", executables: { tool: { entitlements: ["com.apple.security.cs.allow-jit"] } } };
    const dest = await fetchDeclared(unit, d, standIn(bytes));
    expect(readFileSync(join(dest, "tool"), "utf8")).toBe("#!/bin/sh\necho tool\n");
    expect(statSync(join(dest, "tool")).mode & 0o111).toBe(0o111);
  });
});

describe("a pinned download is tried again", () => {
  const URL_ = "https://example.com/upstream.tar.gz";
  const decl = (bytes: Uint8Array, extra: Partial<FetchDecl> = {}): FetchDecl => ({ url: URL_, sha256: sha(bytes), into: "runtime", format: "tar.gz", include: ["src", "package.json", "LICENSE"], exclude: ["src/browser"], ...extra });
  /** A download that answers the given steps in turn (a status number, "throw", or "ok"), counting its calls and refusing any credential. */
  function steps(bytes: Uint8Array, plan: (number | "throw" | "ok")[]): { get: typeof fetch; calls: () => number } {
    let n = 0;
    const get = (async (_url: string | URL | Request, init?: RequestInit) => {
      const h = new Headers(init?.headers);
      if (h.has("authorization") || h.has("cookie")) throw new Error("a credential was sent");
      const step = plan[Math.min(n++, plan.length - 1)]!;
      if (step === "throw") throw new Error("socket hang up");
      if (step === "ok") return new Response(new Uint8Array(bytes).buffer as ArrayBuffer);
      return new Response("no", { status: step });
    }) as typeof fetch;
    return { get, calls: () => n };
  }
  const pauses = (): { sleep: (ms: number) => Promise<void>; waited: number[] } => {
    const waited: number[] = [];
    return { waited, sleep: async (ms) => { waited.push(ms); } };
  };

  test("a 403 then a 200 stages the file", async () => {
    const bytes = archive(UPSTREAM);
    const unit = temp("moss-unit-");
    const d = steps(bytes, [403, "ok"]);
    const p = pauses();
    const lines: string[] = [];
    const dest = await fetchDeclared(unit, decl(bytes), d.get, { sleep: p.sleep, log: (l) => lines.push(l) });
    expect(readdirSync(dest).sort()).toEqual([FETCH_STAMP, "LICENSE", "package.json", "src"]);
    expect(d.calls()).toBe(2);
    expect(p.waited).toEqual([2000]);
    expect(lines).toEqual([`${URL_}: HTTP 403 (try 1 of 5), trying again`]);
  });

  test("five failures name the URL and the status", async () => {
    const bytes = archive(UPSTREAM);
    const unit = temp("moss-unit-");
    const d = steps(bytes, [403, 403, 503, 403, 503]);
    const p = pauses();
    const e = await fetchDeclared(unit, decl(bytes), d.get, { sleep: p.sleep }).then(() => new Error("no refusal"), (x: unknown) => x as Error);
    expect(e.message).toBe(`${URL_}: HTTP 503, after 5 tries`);
    expect(d.calls()).toBe(5);
    expect(p.waited).toEqual([2000, 5000, 15_000, 30_000]);
    expect(existsSync(join(unit, "runtime"))).toBe(false);
  });

  test("a network error then a 200 stages the file", async () => {
    const bytes = archive(UPSTREAM);
    const unit = temp("moss-unit-");
    const d = steps(bytes, ["throw", "ok"]);
    const p = pauses();
    const dest = await fetchDeclared(unit, decl(bytes), d.get, { sleep: p.sleep });
    expect(readdirSync(dest).sort()).toEqual([FETCH_STAMP, "LICENSE", "package.json", "src"]);
    expect(d.calls()).toBe(2);
    expect(p.waited).toEqual([2000]);
  });

  test("five network errors name the URL and the last error", async () => {
    const bytes = archive(UPSTREAM);
    const d = steps(bytes, ["throw"]);
    const e = await fetchDeclared(temp("moss-unit-"), decl(bytes), d.get, { sleep: pauses().sleep }).then(() => new Error("no refusal"), (x: unknown) => x as Error);
    expect(e.message).toBe(`${URL_}: socket hang up, after 5 tries`);
    expect(d.calls()).toBe(5);
  });

  test("a wrong SHA-256 is refused at once and not fetched again", async () => {
    const bytes = archive(UPSTREAM);
    const unit = temp("moss-unit-");
    const d = steps(bytes, ["ok"]);
    const p = pauses();
    const e = await fetchDeclared(unit, { ...decl(bytes), sha256: "0".repeat(64) }, d.get, { sleep: p.sleep }).then(() => new Error("no refusal"), (x: unknown) => x as Error);
    expect(e.message).toBe(`${URL_}: SHA-256 ${sha(bytes)}, but the build file says ${"0".repeat(64)}`);
    expect(d.calls()).toBe(1);
    expect(p.waited).toEqual([]);
    expect(existsSync(join(unit, "runtime"))).toBe(false);
  });
});

describe("botCode folders come from committed files or a pinned fetch", () => {
  test("a fetch's folder and a committed folder pass; one that is neither, or one a helper build writes, is refused", () => {
    const dir = temp("moss-bc-");
    write(dir, {
      "moss.json": JSON.stringify({ manifest: 1, id: "demo", name: "Demo", botCode: ["runtime", "engine", "loose", "helper"] }),
      [BUILD_FILE]: JSON.stringify({ build: 1, fetch: { all: [{ url: "https://example.com/r.tar.gz", sha256: "a".repeat(64), into: "runtime" }] }, helper: { "darwin-arm64": { command: ["true"], app: "helper/Tool.app" } } }),
    });
    const committed = new Set(["demo/moss.json", "demo/engine/run.mjs"]);
    expect(botCodeSourceProblems(dir, "demo", committed)).toEqual([
      "demo/loose: botCode names a folder that is neither committed files nor a pinned fetch's output (moss.build.json)",
      "demo/helper: botCode names a folder a helper build writes",
    ]);
    // A fetch into a folder that holds committed files would replace them.
    expect(botCodeSourceProblems(dir, "demo", new Set([...committed, "demo/runtime/kept.mjs"]))).toContain("demo/runtime: a fetch goes into a folder that holds committed files");
  });
});

describe("the bundled build stages each plugin's declarations for its target", () => {
  function repo(files: Record<string, string>): string {
    const dir = temp("moss-stage-repo-");
    const git = (...args: string[]) => {
      const r = spawnSync("git", args, { cwd: dir, env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" } });
      if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${String(r.stderr)}`);
    };
    git("init", "-q");
    write(dir, { "bun.lock": '{\n  "lockfileVersion": 1,\n  "packages": {},\n}\n', ...files });
    git("add", "-A");
    git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "plugins");
    return dir;
  }

  test("its fetch and its helper are made and shipped, the build file is not, and another target stages neither", async () => {
    const bytes = archive(UPSTREAM);
    const tool = "plugins/moss/plugins/tool";
    const dir = repo({
      ".gitignore": "runtime/\nhelper/\n.moss-fetch-*/\n",
      "plugins/moss/moss.json": JSON.stringify({ manifest: 1, id: "moss", name: "MOSS" }),
      [`${tool}/moss.json`]: JSON.stringify({ manifest: 1, name: "Tool", engines: { moss: "^1.0.0" }, botCode: ["runtime"], helper: { bin: { "darwin-arm64": "helper/Tool.app" }, identifier: { "darwin-arm64": "com.example.tool.helper" } }, contributes: { mcpServers: { tool: { type: "stdio", command: "${plugin}/bin/tool" } } } }),
      [`${tool}/bin/tool`]: "#!/bin/sh\n",
      [`${tool}/${BUILD_FILE}`]: JSON.stringify({ build: 1, fetch: { "darwin-arm64": [{ url: "https://example.com/upstream.tar.gz", sha256: sha(bytes), into: "runtime", include: ["src", "package.json", "LICENSE"], exclude: ["src/browser"] }] }, helper: { "darwin-arm64": { command: ["bun", "scripts/build.ts"], app: "helper/Tool.app" } } }),
    });
    const ran: string[] = [];
    const run = (command: readonly string[], cwd: string) => {
      ran.push(`${command.join(" ")} in ${cwd.slice(dir.length + 1)}`);
      write(join(cwd, "helper", "Tool.app"), { "Contents/Info.plist": "<plist/>\n", "Contents/MacOS/tool": "binary\n" });
    };
    const mac = await buildBundledPlugins(dir, join(dir, "out", "mac"), "darwin-arm64", { stage: { get: standIn(bytes), run, log: () => {} } });
    expect(ran).toEqual([`bun scripts/build.ts in ${tool}`]);
    expect(mac.staged).toEqual([{ folder: "moss/plugins/tool/runtime", kind: "fetch" }, { folder: "moss/plugins/tool/helper/Tool.app", kind: "build" }]);
    expect(mac.files.filter((f) => f.startsWith("moss/plugins/tool/"))).toEqual([
      "moss/plugins/tool/bin/tool",
      "moss/plugins/tool/helper/Tool.app/Contents/Info.plist",
      "moss/plugins/tool/helper/Tool.app/Contents/MacOS/tool",
      "moss/plugins/tool/moss.json",
      `moss/plugins/tool/runtime/${FETCH_STAMP}`,
      "moss/plugins/tool/runtime/LICENSE",
      "moss/plugins/tool/runtime/package.json",
      "moss/plugins/tool/runtime/src/cli.mjs",
    ]);
    // A checkout that builds for Linux has no Mac outputs (they're ignored files): take this one's away.
    for (const f of ["runtime", "helper"]) rmSync(join(dir, tool, f), { recursive: true, force: true });
    const linux = await buildBundledPlugins(dir, join(dir, "out", "linux"), "linux-x64", { stage: { get: standIn(bytes), run, log: () => {} } });
    expect([linux.staged, linux.files.filter((f) => f.includes("/runtime/") || f.includes("/helper/"))]).toEqual([[], []]);
    expect(ran.length).toBe(1);
  }, 60_000);

  test("a program of the plugin's own is compiled from its Swift file for a Mac, shipped and signed with no entitlement; elsewhere there is none", async () => {
    const root = temp("moss-stage-program-");
    write(root, {
      "plugins/demo/moss.json": JSON.stringify({ manifest: 1, name: "Demo", engines: { moss: "^1.0.0" } }),
      "plugins/demo/mac/main.swift": "print(1)\n",
      [`plugins/demo/${BUILD_FILE}`]: JSON.stringify({ build: 1, program: { "darwin-arm64": [{ source: "mac/main.swift", out: "bin/tool" }] } }),
    });
    const ran: string[][] = [];
    const run = (command: readonly string[], cwd: string) => { ran.push([...command]); writeFileSync(join(cwd, "bin", "tool"), "program", { mode: 0o755 }); };
    const made = await stagePluginArtifacts(join(root, "plugins/demo"), "darwin-arm64", { run });
    expect(ran).toEqual([["xcrun", "swiftc", "-O", "-gnone", "-swift-version", "5", "-target", "arm64-apple-macosx26.0", "-o", "bin/tool", "mac/main.swift"]]);
    expect(made.staged).toEqual([{ folder: "bin", kind: "build" }]);
    expect(made.executables).toEqual([{ file: "bin/tool", entitlements: [] }]);
    expect(await stagePluginArtifacts(join(root, "plugins/demo"), "windows-x64", { run })).toEqual({ staged: [], executables: [] });
    const refused = (program: unknown) => () => parseBuildFile(JSON.stringify({ build: 1, program }), "f");
    for (const bad of [{ "linux-x64": [{ source: "a.swift", out: "bin/a" }] }, { "darwin-arm64": [] }, { "darwin-arm64": [{ source: "../a.swift", out: "bin/a" }] }, { "darwin-arm64": [{ source: "a.swift", out: "a" }] }]) expect(refused(bad)).toThrow("program.");
  });

  test("one entry for every OS (`all`) stages the same programs on each, still executable in the built tree, and declares none for signing", async () => {
    const bytes = flatArchive(FFMPEG);
    const media = "plugins/moss/plugins/media";
    const dir = repo({
      ".gitignore": "bin/\n.moss-fetch-*/\n",
      "plugins/moss/moss.json": JSON.stringify({ manifest: 1, id: "moss", name: "MOSS" }),
      [`${media}/moss.json`]: JSON.stringify({ manifest: 1, name: "Media" }),
      [`${media}/${BUILD_FILE}`]: JSON.stringify({ build: 1, fetch: { all: [{ url: "https://example.com/ffmpeg.tar.gz", sha256: sha(bytes), into: "bin/ffmpeg", strip: 0 }] } }),
    });
    for (const target of ["darwin-arm64", "linux-x64", "windows-x64"] as const) {
      const out = join(dir, "out", target);
      const built = await buildBundledPlugins(dir, out, target, { stage: { get: standIn(bytes), log: () => {} } });
      expect([target, built.staged, built.executables]).toEqual([target, [{ folder: "moss/plugins/media/bin/ffmpeg", kind: "fetch" }], []]);
      expect([target, modeOf(join(out, "moss/plugins/media/bin/ffmpeg/ffmpeg")), modeOf(join(out, "moss/plugins/media/bin/ffmpeg/ffprobe"))]).toEqual([target, 0o755, 0o755]);
    }
  }, 60_000);
});

describe("tarProgram", () => {
  test("Windows runs its own bsdtar by full path: SystemRoot, then windir, then C:\\Windows", () => {
    expect(tarProgram("win32", { SystemRoot: "C:\\Windows" })).toBe("C:\\Windows\\System32\\tar.exe");
    expect(tarProgram("win32", { windir: "D:\\Win" })).toBe("D:\\Win\\System32\\tar.exe");
    expect(tarProgram("win32", {})).toBe("C:\\Windows\\System32\\tar.exe");
  });
  test("elsewhere it is tar", () => {
    expect(tarProgram("darwin", { SystemRoot: "C:\\Windows" })).toBe("tar");
    expect(tarProgram("linux", {})).toBe("tar");
  });
});
