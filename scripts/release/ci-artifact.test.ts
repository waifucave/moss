// A plugin build file's CI-artifact declaration (scripts/release/plugin-staging.ts): read and checked, staged from an
// injected download, and refused by a real release. No network: the download is a stand-in returning zip bytes.
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parseBuildPackagesArgs } from "../build-packages";
import { allowsCiArtifacts, parseReleaseBuildArgs } from "./build";
import { botCodeSourceProblems, BUILD_FILE, CiArtifactGone, downloadCiArtifact, FETCH_STAMP, parseBuildFile, stagePluginArtifacts, type CiArtifactDecl, type CiArtifactDownload } from "./plugin-staging";

const temps: string[] = [];
afterAll(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });
const temp = (prefix: string) => { const d = mkdtempSync(join(tmpdir(), prefix)); temps.push(d); return d; };
const sha = (b: string | Uint8Array) => createHash("sha256").update(b).digest("hex");

/** A zip of `files` (path -> body), with optional symlinks. */
function zip(files: Record<string, string>, links: Record<string, string> = {}): Uint8Array {
  const dir = temp("moss-ci-zip-");
  for (const [f, body] of Object.entries(files)) { mkdirSync(dirname(join(dir, f)), { recursive: true }); writeFileSync(join(dir, f), body); }
  for (const [at, to] of Object.entries(links)) symlinkSync(to, join(dir, at));
  const r = spawnSync("bsdtar", ["--format", "zip", "-cf", "-", "-C", dir, ...Object.keys(files), ...Object.keys(links)], { maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(String(r.stderr));
  return new Uint8Array(r.stdout);
}

const FILES = { "editor/main.js": "console.log(1)\n", "editor/tool": "#!/bin/sh\n", "LICENSE": "text\n" };
const hashes = (f: Record<string, string>) => Object.fromEntries(Object.entries(f).map(([k, v]) => [k, sha(v)]));
const decl = (over: Record<string, unknown> = {}) => ({ source: "ci-artifact", workflow: "editor.yml", run: 4242, artifact: "editor-build", files: hashes(FILES), into: "runtime", executables: { "editor/tool": { entitlements: ["com.apple.security.cs.allow-jit"] } }, ...over });
const buildFile = (d: unknown, key = "darwin-arm64") => JSON.stringify({ build: 1, fetch: { [key]: [d] } });

/** A plugin folder with a build file declaring `d`. */
function plugin(d: unknown): string {
  const dir = temp("moss-ci-plugin-");
  writeFileSync(join(dir, BUILD_FILE), buildFile(d));
  return dir;
}
/** A stand-in download answering `zipBytes` for a run of `path`; counts its calls. */
function standIn(zipBytes: Uint8Array, path = ".github/workflows/editor.yml") {
  const calls: CiArtifactDecl[] = [];
  const download = async (d: CiArtifactDecl): Promise<CiArtifactDownload> => { calls.push(d); return { workflowPath: path, zip: async () => zipBytes }; };
  return { calls, download };
}
const allFiles = (root: string, rel = ""): string[] => readdirSync(join(root, rel)).flatMap((n) => { const r = rel === "" ? n : `${rel}/${n}`; return statSync(join(root, r)).isDirectory() ? allFiles(root, r) : [r]; }).sort();

describe("parse", () => {
  test("a good declaration parses, keyed per target or all, and a url fetch beside it stays", () => {
    const bf = parseBuildFile(JSON.stringify({ build: 1, fetch: { all: [decl()], "linux-x64": [{ url: "https://example.com/x.tar.gz", sha256: sha("x"), into: "other" }] } }), "t");
    expect(bf.ci.all).toEqual([{ source: "ci-artifact", workflow: "editor.yml", run: 4242, artifact: "editor-build", files: hashes(FILES), into: "runtime", executables: { "editor/tool": { entitlements: ["com.apple.security.cs.allow-jit"] } } }]);
    expect(bf.fetch["linux-x64"]?.[0]?.url).toBe("https://example.com/x.tar.gz");
    expect(bf.fetch.all).toBeUndefined();
  });
  const refused: [string, Record<string, unknown>, string][] = [
    ["a workflow that is not a .yml file", { workflow: "../editor.yml" }, "workflow: a workflow file name ending in .yml"],
    ["a workflow without .yml", { workflow: "editor" }, "workflow: a workflow file name ending in .yml"],
    ["a run that is not a number", { run: "4242" }, "run: a positive integer"],
    ["a run of zero", { run: 0 }, "run: a positive integer"],
    ["a fractional run", { run: 1.5 }, "run: a positive integer"],
    ["an artifact name with a slash", { artifact: "a/b" }, "artifact: the artifact's name"],
    ["no files", { files: {} }, "files: a non-empty object"],
    ["a file path with ..", { files: { "../x": sha("x") } }, "files.../x: a plain relative path"],
    ["an absolute file path", { files: { "/x": sha("x") } }, "files./x: a plain relative path"],
    ["a file path with a backslash", { files: { "a\\b": sha("x") } }, "a plain relative path"],
    ["a sha256 that is not 64 hex digits", { files: { x: "abc" } }, "files.x: 64 lower-case hex digits"],
    ["an into with ..", { into: "../out" }, "into: a folder of the plugin's"],
    ["an unknown field", { url: "https://example.com/x" }, "unknown field url"],
    ["an executable that is not among the files", { executables: { nope: {} } }, "executables.nope: not among the files"],
  ];
  for (const [name, over, why] of refused) {
    test(`${name} is refused with its reason`, () => {
      expect(() => parseBuildFile(buildFile(decl(over)), "t")).toThrow(why);
    });
  }
  test("a source that is neither url nor ci-artifact is refused, and a declaration without one stays a url fetch", () => {
    expect(() => parseBuildFile(buildFile(decl({ source: "release" })), "t")).toThrow("source: url (the default) or ci-artifact");
    expect(() => parseBuildFile(buildFile({ workflow: "editor.yml", run: 1 }), "t")).toThrow("url: an https URL");
  });
  test("an artifact's folder may not overlap another fetch's", () => {
    expect(() => parseBuildFile(JSON.stringify({ build: 1, fetch: { all: [decl(), { url: "https://example.com/x", sha256: sha("x"), into: "runtime/sub" }] } }), "t")).toThrow("overlap");
  });
});

describe("stage", () => {
  test("every file matching is placed under `into` with the stamp, the program runnable and declared for signing", async () => {
    const dir = plugin(decl());
    const { calls, download } = standIn(zip(FILES));
    const out = await stagePluginArtifacts(dir, "darwin-arm64", { allowCiArtifacts: true, ciArtifact: download });
    expect(calls.length).toBe(1);
    expect(out.staged).toEqual([{ folder: "runtime", kind: "fetch" }]);
    expect(out.executables).toEqual([{ file: "runtime/editor/tool", entitlements: ["com.apple.security.cs.allow-jit"] }]);
    expect(allFiles(join(dir, "runtime"))).toEqual([FETCH_STAMP, "LICENSE", "editor/main.js", "editor/tool"].sort());
    expect(readFileSync(join(dir, "runtime", "editor", "main.js"), "utf8")).toBe(FILES["editor/main.js"]);
    expect(statSync(join(dir, "runtime", "editor", "tool")).mode & 0o777).toBe(0o755);
    expect(JSON.parse(readFileSync(join(dir, "runtime", FETCH_STAMP), "utf8"))).toEqual({ source: "ci-artifact", workflow: "editor.yml", run: 4242, artifact: "editor-build", files: hashes(FILES) });
    expect(readdirSync(dir).filter((n) => n.startsWith(".moss-fetch-"))).toEqual([]);
  });

  test("one wrong SHA-256 is refused and nothing is placed (what was there stays)", async () => {
    const dir = plugin(decl({ files: { ...hashes(FILES), LICENSE: sha("other") } }));
    mkdirSync(join(dir, "runtime"));
    writeFileSync(join(dir, "runtime", "old.txt"), "old\n");
    await expect(stagePluginArtifacts(dir, "darwin-arm64", { allowCiArtifacts: true, ciArtifact: standIn(zip(FILES)).download })).rejects.toThrow(`LICENSE of the artifact editor-build: SHA-256 ${sha(FILES.LICENSE)}`);
    expect(allFiles(join(dir, "runtime"))).toEqual(["old.txt"]);
  });

  test("a listed file the artifact lacks is refused, nothing placed", async () => {
    const dir = plugin(decl());
    const { LICENSE: _gone, ...rest } = FILES;
    await expect(stagePluginArtifacts(dir, "darwin-arm64", { allowCiArtifacts: true, ciArtifact: standIn(zip(rest)).download })).rejects.toThrow("has no LICENSE, which the build file lists");
    expect(existsSync(join(dir, "runtime"))).toBe(false);
  });

  test("a file the build file does not list is refused, nothing placed", async () => {
    const dir = plugin(decl());
    await expect(stagePluginArtifacts(dir, "darwin-arm64", { allowCiArtifacts: true, ciArtifact: standIn(zip({ ...FILES, "extra/payload.bin": "x" })).download })).rejects.toThrow("holds extra/payload.bin, which the build file does not list");
    expect(existsSync(join(dir, "runtime"))).toBe(false);
  });

  test("a symlink in the artifact is refused, nothing placed", async () => {
    const dir = plugin(decl());
    await expect(stagePluginArtifacts(dir, "darwin-arm64", { allowCiArtifacts: true, ciArtifact: standIn(zip(FILES, { link: "LICENSE" })).download })).rejects.toThrow("holds a symlink, link");
    expect(existsSync(join(dir, "runtime"))).toBe(false);
  });

  test("a run of another workflow is refused, nothing placed", async () => {
    const dir = plugin(decl());
    await expect(stagePluginArtifacts(dir, "darwin-arm64", { allowCiArtifacts: true, ciArtifact: standIn(zip(FILES), ".github/workflows/ci.yml").download })).rejects.toThrow("run 4242 is not a run of editor.yml");
    expect(existsSync(join(dir, "runtime"))).toBe(false);
  });

  test("a workflow path with a ref suffix still names its file", async () => {
    const dir = plugin(decl());
    await stagePluginArtifacts(dir, "darwin-arm64", { allowCiArtifacts: true, ciArtifact: standIn(zip(FILES), ".github/workflows/editor.yml@refs/heads/main").download });
    expect(existsSync(join(dir, "runtime", "LICENSE"))).toBe(true);
  });

  test("an artifact that expired says so plainly, no fallback", async () => {
    const dir = plugin(decl());
    const gone = async (d: CiArtifactDecl): Promise<CiArtifactDownload> => { throw new CiArtifactGone(`the artifact ${d.artifact} of run ${d.run} (${d.workflow}) is expired or gone: dispatch ${d.workflow} again and pin the new run`); };
    await expect(stagePluginArtifacts(dir, "darwin-arm64", { allowCiArtifacts: true, ciArtifact: gone })).rejects.toThrow("the artifact editor-build of run 4242 (editor.yml) is expired or gone: dispatch editor.yml again and pin the new run");
  });

  test("another target stages nothing from it", async () => {
    const dir = plugin(decl());
    const { calls, download } = standIn(zip(FILES));
    const out = await stagePluginArtifacts(dir, "linux-x64", { allowCiArtifacts: true, ciArtifact: download });
    expect([calls.length, out.staged]).toEqual([0, []]);
  });
});

describe("the real release", () => {
  test("refuses a CI artifact before any download; with the switch on, a dry run, test build and the like stage it", async () => {
    const dir = plugin(decl());
    const { calls, download } = standIn(zip(FILES));
    await expect(stagePluginArtifacts(dir, "darwin-arm64", { ciArtifact: download })).rejects.toThrow("a release ships nothing from a CI artifact (it expires): host it and pin a url + sha256");
    await expect(stagePluginArtifacts(dir, "darwin-arm64", { allowCiArtifacts: false, ciArtifact: download })).rejects.toThrow("host it and pin a url + sha256");
    expect(calls.length).toBe(0);
    expect(existsSync(join(dir, "runtime"))).toBe(false);
    await stagePluginArtifacts(dir, "darwin-arm64", { allowCiArtifacts: true, ciArtifact: download });
    expect(calls.length).toBe(1);
  });

  test("release/build allows it for a test build, sign-only and dev-signed, never --sign", () => {
    const allows = (...argv: string[]) => allowsCiArtifacts(parseReleaseBuildArgs(argv, "darwin", "arm64"));
    expect(allows("--sign")).toBe(false);
    expect(allows("--sign", "--channel", "beta")).toBe(false);
    expect(allows("--test-build")).toBe(true);
    expect(allows("--sign", "--no-notarize")).toBe(true);
    expect(allows()).toBe(false);
    expect(allows("--dry-run")).toBe(false);
    expect(allows("--sign", "--dry-run")).toBe(false);
    expect(allows("--sign-dev", "--channel", "beta")).toBe(true);
  });
  test("a plain unsigned build refuses without --allow-ci-artifacts and accepts with it", () => {
    const allows = (...argv: string[]) => allowsCiArtifacts(parseReleaseBuildArgs(argv, "darwin", "arm64"));
    expect(allows("--channel", "beta")).toBe(false);
    expect(allows()).toBe(false);
    expect(allows("--allow-ci-artifacts")).toBe(true);
  });
  test("--sign refuses even with --allow-ci-artifacts", () => {
    const allows = (...argv: string[]) => allowsCiArtifacts(parseReleaseBuildArgs(argv, "darwin", "arm64"));
    expect(allows("--sign", "--allow-ci-artifacts")).toBe(false);
    expect(allows("--sign", "--no-notarize", "--allow-ci-artifacts")).toBe(true);
  });
  test("build-packages refuses by default and allows with the flag", () => {
    expect(parseBuildPackagesArgs(["--arch", "x64"], "x64").allowCiArtifacts).not.toBe(true);
    expect(parseBuildPackagesArgs(["--arch", "x64", "--allow-ci-artifacts"], "x64").allowCiArtifacts).toBe(true);
  });
});

describe("a url fetch is unchanged", () => {
  test("a declaration without `source` is still a url fetch and its folder counts for botCode", () => {
    const bf = parseBuildFile(JSON.stringify({ build: 1, fetch: { all: [{ url: "https://example.com/x.tar.gz", sha256: sha("x"), into: "bin" }] } }), "t");
    expect(bf.fetch.all?.[0]).toEqual({ url: "https://example.com/x.tar.gz", sha256: sha("x"), into: "bin", format: "tar.gz" });
    expect(bf.ci).toEqual({});
  });
  test("a ci artifact's folder is a place botCode may name", () => {
    const dir = plugin(decl());
    writeFileSync(join(dir, "moss.json"), JSON.stringify({ manifest: 1, name: "P", botCode: ["runtime"] }));
    expect(botCodeSourceProblems(dir, "p", new Set())).toEqual([]);
  });
});

describe("the download through the API", () => {
  const d = decl() as unknown as CiArtifactDecl;
  const route = (table: Record<string, () => Response>, seen: { url: string; auth: boolean }[] = []): typeof fetch =>
    (async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      seen.push({ url: u, auth: new Headers(init?.headers).has("authorization") });
      const hit = Object.entries(table).find(([k]) => u.startsWith(k));
      return hit ? hit[1]() : new Response("no", { status: 404 });
    }) as typeof fetch;
  const api = "https://api.github.com/repos/o/r/actions";
  const bytes = zip(FILES);
  const found = { artifacts: [{ name: "other", expired: false, archive_download_url: "x" }, { name: "editor-build", expired: false, archive_download_url: `${api}/artifacts/9/zip` }] };

  test("finds the artifact by name, sends the token to the API only, and follows the storage redirect without it", async () => {
    const seen: { url: string; auth: boolean }[] = [];
    const get = route({
      [`${api}/runs/4242/artifacts`]: () => Response.json(found),
      [`${api}/runs/4242`]: () => Response.json({ path: ".github/workflows/editor.yml" }),
      [`${api}/artifacts/9/zip`]: () => new Response(null, { status: 302, headers: { location: "https://storage.example/blob" } }),
      "https://storage.example/blob": () => new Response(new Uint8Array(bytes).buffer as ArrayBuffer),
    }, seen);
    const got = await downloadCiArtifact(d, { repo: "o/r", token: "dummy-token", get });
    expect(got.workflowPath).toBe(".github/workflows/editor.yml");
    expect(seen.length).toBe(2); // the zip is not asked for until the workflow has been checked
    expect(sha(await got.zip())).toBe(sha(bytes));
    expect(seen.map((s) => [s.url.replace(api, ""), s.auth])).toEqual([["/runs/4242", true], ["/runs/4242/artifacts?per_page=100&page=1", true], ["/artifacts/9/zip", true], ["https://storage.example/blob", false]]);
  });
  test("pages through the run's artifacts to find it", async () => {
    const filler = Array.from({ length: 100 }, (_, i) => ({ name: `f${i}`, expired: false, archive_download_url: "x" }));
    const seen: { url: string; auth: boolean }[] = [];
    const get = ((url: string | URL | Request) => {
      const u = String(url);
      seen.push({ url: u, auth: true });
      if (u.endsWith("/runs/4242")) return Promise.resolve(Response.json({ path: ".github/workflows/editor.yml" }));
      if (u.endsWith("page=1")) return Promise.resolve(Response.json({ artifacts: filler }));
      if (u.endsWith("page=2")) return Promise.resolve(Response.json(found));
      return Promise.resolve(new Response("no", { status: 404 }));
    }) as typeof fetch;
    await downloadCiArtifact(d, { repo: "o/r", token: "t", get });
    expect(seen.length).toBe(3);
  });
  test("a run of another workflow is refused before the zip is downloaded", async () => {
    const dir = plugin(decl());
    let zipAsked = 0;
    const download = async (): Promise<CiArtifactDownload> => ({ workflowPath: ".github/workflows/ci.yml", zip: async () => { zipAsked++; return zip(FILES); } });
    await expect(stagePluginArtifacts(dir, "darwin-arm64", { allowCiArtifacts: true, ciArtifact: download })).rejects.toThrow("is not a run of editor.yml");
    expect(zipAsked).toBe(0);
  });
  test("a missing, expired or 410 artifact is the plain gone error", async () => {
    const plain = "the artifact editor-build of run 4242 (editor.yml) is expired or gone: dispatch editor.yml again and pin the new run";
    const run = { [`${api}/runs/4242`]: () => Response.json({ path: ".github/workflows/editor.yml" }) };
    await expect(downloadCiArtifact(d, { repo: "o/r", token: "t", get: route({ ...run, [`${api}/runs/4242/artifacts`]: () => Response.json({ artifacts: [] }) }) })).rejects.toThrow(plain);
    await expect(downloadCiArtifact(d, { repo: "o/r", token: "t", get: route({ ...run, [`${api}/runs/4242/artifacts`]: () => Response.json({ artifacts: [{ ...found.artifacts[1], expired: true }] }) }) })).rejects.toThrow(plain);
    await expect(downloadCiArtifact(d, { repo: "o/r", token: "t", get: route({ ...run, [`${api}/runs/4242/artifacts`]: () => Response.json(found), [`${api}/artifacts/9/zip`]: () => new Response("", { status: 410 }) }) })).rejects.toThrow(plain);
    await expect(downloadCiArtifact(d, { repo: "o/r", token: "t", get: route({}) })).rejects.toThrow(plain);
  });
});
