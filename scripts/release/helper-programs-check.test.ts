// The helper-programs check of a built tree (scripts/release/helper-programs-check.ts), on fakes: no program is started.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { declaredFor } from "./plugin-staging";
import { composeTree, denoProblems, fetchModeRefusal, folderBytes, median, packagedDeno, pendingExecutables, pendingFetches, pinnedVersions, startCost, startedProblems, versionProblems, type Run } from "./helper-programs-check";
import { helperPaths } from "../../plugins/moss/plugins/web/src/extract/programs";

// MOSS's tree top only: the child plugins' own build files (opensky's runtime) are not the helpers'.
const top = (t: Parameters<typeof declaredFor>[1]) => declaredFor(resolve(import.meta.dir, "..", "..", "plugins", "moss"), t).filter((u) => u.base === "");

describe("the build file's pins, as the check reads them", () => {
  test("plugins/moss/moss.build.json stages deno and ffmpeg for every target, each in its own folder under bin/, and yt-dlp not at all", () => {
    const into = (t: Parameters<typeof declaredFor>[1]) => top(t).flatMap((u) => u.fetches.map((f) => `${u.base}${f.into}`));
    for (const t of ["darwin-arm64", "linux-x64", "linux-arm64", "windows-x64"] as const) expect(into(t)).toEqual(["bin/deno", "bin/ffmpeg"]);
  });

  test("yt-dlp's pins wait in scripts/release/yt-dlp-pending.json: the same four targets, its licence texts for all, and the macOS entitlement", () => {
    const root = resolve(import.meta.dir, "..", "..");
    const names = (t: Parameters<typeof pendingFetches>[1]) => pendingFetches(root, t).map((d) => `${d.into}/${d.name}`);
    expect(names("darwin-arm64")).toEqual(["licenses/yt-dlp/THIRD_PARTY_LICENSES.txt", "licenses/pyinstaller/COPYING.txt", "bin/yt-dlp/yt-dlp_macos"]);
    expect(names("linux-x64")).toEqual(["licenses/yt-dlp/THIRD_PARTY_LICENSES.txt", "licenses/pyinstaller/COPYING.txt", "bin/yt-dlp/yt-dlp"]);
    expect(names("linux-arm64").at(-1)).toBe("bin/yt-dlp/yt-dlp");
    expect(names("windows-x64").at(-1)).toBe("bin/yt-dlp/yt-dlp.exe");
    expect(pendingExecutables(pendingFetches(root, "darwin-arm64"))).toEqual([{ file: "moss/bin/yt-dlp/yt-dlp_macos", entitlements: ["com.apple.security.cs.disable-library-validation"] }]);
    // Every pin is a pinned release's asset: yt-dlp's tag, the PyInstaller tag its build list names.
    expect(pinnedVersions(pendingFetches(root, "linux-x64").map((d) => d.url)).ytDlp).toBe("2026.12.06");
  });

  test("composeTree copies the built tree's bin/ and fetches the pins into the copy as the staging does, checking each digest", async () => {
    const built = mkdtempSync(join(tmpdir(), "moss-helper-built-"));
    try {
      mkdirSync(join(built, "bin", "deno"), { recursive: true });
      writeFileSync(join(built, "bin", "deno", "deno"), "deno bytes");
      const bytes = new TextEncoder().encode("yt-dlp bytes");
      const sha = createHash("sha256").update(bytes).digest("hex");
      const get = (async () => new Response(bytes)) as unknown as typeof fetch;
      const decl = { url: "https://example.invalid/yt-dlp", sha256: sha, into: "bin/yt-dlp", format: "file" as const, name: "yt-dlp", executables: { "yt-dlp": {} } };
      const c = await composeTree(built, [decl], get);
      try {
        expect(readFileSync(join(c.tree, "bin", "deno", "deno"), "utf8")).toBe("deno bytes");
        expect(readFileSync(join(c.tree, "bin", "yt-dlp", "yt-dlp"), "utf8")).toBe("yt-dlp bytes");
        expect(statSync(join(c.tree, "bin", "yt-dlp", "yt-dlp")).mode & 0o111).not.toBe(0);
        // The built tree itself is left as it was.
        expect(existsSync(join(built, "bin", "yt-dlp"))).toBe(false);
      } finally { c.done(); }
      await expect(composeTree(built, [{ ...decl, sha256: "0".repeat(64) }], get)).rejects.toThrow(/SHA-256/);
    } finally {
      rmSync(built, { recursive: true, force: true });
    }
  });

  test("the deno notices workflow reads the same deno release the build file pins", () => {
    const urls = top("linux-x64").flatMap((u) => u.fetches.map((f) => f.url));
    const workflow = readFileSync(resolve(import.meta.dir, "..", "..", ".github", "workflows", "deno-notices.yml"), "utf8");
    expect(/^\s+DENO_TAG: (v\S+)$/m.exec(workflow)?.[1]).toBe(`v${pinnedVersions(urls).deno}`);
  });

  test("the pinned yt-dlp and deno releases come from the URLs", () => {
    const urls = top("linux-x64").flatMap((u) => u.fetches.map((f) => f.url));
    expect(pinnedVersions(urls)).toEqual({ deno: "2.9.9" });
    expect(pinnedVersions([...urls, "https://github.com/yt-dlp/yt-dlp/releases/download/2026.12.06/yt-dlp_linux"])).toEqual({ ytDlp: "2026.12.06", deno: "2.9.9" });
    expect(pinnedVersions([])).toEqual({});
  });
});

describe("the version rows", () => {
  const p = helperPaths("/t/moss", "linux");
  const prog = { ytDlp: p.ytDlp, jsRuntime: p.jsRuntime, ffmpegDir: p.ffmpegDir };
  const want = { ytDlp: "2026.12.06", deno: "2.9.9" };
  const ok = (over: Record<string, { status?: number; out: string }> = {}): Run => (cmd) => {
    const name = cmd[0]!.split("/").pop()!;
    const o = over[name];
    if (o !== undefined) return { status: o.status ?? 0, out: o.out };
    return { status: 0, out: ({ "yt-dlp": "2026.12.06\n", deno: "deno 2.9.9 (stable, release, x86_64-unknown-linux-gnu)\nv8 1\n", ffmpeg: "ffmpeg version 9.1\n", ffprobe: "ffprobe version 9.1\n" } as Record<string, string>)[name] ?? "" };
  };

  test("each helper answering its pinned version passes, and the lines are logged", () => {
    const lines: string[] = [];
    expect(versionProblems(prog, "linux", ok(), want, (l) => lines.push(l))).toEqual([]);
    expect(lines.length).toBe(4);
    expect(lines[0]).toContain("2026.12.06");
  });

  test("another yt-dlp or deno release, a helper that does not run and an odd ffmpeg are each named", () => {
    expect(versionProblems(prog, "linux", ok({ "yt-dlp": { out: "2026.11.01\n" } }), want)).toEqual(["yt-dlp --version prints 2026.11.01, not 2026.12.06"]);
    expect(versionProblems(prog, "linux", ok({ deno: { out: "deno 2.8.0 (x)\n" } }), want)).toEqual(["deno --version prints deno 2.8.0 (x), not deno 2.9.9"]);
    expect(versionProblems(prog, "linux", ok({ ffprobe: { status: 126, out: "permission denied" } }), want)).toEqual(["ffprobe -version did not run"]);
    expect(versionProblems(prog, "linux", ok({ ffmpeg: { out: "something else\n" } }), want)).toEqual(["ffmpeg -version prints something else"]);
  });

  test("on Windows the ffmpeg programs are .exe", () => {
    const seen: string[] = [];
    versionProblems(helperPaths("C:/t/moss", "win32"), "win32", (cmd) => { seen.push(cmd[0]!); return { status: 0, out: "x" }; }, {});
    expect(seen.map((s) => s.split(/[\\/]/).pop())).toEqual(["yt-dlp.exe", "deno.exe", "ffmpeg.exe", "ffprobe.exe"]);
  });
});

describe("deno as its publisher signed it", () => {
  const shown = (team: string) => ["Identifier=deno", "CodeDirectory v=20500 size=1 flags=0x10000(runtime) hashes=1+7 location=embedded", "Authority=Developer ID Application: Example (PUBL123456)", "Timestamp=Dec 1, 2026 at 10:00:00", `TeamIdentifier=${team}`].join("\n");
  const run = (team: string, strict = 0): Run => (cmd) => (cmd[1] === "-dvvv" ? { status: 0, out: shown(team) } : { status: strict, out: strict === 0 ? "valid on disk" : "invalid" });

  test("the declared team, a Developer ID, a timestamp, the runtime and --verify --strict pass, and no dump is printed", () => {
    const lines: string[] = [];
    expect(denoProblems("/t/moss", run("PUBL123456"), "PUBL123456", (l) => lines.push(l))).toEqual([]);
    expect(lines).toEqual([]);
  });

  test("another team, a refused seal, and no declaration are each named", () => {
    expect(denoProblems("/t/moss", run("OTHER12345"), "PUBL123456", () => {})).toEqual(["bin/deno/deno is signed by team OTHER12345, not PUBL123456"]);
    expect(denoProblems("/t/moss", run("PUBL123456", 1), "PUBL123456", () => {}).length).toBe(1);
    expect(denoProblems("/t/moss", run("PUBL123456"), undefined, () => {})).toEqual(["moss.build.json declares no publisher signature for bin/deno/deno"]);
  });
});

test("the fetching mode is refused off a CI runner, and --packaged is not", () => {
  expect(fetchModeRefusal({})).toContain("CI runner only");
  expect(fetchModeRefusal({ GITHUB_ACTIONS: "" })).toContain("GITHUB_ACTIONS is not set");
  expect(fetchModeRefusal({ GITHUB_ACTIONS: "true" })).toBeUndefined();
  const run = (...args: string[]) => spawnSync(process.execPath, [join(import.meta.dir, "helper-programs-check.ts"), ...args], { encoding: "utf8", env: { PATH: process.env.PATH ?? "" } });
  const r = run("/nonexistent/plugins");
  expect([r.status, r.stderr]).toEqual([2, expect.stringContaining("helper-check: refused:")]);
});

describe("deno in a packaged macOS app", () => {
  const app = () => {
    const root = mkdtempSync(join(tmpdir(), "moss-packaged-"));
    const dir = join(root, "MOSS Code.app", "Contents", "Resources", "plugins", "moss", "bin", "deno");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "deno"), "x");
    return { root, path: join(root, "MOSS Code.app") };
  };
  const fake = (team: string, strict = 0, version = 0): Run => (cmd) =>
    cmd[1] === "-dvvv" ? { status: 0, out: `Identifier=deno\nTeamIdentifier=${team}\n` } : cmd[1] === "--verify" ? { status: strict, out: "" } : { status: version, out: "deno 2.9.9" };

  test("the line names the app, the team and the two booleans, and nothing else", () => {
    const a = app();
    try {
      expect(packagedDeno(a.path, fake("PUBL123456"), "PUBL123456")).toEqual({ line: "packaged MOSS Code: deno team=PUBL123456 verify-strict=true version-exit0=true", problems: [] });
    } finally { rmSync(a.root, { recursive: true, force: true }); }
  });

  test("another team, a refused seal, a version that fails, no declaration and no deno are each a problem", () => {
    const a = app();
    try {
      expect(packagedDeno(a.path, fake("OTHER12345"), "PUBL123456").problems).toEqual(["MOSS Code.app's bin/deno/deno is signed by team OTHER12345, not PUBL123456"]);
      expect(packagedDeno(a.path, fake("PUBL123456", 1), "PUBL123456")).toEqual({ line: "packaged MOSS Code: deno team=PUBL123456 verify-strict=false version-exit0=true", problems: ["codesign --verify --strict refuses MOSS Code.app's bin/deno/deno"] });
      expect(packagedDeno(a.path, fake("PUBL123456", 0, 1), "PUBL123456").problems).toEqual(["MOSS Code.app's bin/deno/deno --version did not exit 0"]);
      expect(packagedDeno(a.path, fake("PUBL123456"), undefined).problems).toEqual(["moss.build.json declares no publisher signature for bin/deno/deno"]);
      expect(packagedDeno(join(a.root, "Other.app"), fake("PUBL123456"), "PUBL123456").problems).toEqual(["Other.app carries no bin/deno/deno"]);
    } finally { rmSync(a.root, { recursive: true, force: true }); }
  });
});

test("a helper folder's size is its files' bytes", () => {
  const dir = mkdtempSync(join(tmpdir(), "moss-helper-size-"));
  try {
    mkdirSync(join(dir, "a", "b"), { recursive: true });
    writeFileSync(join(dir, "a", "x"), "12345");
    writeFileSync(join(dir, "a", "b", "y"), "123");
    expect(folderBytes(dir)).toBe(8);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("the start cost and the started rows", () => {
  test("the median is the middle number, and the mean of the two middle ones for an even count", () => {
    expect(median([5, 1, 3])).toBe(3);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(Number.isNaN(median([]))).toBe(true);
  });

  test("a command's start cost counts five runs after the first, and carries a failing exit", () => {
    let t = 0;
    const steps = [900, 1100, 1000, 1200, 1050, 980];
    let i = 0;
    // The clock is read before and after each run and moves by the run's length.
    const run: Run = () => { t += steps[i++]!; return { status: 0, out: "" }; };
    const cost = startCost(["x"], run, 5, () => t);
    expect(cost.first).toBe(900);
    expect(cost.runs).toEqual([1100, 1000, 1200, 1050, 980]);
    expect(cost.median).toBe(1050);
    expect(cost.status).toBe(0);
    expect(startCost(["x"], () => ({ status: 3, out: "" }), 2, () => 0).status).toBe(3);
  });

  test("the copy's programs are held to their versions, unfenced and under the fence; a refusal under the fence is quoted verbatim", () => {
    const answer = (cmd: readonly string[]) => {
      const name = cmd.at(-2)!.split("/").pop()!;
      return { status: 0, out: ({ yt_dlp_macos: "2026.12.06\n", deno: "deno 2.9.9 (stable, release, aarch64-apple-darwin)\n", ffmpeg: "ffmpeg version 9.1\n", ffprobe: "ffprobe version 9.1\n" } as Record<string, string>)[name.replace(/-/g, "_")] ?? "" };
    };
    const lines: string[] = [];
    const ok = startedProblems("/t/moss", "darwin", (cmd) => answer(cmd), { ytDlp: "2026.12.06", deno: "2.9.9" }, (cmd) => ({ cmd: [...cmd], env: {} }), (l) => lines.push(l));
    expect(ok).toEqual([]);
    expect(lines.filter((l) => l.includes("under the web plugin's fence")).length).toBe(4);
    expect(lines.some((l) => l.startsWith("start cost of yt-dlp --version, under the fence"))).toBe(true);
    const refused = startedProblems("/t/moss", "darwin", (cmd) => (cmd[0] === "/fenced" ? { status: 1, out: "sandbox-exec: deny file-map-executable /tmp/_MEI1/libpython.dylib\n" } : answer(cmd)), {}, (cmd) => ({ cmd: ["/fenced", ...cmd], env: {} }), () => {});
    expect(refused[0]).toBe(`yt-dlp --version under the web plugin's fence exits 1; its output, verbatim: sandbox-exec: deny file-map-executable /tmp/_MEI1/libpython.dylib`);
  });
});
