import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expectedArtifacts, installersOf } from "./artifacts";
import { main as checkArtifacts } from "./check-artifacts";
import { appFiles, filesIn, HARD_LIMIT, pieceOf, piecesOf, piecesReport, RED_FROM, repeated, sizeLines, sizeProblems } from "./installer-sizes";

const root = mkdtempSync(join(tmpdir(), "installer-sizes-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const put = (rel: string, bytes: Uint8Array | string) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), bytes);
};

describe("a release file's size", () => {
  test("is a problem from 1.9 GiB, before GitHub's 2 GiB; the line says which file and how large", () => {
    expect(RED_FROM).toBeLessThan(HARD_LIMIT);
    expect(sizeProblems([{ name: "MOSS.dmg", size: RED_FROM - 1 }, { name: "MOSS.zip", size: 5 }])).toEqual([]);
    const over = sizeProblems([{ name: "MOSS.dmg", size: RED_FROM - 1 }, { name: "MOSS-0.1.0-x86_64.AppImage", size: RED_FROM }]);
    expect(over).toEqual([`MOSS-0.1.0-x86_64.AppImage is 1.90 GiB (${RED_FROM} bytes): a release file must stay under 1.90 GiB, as GitHub refuses one from 2.00 GiB`]);
  });

  test("a build's files are listed largest first, the large ones with the room left", () => {
    put("dist/a.yml", "x");
    put("dist/b.exe", "xxx");
    put("dist/win-unpacked/c.exe", "xxxxx");
    expect(filesIn(join(root, "dist"))).toEqual([{ name: "b.exe", size: 3 }, { name: "a.yml", size: 1 }]);
    expect(sizeLines([{ name: "b.exe", size: 1_000_000_000 }, { name: "a.yml", size: 1 }])).toEqual(["b.exe: 1000.0 MB, 1040.1 MB under the 1.90 GiB line"]);
  });
});

// The command CI and the release workflow run on a build's folder, with files of a real length that take no room on the disk (Windows'
// file system would set the room aside, so the row runs on the others).
describe.skipIf(process.platform === "win32")("a build's folder with an installer that is too large", () => {
  const repo = join(import.meta.dir, "..", "..");
  const version = (JSON.parse(readFileSync(join(repo, "apps", "desktop", "package.json"), "utf8")) as { version: string }).version;
  const run = (dir: string): { code: number; said: string } => {
    const said: string[] = [];
    const [log, error] = [console.log, console.error];
    console.log = console.error = (...a: unknown[]) => { said.push(a.join(" ")); };
    try { return { code: checkArtifacts(["--os", "linux-x64", "--dir", dir], repo), said: said.join("\n") }; } finally { console.log = log; console.error = error; }
  };

  test("fails the check for each kind of installer of both apps, naming the file; one byte less passes", () => {
    const dir = join(root, "built");
    for (const name of expectedArtifacts(version, "linux-x64", "latest")) put(`built/${name}`, "x");
    expect(run(dir).code).toBe(0);
    const installers = installersOf(version, "linux-x64");
    expect(installers.length).toBeGreaterThanOrEqual(6);
    for (const name of installers) {
      truncateSync(join(dir, name), RED_FROM);
      const red = run(dir);
      expect([red.code, red.said.includes(`check-artifacts: ${name} is 1.90 GiB`)], name).toEqual([1, true]);
      truncateSync(join(dir, name), RED_FROM - 1);
      expect(run(dir).code, name).toBe(0);
      truncateSync(join(dir, name), 1);
    }
  });
});

describe("the pieces of an app", () => {
  test("a file belongs to its editor, program or plugin; what is outside resources is Electron; macOS names the same pieces", () => {
    const pieces = {
      "locales/en-US.pak": "electron",
      "Contents/Frameworks/Electron Framework.framework/Electron Framework": "electron",
      "resources/app.asar": "resources/app.asar",
      "Contents/Resources/daemon/moss-core": "resources/daemon/moss-core",
      "resources/plugins/office/editors/wordcraft-web/fonts/a.ttf": "resources/plugins/office/editors/wordcraft-web",
      "resources/plugins/office/moss.json": "resources/plugins/office",
      "resources/plugins/office/client/index.js": "resources/plugins/office/client",
      "resources/plugins/moss/bin/deno/deno": "resources/plugins/moss/bin/deno",
      "resources/plugins/moss/plugins/web/host/index.js": "resources/plugins/moss/plugins/web/host",
      "resources/local-model/model/a.gguf": "resources/local-model/model",
    };
    for (const [path, piece] of Object.entries(pieces)) expect(pieceOf(path), path).toBe(piece);
  });

  test("the largest come first with what they are for; a file held twice is said; a link is not a file", () => {
    const noise = crypto.getRandomValues(new Uint8Array(40_000));
    put("app/resources/plugins/media/editors/filmcraft-web/a.wasm", noise);
    put("app/resources/plugins/media/editors/effectcraft-web/a.wasm", new Uint8Array(60_000));
    put("app/copy/a.wasm", noise);
    symlinkSync("a.wasm", join(root, "app/copy/link"));
    const files = appFiles(join(root, "app"));
    expect(files.map((f) => f.path)).toEqual(["copy/a.wasm", "resources/plugins/media/editors/effectcraft-web/a.wasm", "resources/plugins/media/editors/filmcraft-web/a.wasm"]);
    // The empty one is larger on disk and adds next to nothing.
    expect(piecesOf(files).at(-1)).toMatchObject({ piece: "resources/plugins/media/editors/effectcraft-web", size: 60_000, files: 1, purpose: "the Motion panel" });
    expect(repeated(files).map((r) => r.paths)).toEqual([["copy/a.wasm", "resources/plugins/media/editors/filmcraft-web/a.wasm"]]);
    const said = piecesReport("app", files, 2);
    expect(said).toHaveLength(4);
    expect(said.at(-1)).toContain("copy/a.wasm = resources/plugins/media/editors/filmcraft-web/a.wasm");
  });
});
