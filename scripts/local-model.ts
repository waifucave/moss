// The local model's files in a build: the engine the agent runtime pins and the model MOSS brings (packages/core/src/local-model/model.ts), each
// file by address and SHA-256 from its maker's own repository, staged as a resources folder of its own, `local-model`, beside
// `daemon` and `plugins` in both apps (packages/core/src/local-model/where.ts finds it there):
//
//   local-model/engine/llama-server[.exe]   llama.cpp's server, the libraries it loads and its licence texts (MIT and its parts')
//   local-model/model/*.gguf, LICENSE       the model's weights and its licence text
//   local-model/THIRD-PARTY.md              what each is, its licence and the address it came from
//   local-model/local-model.json            which they are, written last by the runtime's stager
//
// A runtime without the engine stages nothing and says so.
// `MOSS_LOCAL_MODEL_CACHE` names a folder the downloads are kept in between builds (default: beside the stage).
// `MOSS_LOCAL_MODEL=off` builds without it (a quick build, a job that doesn't look at it), said in one line.
//
// macOS: every program and library in it is signed under one identifier of its own with the hardened runtime and no entitlements
// (library validation then takes them, all being of one team), before the app is sealed over them.
import { cpSync, existsSync, lstatSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MOSS_LOCAL_MODEL } from "../packages/core/src/local-model/model";
import { localEngineStager } from "../packages/core/src/local-model/sdk";
import { LOCAL_MODEL_FOLDER } from "../packages/core/src/local-model/where";
import type { DaemonTarget } from "./build-daemon";

export const STAGED_LOCAL_MODEL = LOCAL_MODEL_FOLDER;
export const LOCAL_MODEL_IDENTIFIER = "com.waifucave.moss.core.local-model";

/** Whether this build carries the local model: the runtime has the engine, and the build wasn't told to leave it out. */
export function carriesLocalModel(env: Record<string, string | undefined> = process.env): boolean {
  return env.MOSS_LOCAL_MODEL !== "off" && localEngineStager() !== undefined;
}

/** The folder's size in bytes, links as themselves. */
export function folderBytes(dir: string): number {
  return readdirSync(dir).reduce((n, name) => {
    const s = lstatSync(join(dir, name));
    return n + (s.isDirectory() ? folderBytes(join(dir, name)) : s.size);
  }, 0);
}

/** Stages it into `dir`. Returns whether there is one. */
export async function stageLocalModel(dir: string, target: DaemonTarget, log: (line: string) => void, env: Record<string, string | undefined> = process.env): Promise<boolean> {
  // Until the agent runtime with the engine is pinned: a folder staged beforehand with that runtime (local-model-installers.yml). It goes with
  // `local-model/sdk.ts`; a runtime that has the engine stages its own pinned files and never looks at this.
  if (env.MOSS_LOCAL_MODEL !== "off" && !carriesLocalModel(env) && env.MOSS_LOCAL_MODEL_STAGED) {
    cpSync(env.MOSS_LOCAL_MODEL_STAGED, dir, { recursive: true, verbatimSymlinks: true });
    const problems = localModelProblems(dir, target);
    if (problems.length > 0) throw new Error(`the local model: ${problems.join("; ")}`);
    log(`the local model, staged beforehand: ${Math.round(folderBytes(dir) / 1_048_576)} MB with its engine`);
    return true;
  }
  if (!carriesLocalModel(env)) {
    log(env.MOSS_LOCAL_MODEL === "off" ? "the local model is left out of this build (MOSS_LOCAL_MODEL=off)" : "no local model: this agent runtime has no local engine");
    return false;
  }
  await localEngineStager()!.stageLocalEngine({ dir, target, model: MOSS_LOCAL_MODEL, ...(env.MOSS_LOCAL_MODEL_CACHE ? { cache: env.MOSS_LOCAL_MODEL_CACHE } : {}), log });
  writeFileSync(join(dir, "THIRD-PARTY.md"), localModelNotice(readFileSync(join(dir, "local-model.json"), "utf8")));
  const problems = localModelProblems(dir, target);
  if (problems.length > 0) throw new Error(`the local model: ${problems.join("; ")}`);
  log(`the local model: ${localEngineStager()!.readLocalEngineFiles(dir)!.model.displayName}, ${Math.round(folderBytes(dir) / 1_048_576)} MB with its engine`);
  return true;
}

/** What a build says of the engine and the model it carries, from the staged manifest. */
export function localModelNotice(manifest: string): string {
  const m = JSON.parse(manifest) as { engine: { name: string; version: string; tag: string }; model: { displayName: string; repository: string; revision: string; license: { name: string; url: string }; weights: { name: string }; vision?: { name: string } } };
  const files = [m.model.weights.name, ...(m.model.vision === undefined ? [] : [m.model.vision.name])].join(", ");
  return `# The local model: what it is made of

MOSS runs these on your computer, unmodified.

- **${m.engine.name} ${m.engine.version}** (${m.engine.tag}), MIT licence: https://github.com/ggml-org/llama.cpp/releases/tag/${m.engine.tag}
  Its licence and those of the parts it includes are in \`engine/LICENSE*\`.
- **${m.model.displayName}** (${files}), ${m.model.license.name}: https://huggingface.co/${m.model.repository}/tree/${m.model.revision}
  Its licence is in \`model/LICENSE\` and at ${m.model.license.url}
`;
}

/** What is wrong with a staged or packed folder: a part missing, or a licence text missing. */
export function localModelProblems(dir: string, target: DaemonTarget): string[] {
  if (!existsSync(dir)) return [`${dir} isn't there`];
  const problems: string[] = [];
  const server = join(dir, "engine", target.startsWith("windows-") ? "llama-server.exe" : "llama-server");
  if (!existsSync(server)) problems.push("the engine's server is missing");
  else if (!target.startsWith("windows-") && process.platform !== "win32" && (statSync(server).mode & 0o111) === 0) problems.push("the engine's server can't be run (no execute bit)");
  if (!existsSync(join(dir, "engine")) || !readdirSync(join(dir, "engine")).some((f) => /^LICENSE/i.test(f))) problems.push("the engine's licence text is missing");
  if (!existsSync(join(dir, "model", "LICENSE"))) problems.push("the model's licence text is missing");
  if (!existsSync(join(dir, "THIRD-PARTY.md"))) problems.push("THIRD-PARTY.md is missing");
  if (!existsSync(join(dir, "local-model.json"))) problems.push("local-model.json is missing");
  return problems;
}

/** The programs and libraries to sign on macOS, by their path in the folder: files, never the links to them. */
export function localModelNativeFiles(dir: string): string[] {
  const engine = join(dir, "engine");
  if (!existsSync(engine)) return [];
  return readdirSync(engine).filter((f) => (f === "llama-server" || f.endsWith(".dylib")) && lstatSync(join(engine, f)).isFile()).sort()
    // The server last: its signature is made over libraries already signed.
    .sort((a, b) => Number(a === "llama-server") - Number(b === "llama-server")).map((f) => join("engine", f));
}
