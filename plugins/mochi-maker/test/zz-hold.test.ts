// Temporary: how long a save with a 40 MB file takes, and the longest time the engine's main thread is held in it.
import { test } from "bun:test";
import { closeSync, fsyncSync, mkdtempSync, openSync, renameSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { filesApiRoutes } from "../../../packages/core/src/computers/api";
import { grantFiles, PluginGrants } from "../../../packages/core/src/fence/plugin-grants";
import { usePiecedRecord } from "../../../packages/core/src/files-pieced/pieced";
import { linesOf, streamPeer } from "../../../packages/core/src/plugin-host/link";
import type { CoreTree } from "../../../packages/core/src/tree/tree";

const MB = 1024 * 1024, ROUNDS = 8;
const med = (v: number[]) => [...v].sort((a, b) => a - b)[v.length >> 1]!;
const row = (name: string, v: number[]) => console.log(`${name.padEnd(58)} median ${med(v).toFixed(0).padStart(6)}   max ${Math.max(...v).toFixed(0).padStart(6)}`);

/** The longest gap between two turns of a 5 ms timer while `work` runs. */
async function held(work: () => Promise<unknown>): Promise<number> {
  let last = performance.now(), worst = 0;
  const tick = setInterval(() => { const now = performance.now(); worst = Math.max(worst, now - last - 5); last = now; }, 5);
  try { await work(); await Bun.sleep(20); } finally { clearInterval(tick); }
  return worst;
}

test("hold", async () => {
  const home = mkdtempSync(join(tmpdir(), "probe-home-")), user = mkdtempSync(join(tmpdir(), "probe-user-")), folder = mkdtempSync(join(tmpdir(), "probe-project-"));
  usePiecedRecord(join(home, "run"));
  const grants = new PluginGrants({ mossHome: home, userHome: user });
  const token = `grant:${crypto.randomUUID()}`;
  grants.add({ pluginId: "mochi-maker", token, path: folder, kind: "folder", access: "write" });
  await grants.kept();
  const picked = grantFiles(grants);
  const routes = filesApiRoutes({} as CoreTree, () => picked);
  const child = Bun.spawn([process.execPath, join(import.meta.dir, "zz-host.ts")], { stdin: "pipe", stdout: "pipe", stderr: "inherit" });
  let taking: number[] = [];
  const peer = streamPeer(linesOf(child.stdout as never), (line) => { child.stdin.write(line + "\n"); child.stdin.flush(); },
    { taking: (fn) => { const t = performance.now(); fn(); taking.push(performance.now() - t); } });
  for (const [name, route] of Object.entries(routes)) peer.handle(name, (p: any) => route(p.args, { pluginId: "mochi-maker" } as never));
  try {
    const quiet: number[] = [];
    for (let i = 0; i < ROUNDS; i++) quiet.push(await held(() => Bun.sleep(400)));
    console.log(`\n== 40 MB from a host process into a picked folder (${ROUNDS} rounds, ms) ==`);
    row("timer's own lateness with no save", quiet);
    for (const piece of [1, 2, 4, 8]) {
      const times: number[] = [], holds: number[] = [], takes: number[] = [];
      for (let i = 0; i < ROUNDS; i++) {
        const path = `${token}/assets/f${piece}-${i}.bin`;
        taking = [];
        holds.push(await held(async () => times.push(((await peer.request("go", { token, path, piece: piece * MB })) as any).ms)));
        takes.push(Math.max(...taking));
        rmSync(join(folder, "assets", `f${piece}-${i}.bin`));
      }
      row(`${piece} MiB pieces: the write`, times);
      row(`${piece} MiB pieces: longest hold`, holds);
      row(`${piece} MiB pieces: of it, taking one line off the link`, takes);
    }
    console.log("\n== one piece, the calls made in place (ms) ==");
    const small: number[] = [];
    for (let i = 0; i < ROUNDS; i++) {
      const t = performance.now();
      writeFileSync(join(folder, "rec.tmp"), "{}");
      renameSync(join(folder, "rec.tmp"), join(folder, "rec"));
      small.push(performance.now() - t);
      await Bun.sleep(300);
    }
    row("a small record written and renamed over itself, in place", small);
    for (const piece of [1, 2, 4, 8]) {
      const data = new Uint8Array(piece * MB).fill(9), writes: number[] = [], flushes: number[] = [];
      for (let i = 0; i < ROUNDS; i++) {
        const fd = openSync(join(folder, `raw${i}`), "w");
        let t = performance.now();
        writeSync(fd, data);
        writes.push(performance.now() - t);
        t = performance.now();
        fsyncSync(fd);
        flushes.push(performance.now() - t);
        closeSync(fd);
      }
      row(`${piece} MiB: writeSync`, writes);
      row(`${piece} MiB: fsyncSync`, flushes);
    }
  } finally { child.kill(); }
}, 900_000);
