import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { carriesLocalModel, LOCAL_MODEL_IDENTIFIER, localModelNativeFiles, localModelNotice, localModelProblems, stageLocalModel } from "./local-model";
import { localEngineStager } from "../packages/core/src/local-model/sdk";
import { CORE_IDENTIFIERS } from "./bundled-binaries";

const temps: string[] = [];
afterAll(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });
const temp = (): string => { const d = mkdtempSync(join(tmpdir(), "moss-local-model-")); temps.push(d); return d; };

function staged(dir: string, manifest = "{}"): string {
  mkdirSync(join(dir, "engine"), { recursive: true });
  mkdirSync(join(dir, "model"), { recursive: true });
  for (const f of ["engine/llama-server", "engine/libggml.1.3.0.dylib", "engine/LICENSE", "model/small.gguf", "model/LICENSE"]) writeFileSync(join(dir, f), f);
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

  test.skipIf(localEngineStager() !== undefined)("until the runtime with the engine is pinned, a folder staged beforehand is taken, whole or not at all", async () => {
    const before = staged(join(temp(), "local-model"));
    const dir = join(temp(), "local-model");
    expect(await stageLocalModel(dir, "darwin-arm64", () => {}, { MOSS_LOCAL_MODEL_STAGED: before })).toBe(true);
    expect(localModelProblems(dir, "darwin-arm64")).toEqual([]);
    rmSync(join(before, "model/LICENSE"));
    await expect(stageLocalModel(join(temp(), "local-model"), "darwin-arm64", () => {}, { MOSS_LOCAL_MODEL_STAGED: before })).rejects.toThrow("the model's licence text is missing");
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
