// Linux runner only. A tiny working set makes every boundary reproducible.
// A killed child cannot run the installer's undo path. The next install is a
// separate call to the same entry point as the packaged engine.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { engineBinaryPath, engineSidecarPaths, locateEngineIn, placeEngine, readEngineMarker } from "../../packages/core/src/update/engine-copy";
import { runEngineInstall } from "../../packages/core/src/update/engine-install-command";

const a = "1.0.0", b = "1.1.0";
function bundle(path: string, version: string) {
  const src = locateEngineIn(path)!;
  mkdirSync(dirname(src.binary), { recursive: true });
  mkdirSync(src.tree, { recursive: true });
  writeFileSync(src.binary, '#!/bin/sh\necho "moss ' + version + '"\n', { mode: 0o755 });
  for (const f of src.sidecars) writeFileSync(f, version);
  writeFileSync(join(src.tree, "entry.js"), version);
  return src;
}

function swap(home: string, fault: string, stop: number) {
  const path = join(home, "B");
  const steps: string[] = [];
  function step(action: string, to: string, run: () => void) {
    steps.push(action + " " + basename(to));
    if (steps.length === stop && fault === "full") throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
    run();
    if (steps.length === stop && fault === "kill") process.kill(process.pid, "SIGKILL");
  }
  placeEngine(home, locateEngineIn(path)!, { release: b, from: path }, "linux", undefined, undefined, {
    copy: (from, to) => step("copy", to, () => copyFileSync(from, to)),
    rename: (from, to) => step("rename", to, () => renameSync(from, to)),
    remove: p => rmSync(p, { recursive: true, force: true }),
  });
  return steps;
}

function verify(home: string, release: string) {
  assert.equal(readEngineMarker(home)?.release, release);
  assert.equal(spawnSync(engineBinaryPath(home), ["--version"], { encoding: "utf8" }).stdout.trim(), "moss " + release);
  for (const file of [...engineSidecarPaths(home), join(home, "bin/plugins/entry.js")]) assert.equal(readFileSync(file, "utf8"), release);
}

async function interruptions() {
  const root = mkdtempSync(join(tmpdir(), "update-steps-"));
  function fresh() {
    const home = mkdtempSync(join(root, "home-"));
    const from = join(home, "A");
    placeEngine(home, bundle(from, a), { release: a, from });
    bundle(join(home, "B"), b);
    return home;
  }
  try {
    const steps = swap(fresh(), "none", 0);
    assert.equal(steps.at(-1), "rename engine.json");
    for (const [index, name] of steps.entries()) {
      for (const fault of ["full", "kill"]) {
        const home = fresh();
        if (fault === "full") {
          assert.throws(() => swap(home, fault, index + 1), { code: "ENOSPC" });
          verify(home, a);
        } else {
          const result = spawnSync(process.execPath, [import.meta.path, home, String(index + 1)], { timeout: 10000 });
          assert.equal(result.signal, "SIGKILL");
        }
        // Start from whichever app the marker last committed, including A
        // after a half-swap, then make sure B can still be placed.
        const first = fault === "kill" && index === steps.length - 1 ? b : a;
        for (const release of new Set([first, b])) {
          const path = join(home, release === a ? "A" : "B");
          assert.equal(await runEngineInstall(["--app", path], {
            home, execPath: locateEngineIn(path)!.binary, release, out() {}, err: console.error,
          }), 0);
          verify(home, release);
        }
      }
      console.log("Recovered from ENOSPC and SIGKILL", name);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}
if (import.meta.main) {
  assert(process.platform === "linux" && process.env.GITHUB_ACTIONS === "true" && process.env.RUNNER_ENVIRONMENT === "github-hosted");
  if (process.argv[2]) swap(process.argv[2], "kill", Number(process.argv[3]));
  else await interruptions();
}
