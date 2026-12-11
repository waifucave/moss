// An index plugin whose archive holds an executable file installs on Windows: its tree hash is the one a POSIX
// publisher computes (the executable bit read from the file's mode), and the unpacked folder on Windows hashes the same.
import { afterAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { treeHash } from "@waifucave/moss-plugin-sdk";
import { installStaged } from "../../../src/registry/install-folder";
import { unpackTarGz } from "../../../src/registry/indexes/unpack";
import { tgz, type TarEntry } from "../../../src/registry/indexes/tests/tar-fixture";
import { folderTreeHash } from "../../../src/registry/tree";

const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-parity-index-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const PLUGIN: TarEntry[] = [
  { path: "moss.json", data: JSON.stringify({ manifest: 1, id: "luna", name: "luna", version: "1.0.0" }) },
  { path: "skills/tarot/SKILL.md", data: "---\nname: tarot\ndescription: Reads cards\n---\nShuffle.\n" },
  { path: "bin/run.sh", data: "#!/bin/sh\necho hi\n", mode: 0o755 },
];

describe.skipIf(process.platform !== "win32")("an index plugin on Windows", () => {
  test("an index plugin with an executable file installs on Windows", async () => {
    // The hash the index lists: taken as a publisher on macOS or Linux takes it, the bit from each file's mode.
    const listed = await treeHash(
      PLUGIN.map((e) => ({ path: e.path, executable: ((e.mode ?? 0o644) & 0o111) !== 0, sha256: createHash("sha256").update(e.data as string).digest("hex") })),
    );
    const stage = join(root, "stage");
    const plugins = join(root, "plugins");
    mkdirSync(plugins, { recursive: true });
    const staged = unpackTarGz(tgz(PLUGIN), join(stage, "luna"));
    const done = await installStaged(staged, { pluginsDir: plugins, stagingDir: stage, taken: () => false }, { id: "luna", treeHash: listed, version: "1.0.0" });
    const again = await folderTreeHash(done.folder);
    console.log(`parity: listed ${listed.slice(0, 19)} installed=${existsSync(join(done.folder, "bin", "run.sh"))} installed-hash-same=${again === listed}`);
    expect(done.treeHash).toBe(listed);
    expect(existsSync(join(done.folder, "bin", "run.sh"))).toBe(true);
    // And the folder as it sits installed hashes as listed, so the registry doesn't take it for edited.
    expect(again).toBe(listed);
  });
});
