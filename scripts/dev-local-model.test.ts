// The local model's engine in a dev copy: staged where the engine looks, refused when it isn't the pinned file, left out and said when it didn't arrive.
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { localModelFolders } from "../packages/core/src/local-model/where";
import { DEV_COPY_STEPS, STEP_INPUTS } from "./dev-copy-lib";
import { stageDevLocalEngine } from "./dev-engine";
import { stageDevLocalModel } from "./dev-local-model";
import { LOCAL_MODEL_LICENSE, localModelProblems } from "./local-model";
import { hostTarget } from "./build-daemon";

const temps: string[] = [];
afterAll(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });
const temp = (): string => { const d = realpathSync(mkdtempSync(join(tmpdir(), "moss-dev-model-"))); temps.push(d); return d; };
const network = globalThis.fetch;
afterEach(() => { globalThis.fetch = network; });
const exe = process.platform === "win32" ? "llama-server.exe" : "llama-server";

/** What the release's staging lays out, made up. */
function staged(dir: string): void {
  for (const part of ["engine", "model"]) mkdirSync(join(dir, part), { recursive: true });
  for (const f of [exe, "libggml.dylib", "LICENSE"]) writeFileSync(join(dir, "engine", f), f);
  chmodSync(join(dir, "engine", exe), 0o755);
  copyFileSync(LOCAL_MODEL_LICENSE, join(dir, "model", "LICENSE"));
  for (const f of ["THIRD-PARTY.md", "local-model.json"]) writeFileSync(join(dir, f), "{}");
}

/** A checkout whose own staging script does `body` with the folder it is given (`dir`), and the dev core's place in it. */
function checkout(body?: string): { root: string; binary: string; log: string[]; signed: string[][]; stage: () => void } {
  const root = temp(), binary = join(root, "dist", "dev", "moss-core"), log: string[] = [], signed: string[][] = [];
  mkdirSync(join(root, "dist", "dev"), { recursive: true });
  if (body !== undefined) {
    mkdirSync(join(root, "scripts"));
    writeFileSync(join(root, "scripts", "dev-local-model.ts"), `const dir = process.argv[2]!;\n${body}\n`);
  }
  return { root, binary, log, signed, stage: () => stageDevLocalEngine({ root, identity: () => { throw new Error("not asked"); }, log: (l) => log.push(l) }, binary, join(root, "dist", "dev", "local-model-cache"), (path, id) => signed.push([path, id])) };
}

describe("the pinned file for a dev copy", () => {
  test("a file that isn't the pinned one is refused, and nothing of it is left", async () => {
    const root = temp(), dir = join(root, "local-model"), cache = join(root, "cache");
    globalThis.fetch = (async () => new Response("something else")) as unknown as typeof fetch;
    await expect(stageDevLocalModel(dir, cache, () => {})).rejects.toThrow("is not the pinned file");
    expect([existsSync(dir), new Bun.Glob("**/*").scanSync({ cwd: cache }).next().done]).toEqual([false, true]);
  });

  test("without a network the copy goes on: nothing is staged, and why is said", async () => {
    const root = temp(), dir = join(root, "local-model");
    staged(dir);
    globalThis.fetch = (async () => { throw new Error("Unable to connect"); }) as unknown as typeof fetch;
    expect(await stageDevLocalModel(dir, join(root, "cache"), () => {})).toBe("its engine couldn't be downloaded (Unable to connect)");
    expect(existsSync(dir)).toBe(false);
    globalThis.fetch = (async () => new Response("", { status: 503 })) as unknown as typeof fetch;
    expect(await stageDevLocalModel(dir, join(root, "cache"), () => {})).toEndWith("answered 503)");
  });

  test("its download is kept in the folder it is given", async () => {
    const root = temp(), dir = join(root, "local-model");
    let cache: string | undefined;
    expect(await stageDevLocalModel(dir, join(root, "cache"), () => {}, async (to, target, _log, env) => { cache = env?.MOSS_LOCAL_MODEL_CACHE; expect(target).toBe(hostTarget()!); staged(to); return true; })).toBeUndefined();
    expect([cache, localModelProblems(dir, hostTarget()!)]).toEqual([join(root, "cache"), []]);
  });
});

describe("beside the dev core", () => {
  const whole = `const { mkdirSync, writeFileSync } = await import("node:fs"); const { join } = await import("node:path");
mkdirSync(join(dir, "engine"), { recursive: true }); for (const f of ["${exe}", "libggml.dylib", "LICENSE"]) writeFileSync(join(dir, "engine", f), f); console.log("the engine: 1 MB");`;

  test("it is staged into a folder the engine looks in, its program and libraries signed first, and takes the place of the one before it", () => {
    const c = checkout(whole), dir = join(c.root, "dist", "dev", "local-model");
    mkdirSync(join(dir, "engine"), { recursive: true });
    writeFileSync(join(dir, "engine", "from before"), "");
    c.stage();
    expect(localModelFolders(temp(), c.binary)).toContain(dir);
    expect(readFileSync(join(dir, "engine", exe), "utf8")).toBe(exe);
    expect([existsSync(join(dir, "engine", "from before")), existsSync(`${dir}.new`)]).toEqual([false, false]);
    if (process.platform !== "win32") expect(c.signed).toEqual(["libggml.dylib", "llama-server"].map((f) => [join(`${dir}.new`, "engine", f), "com.waifucave.moss.core.local-model.dev"]));
    expect(c.log[0]).toBe("the engine: 1 MB");
  });

  test("one that didn't arrive, and a commit older than it: the copy is built without it, in one line", () => {
    for (const [body, why] of [[`console.log("its engine couldn't be downloaded (Unable to connect)"); process.exit(3);`, "its engine couldn't be downloaded (Unable to connect)"], [undefined, "the commit is older than it"]] as const) {
      const c = checkout(body), dir = join(c.root, "dist", "dev", "local-model");
      staged(dir);
      c.stage();
      expect([existsSync(dir), c.log]).toEqual([false, [`the local model isn't in this copy: ${why}`]]);
    }
  });

  test("a refused file stops the build with its reason", () => {
    const c = checkout(`throw new Error("engine.tar.gz is not the pinned file (4 bytes, sha256 00)");`);
    expect(c.stage).toThrow("the local model's engine: engine.tar.gz is not the pinned file (4 bytes, sha256 00)");
    expect(existsSync(join(c.root, "dist", "dev", "local-model"))).toBe(false);
  });

  test("it is a step of its own: another pin, model or licence stages it again", () => {
    expect(DEV_COPY_STEPS).toContain("model engine");
    for (const f of ["bun.lock", "packages/core/src/local-model", "scripts/local-model.ts", "scripts/dev-local-model.ts"]) expect(STEP_INPUTS["model engine"]).toContain(f);
  });
});
