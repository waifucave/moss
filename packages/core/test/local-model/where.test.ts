// Where a running engine finds the local model's files (`src/local-model/where.ts`).
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { localModelBeside, localModelFolders, modelFolder, placeLocalModel } from "../../src/local-model/where";
import { madeUp, madeUpModel } from "./helpers";

const temps: string[] = [];
afterAll(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });
const temp = (): string => { const d = mkdtempSync(join(tmpdir(), "moss-local-where-")); temps.push(d); return d; };

/** What a build carries, as far as finding and placing it goes. */
function carried(dir: string, manifest: string): void {
  for (const part of ["engine", "model"]) { mkdirSync(join(dir, part), { recursive: true }); writeFileSync(join(dir, part, "a file"), part); }
  writeFileSync(join(dir, "local-model.json"), manifest);
}

describe("where the engine finds it", () => {
  test("beside its own folder, and in the installed apps", () => {
    const home = temp();
    const app = join(temp(), "MOSS.app");
    mkdirSync(app);
    mkdirSync(join(home, "apps"), { recursive: true });
    writeFileSync(join(home, "apps", "moss.json"), JSON.stringify({ record: 1, program: "moss", bundlePath: app, release: "1.111.1", carries: { engine: true, host: true }, seenAt: 1781270000000 }));
    const found = localModelFolders(home, join(home, "bin", "daemon", "moss-core"), "darwin");
    expect(found).toEqual([join(home, "bin", "local-model"), join(home, "bin", "daemon", "local-model"), join(app, "Contents", "Resources", "local-model")]);
  });

  test("an AppImage's is placed in the home once; an installed app's is read where it is", () => {
    const home = temp(), mount = temp();
    const exec = join(mount, "resources", "daemon", "moss-core");
    carried(localModelBeside(exec), "one");
    const image = join(temp(), "MOSS.AppImage");
    writeFileSync(image, "");
    expect(placeLocalModel(home, mount, exec)).toBe(false);
    expect(existsSync(join(home, "bin", "local-model"))).toBe(false);
    expect(placeLocalModel(home, image, exec)).toBe(true);
    expect(readdirSync(join(home, "bin", "local-model")).sort()).toEqual(["engine", "local-model.json", "model"]);
    expect(placeLocalModel(home, image, exec)).toBe(false);
    writeFileSync(join(localModelBeside(exec), "local-model.json"), "two");
    expect(placeLocalModel(home, image, exec)).toBe(true);
    expect(readFileSync(join(home, "bin", "local-model", "local-model.json"), "utf8")).toBe("two");
  });

  test("the model an AppImage had inside goes to where models are kept when the next one has none, to be checked there", () => {
    const home = temp(), mount = temp(), model = madeUpModel();
    const exec = join(mount, "resources", "daemon", "moss-core"), old = join(home, "bin", "local-model");
    carried(old, JSON.stringify({ format: 1, model }));
    for (const f of [model.weights, model.vision]) writeFileSync(join(old, "model", f.name), madeUp(f.name));
    carried(localModelBeside(exec), "without it");
    const image = join(temp(), "MOSS.AppImage");
    writeFileSync(image, "");
    expect(placeLocalModel(home, image, exec)).toBe(true);
    expect(readdirSync(modelFolder(home, model)).sort()).toEqual(["eyes.gguf.part", "small.gguf.part"]);
    expect(readFileSync(join(modelFolder(home, model), "small.gguf.part")).equals(madeUp("small.gguf"))).toBe(true);
    expect(readdirSync(join(old, "model"))).toEqual(["a file"]);
  });
});
