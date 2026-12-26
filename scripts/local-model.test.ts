import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { LOCAL_MODEL_RELEASE, MOSS_LOCAL_MODEL } from "../packages/core/src/local-model/model";
import { releaseArgs, releaseFiles, releaseNotes } from "./ci/local-model-release";
import { carriesLocalModel, LOCAL_MODEL_IDENTIFIER, LOCAL_MODEL_LICENSE, localModelNativeFiles, localModelNotice, localModelProblems, stageLocalModel } from "./local-model";
import { CORE_IDENTIFIERS } from "./bundled-binaries";

const temps: string[] = [];
afterAll(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });
const temp = (): string => { const d = mkdtempSync(join(tmpdir(), "moss-local-model-")); temps.push(d); return d; };

function staged(dir: string, manifest = "{}"): string {
  mkdirSync(join(dir, "engine"), { recursive: true });
  mkdirSync(join(dir, "model"), { recursive: true });
  for (const f of ["engine/llama-server", "engine/libggml.1.3.0.dylib", "engine/LICENSE"]) writeFileSync(join(dir, f), f);
  copyFileSync(LOCAL_MODEL_LICENSE, join(dir, "model/LICENSE"));
  chmodSync(join(dir, "engine/llama-server"), 0o755);
  if (process.platform !== "win32") symlinkSync("libggml.1.3.0.dylib", join(dir, "engine/libggml.dylib"));
  writeFileSync(join(dir, "THIRD-PARTY.md"), "");
  writeFileSync(join(dir, "local-model.json"), manifest);
  return dir;
}

describe("the local model in a build", () => {
  test("a build told to leave it out has none and says so", async () => {
    const said: string[] = [];
    const dir = join(temp(), "local-model");
    expect(carriesLocalModel({ MOSS_LOCAL_MODEL: "off" })).toBe(false);
    expect(await stageLocalModel(dir, "linux-x64", (l) => said.push(l), { MOSS_LOCAL_MODEL: "off" })).toBe(false);
    expect(said).toEqual(["the local model is left out of this build (MOSS_LOCAL_MODEL=off)"]);
    expect(existsSync(dir)).toBe(false);
  });

  test("a folder is whole with its engine, its manifest and both licence texts, and each missing one is named", () => {
    const dir = staged(join(temp(), "local-model"));
    expect(localModelProblems(dir, "darwin-arm64")).toEqual([]);
    rmSync(join(dir, "engine/LICENSE"));
    rmSync(join(dir, "model/LICENSE"));
    rmSync(join(dir, "local-model.json"));
    expect(localModelProblems(dir, "darwin-arm64")).toEqual(["the engine's licence text is missing", "the model's licence text is missing", "local-model.json is missing"]);
    expect(localModelProblems(join(dir, "nowhere"), "darwin-arm64")[0]).toContain("isn't there");
  });

  test("the model itself is never in a build, and its licence text is its maker's own", () => {
    const dir = staged(join(temp(), "local-model"));
    writeFileSync(join(dir, "model/small.gguf"), "");
    writeFileSync(join(dir, "model/LICENSE"), "another text");
    expect(localModelProblems(dir, "darwin-arm64")).toEqual(["the model's licence text isn't its maker's", "it holds the model itself (small.gguf), which is downloaded"]);
    const text = readFileSync(LOCAL_MODEL_LICENSE);
    expect([text.length, createHash("sha256").update(text).digest("hex")]).toEqual([MOSS_LOCAL_MODEL.license.file.bytes, MOSS_LOCAL_MODEL.license.file.sha256]);
  });

  test("its release: a pre-release that is never the latest one, the files it holds, from whom, under which licence and unchanged", () => {
    expect(releaseArgs("/d", "/d/notes.md")).toEqual(["release", "create", LOCAL_MODEL_RELEASE.tag, "--repo", "waifucave/moss", "--target", "main", "--prerelease", "--latest=false",
      "--title", "LFM3-VL 2B: the files of MOSS's local model", "--notes-file", "/d/notes.md", ...releaseFiles.map((f) => join("/d", f.name))]);
    const notes = releaseNotes();
    for (const f of releaseFiles) {
      expect(f.url).toBe(`https://github.com/waifucave/moss/releases/download/${LOCAL_MODEL_RELEASE.tag}/${f.name}`);
      expect(f.bytes).toBeLessThan(2 * 1024 ** 3);
      expect(notes).toContain(`| \`${f.name}\` | ${f.bytes} | \`${f.sha256}\` |`);
    }
    for (const said of ["Liquid AI", MOSS_LOCAL_MODEL.revision, "byte for byte", MOSS_LOCAL_MODEL.license.name, MOSS_LOCAL_MODEL.license.url]) expect(notes).toContain(said);
    // No version number in its tag: nothing that looks for a version of MOSS takes it for one.
    expect(LOCAL_MODEL_RELEASE.tag).not.toMatch(/^v?\d/);
  });

  test("the build says what each part is, under which licence and from where", () => {
    const text = localModelNotice(JSON.stringify({
      engine: { name: "llama.cpp", version: "1.2.0", tag: "b1" },
      model: { displayName: "Small", repository: "maker/small", revision: "abc", license: { name: "The Licence", url: "https://example.com/licence" }, weights: { name: "small.gguf" }, vision: { name: "eyes.gguf" } },
    }));
    for (const said of ["llama.cpp 1.2.0", "MIT", "small.gguf, eyes.gguf", "The Licence", "maker/small/tree/abc", "https://example.com/licence"]) expect(text).toContain(said);
  });

  test.skipIf(process.platform === "win32")("on macOS its program and libraries are signed under an identifier of their own, the server last, links and texts not at all", () => {
    expect(localModelNativeFiles(staged(join(temp(), "local-model")))).toEqual(["engine/libggml.1.3.0.dylib", "engine/llama-server"]);
    expect(CORE_IDENTIFIERS as readonly string[]).not.toContain(LOCAL_MODEL_IDENTIFIER);
  });
});
