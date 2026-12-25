// What a build carries of the local model: the engine the agent runtime pins (by address and SHA-256, from its maker's own releases), what the model
// is, and its licence text; staged as a resources folder of its own, `local-model`, beside `daemon` and `plugins` in both apps
// (packages/core/src/local-model/where.ts finds it there). The model's own files, 1.2 GB, are downloaded once at the first start
// (packages/core/src/local-model/files.ts):
//
//   local-model/engine/llama-server[.exe]   llama.cpp's server, the libraries it loads and its licence texts (MIT and its parts')
//   local-model/model/LICENSE               the model's licence text (packaging/local-model/LICENSE)
//   local-model/THIRD-PARTY.md              what each is, its licence and the address it comes from
//   local-model/local-model.json            which they are, written last
//
// `MOSS_LOCAL_MODEL_CACHE` names a folder the engine's archive is kept in between builds (default: beside the stage).
// `MOSS_LOCAL_MODEL=off` builds without it (a quick build, a job that doesn't look at it), said in one line.
//
// macOS: every program and library in it is signed under one identifier of its own with the hardened runtime and no entitlements
// (library validation then takes them, all being of one team), before the app is sealed over them.
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stageLocalEngine, writeLocalEngineManifest } from "../packages/core/src/local-model/stage";
import { LOCAL_MODEL_RELEASE, MOSS_LOCAL_MODEL } from "../packages/core/src/local-model/model";
import { LOCAL_MODEL_FOLDER } from "../packages/core/src/local-model/where";
import type { DaemonTarget } from "./build-daemon";

export const STAGED_LOCAL_MODEL = LOCAL_MODEL_FOLDER;
export const LOCAL_MODEL_LICENSE = join(import.meta.dir, "..", "packaging", "local-model", "LICENSE");
export const LOCAL_MODEL_IDENTIFIER = "com.waifucave.moss.core.local-model";

/** Whether this build carries the local model: it wasn't told to leave it out. */
export function carriesLocalModel(env: Record<string, string | undefined> = process.env): boolean {
  return env.MOSS_LOCAL_MODEL !== "off";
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
  if (!carriesLocalModel(env)) {
    log("the local model is left out of this build (MOSS_LOCAL_MODEL=off)");
    return false;
  }
  await stageLocalEngine({ dir, target, model: MOSS_LOCAL_MODEL, weights: false, ...(env.MOSS_LOCAL_MODEL_CACHE ? { cache: env.MOSS_LOCAL_MODEL_CACHE } : {}), log });
  rmSync(join(dir, "model"), { recursive: true, force: true });
  mkdirSync(join(dir, "model"), { recursive: true });
  copyFileSync(LOCAL_MODEL_LICENSE, join(dir, "model", "LICENSE"));
  writeLocalEngineManifest(dir, MOSS_LOCAL_MODEL);
  writeFileSync(join(dir, "THIRD-PARTY.md"), localModelNotice(readFileSync(join(dir, "local-model.json"), "utf8")));
  const problems = localModelProblems(dir, target);
  if (problems.length > 0) throw new Error(`the local model: ${problems.join("; ")}`);
  log(`the local model's engine: ${Math.round(folderBytes(dir) / 1_048_576)} MB; ${MOSS_LOCAL_MODEL.displayName} is downloaded at the first start`);
  return true;
}

/** What a build says of the engine it carries and the model it downloads, from the staged manifest. */
export function localModelNotice(manifest: string): string {
  const m = JSON.parse(manifest) as { engine: { name: string; version: string; tag: string }; model: { displayName: string; repository: string; revision: string; license: { name: string; url: string }; weights: { name: string }; vision?: { name: string } } };
  const files = [m.model.weights.name, ...(m.model.vision === undefined ? [] : [m.model.vision.name])].join(", ");
  return `# The local model: what it is made of

MOSS runs these on your computer, unmodified. The engine is part of this app. The model is downloaded once, after MOSS first starts, from
https://github.com/${LOCAL_MODEL_RELEASE.repo}/releases/tag/${LOCAL_MODEL_RELEASE.tag}

- **${m.engine.name} ${m.engine.version}** (${m.engine.tag}), MIT licence: https://github.com/ggml-org/llama.cpp/releases/tag/${m.engine.tag}
  Its licence and those of the parts it includes are in \`engine/LICENSE*\`.
- **${m.model.displayName}** (${files}), ${m.model.license.name}: https://huggingface.co/${m.model.repository}/tree/${m.model.revision}
  Its licence is in \`model/LICENSE\` and at ${m.model.license.url}
`;
}

/** What is wrong with a staged or packed folder: a part missing, a licence text missing, or the model itself inside. */
export function localModelProblems(dir: string, target: DaemonTarget): string[] {
  if (!existsSync(dir)) return [`${dir} isn't there`];
  const problems: string[] = [];
  const server = join(dir, "engine", target.startsWith("windows-") ? "llama-server.exe" : "llama-server");
  if (!existsSync(server)) problems.push("the engine's server is missing");
  else if (!target.startsWith("windows-") && process.platform !== "win32" && (statSync(server).mode & 0o111) === 0) problems.push("the engine's server can't be run (no execute bit)");
  if (!existsSync(join(dir, "engine")) || !readdirSync(join(dir, "engine")).some((f) => /^LICENSE/i.test(f))) problems.push("the engine's licence text is missing");
  const license = join(dir, "model", "LICENSE");
  if (!existsSync(license)) problems.push("the model's licence text is missing");
  else if (createHash("sha256").update(readFileSync(license)).digest("hex") !== MOSS_LOCAL_MODEL.license.file.sha256) problems.push("the model's licence text isn't its maker's");
  const weights = existsSync(join(dir, "model")) ? readdirSync(join(dir, "model")).filter((f) => f.endsWith(".gguf")) : [];
  if (weights.length > 0) problems.push(`it holds the model itself (${weights.join(", ")}), which is downloaded`);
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
