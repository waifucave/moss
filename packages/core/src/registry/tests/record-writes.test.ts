// The registry's records are written off the main thread (state.ts `queueWrite`): one queue per file, in call order, read
// from the queued text until it lands, and on disk the same tmp-then-rename as before.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { catalogPointDecl } from "@waifucave/moss-plugin-sdk";
import { RegistryCore } from "../core";
import { IndexClient } from "../indexes/client";
import { fileRegistryStore, registryWritesSettled, type RecordIo } from "../state";

const dirs: string[] = [];
const temp = () => { const d = mkdtempSync(join(tmpdir(), "moss-record-writes-")); dirs.push(d); return d; };
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

const state = (order: string[]) => ({ v: 1 as const, order, plugins: {}, dev: [] });
const bodyOf = (text: string) => (JSON.parse(JSON.parse(text).body) as { order: string[] }).order;

/** node:fs/promises, recording each rename's text, the first write held `holdMs`. */
function recordingIo(holdMs: number) {
  const landed: string[][] = [];
  let first = true;
  const io: RecordIo = {
    mkdir: (d) => mkdir(d, { recursive: true }),
    writeFile: async (f, text) => {
      if (first) { first = false; await Bun.sleep(holdMs); }
      await writeFile(f, text, { mode: 0o600 });
    },
    rename: async (from, to) => {
      landed.push(bodyOf(readFileSync(from, "utf8")));
      await rename(from, to);
    },
    remove: (f) => rm(f, { force: true }),
  };
  return { io, landed };
}

describe("the registry's record writes", () => {
  test("quick saves of one file land in call order: the newest supersedes one still waiting, never lands before an older one, and is read at once", async () => {
    const dir = temp();
    const { io, landed } = recordingIo(50);
    const store = fileRegistryStore(dir, { io });
    store.save(state(["a"]));
    store.save(state(["a", "b"]));
    store.save(state(["a", "b", "c"]));
    // Read right after the saves, before any has landed: the newest.
    expect(store.load().order).toEqual(["a", "b", "c"]);
    expect(existsSync(join(dir, "installed.json"))).toBe(false);
    await registryWritesSettled();
    // The first was being written; the second waited and was superseded by the third, which landed after it.
    expect(landed).toEqual([["a"], ["a", "b", "c"]]);
    expect(bodyOf(readFileSync(join(dir, "installed.json"), "utf8"))).toEqual(["a", "b", "c"]);
    // No tmp file is left beside it.
    expect(readdirSync(dir).filter((f) => f.includes(".tmp-"))).toEqual([]);
  });

  test("a removal is queued behind the file's write, and read as gone at once", async () => {
    const dir = temp();
    const { io } = recordingIo(30);
    const store = fileRegistryStore(dir, { io });
    const snap = { okHash: "x", files: [], plugins: {}, cards: "", codePaths: [] };
    store.saveOk("tarot", snap);
    store.saveOk("tarot", undefined);
    expect(store.loadOk("tarot")).toBeUndefined();
    await registryWritesSettled();
    expect(existsSync(join(dir, "oks", "tarot.json"))).toBe(false);
    store.saveOk("tarot", snap);
    await registryWritesSettled();
    expect(store.loadOk("tarot")?.okHash).toBe("x");
  });

  test("a write's counter is told only once its file is on disk", async () => {
    const dir = temp();
    const told: Record<string, number>[] = [];
    const store = fileRegistryStore(dir, { macKey: new Uint8Array(32).fill(5), onCounters: (c) => told.push(c), io: recordingIo(30).io });
    store.save(state(["a"]));
    expect(told).toEqual([]);
    await registryWritesSettled();
    expect(told).toEqual([{ "installed.json": 1 }]);
    expect(existsSync(join(dir, "installed.json"))).toBe(true);
  });

  test("an update's record is on disk when the client says it is recorded (its renames come after)", async () => {
    const dir = temp();
    const store = fileRegistryStore(dir, { io: recordingIo(40).io });
    const client = new IndexClient({ store, cacheDir: temp() });
    client.setUpdating("tarot", { previous: ".tarot.previous-0a0b0c0d0e0f", treeHash: `sha256:${"a".repeat(64)}`, provenance: {}, to: `sha256:${"b".repeat(64)}` });
    expect(existsSync(join(dir, "indexes.json"))).toBe(false);
    await client.recorded();
    const onDisk = JSON.parse(JSON.parse(readFileSync(join(dir, "indexes.json"), "utf8")).body) as { updating?: Record<string, unknown> };
    expect(Object.keys(onDisk.updating ?? {})).toEqual(["tarot"]);
  });

  test("approve() answers only once the OK's record is on disk, and a full disk is its answer while the OK is kept and tried again", async () => {
    const dir = temp();
    let release!: () => void;
    let hold = true;
    let full = false;
    const io: RecordIo = {
      mkdir: (d) => mkdir(d, { recursive: true }),
      writeFile: async (f, text) => {
        if (full) throw Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" });
        await writeFile(f, text, { mode: 0o600 });
      },
      rename: async (from, to) => {
        if (hold) await new Promise<void>((r) => (release = r));
        await rename(from, to);
      },
      remove: (f) => rm(f, { force: true }),
    };
    const reg = new RegistryCore({ catalog: catalogPointDecl, store: fileRegistryStore(dir, { io }) });
    reg.put({ id: "tarot", approved: false, treeHash: `sha256:${"c".repeat(64)}`, manifest: { manifest: 1, name: "Tarot" } });
    await Bun.sleep(5);
    hold = true;
    let answered = false;
    const approving = reg.approve("tarot", `sha256:${"c".repeat(64)}`).then((r) => { answered = true; return r; });
    await Bun.sleep(30);
    expect(answered).toBe(false);
    hold = false;
    release();
    expect(await approving).toBe("approved");
    // On disk when it answered.
    await reg.recorded();
    const onDisk = JSON.parse(JSON.parse(readFileSync(join(dir, "installed.json"), "utf8")).body) as { plugins: Record<string, { okHash?: string }> };
    expect(onDisk.plugins.tarot?.okHash).toBe(`sha256:${"c".repeat(64)}`);
    // A full disk: the switch's answer is the error, the change is kept (read back) and lands once there is room.
    full = true;
    const err = await reg.setEnabled("tarot", false).then(() => undefined, (e: Error & { code?: string }) => e);
    expect(err?.message).toContain("ENOSPC");
    expect(fileRegistryStore(dir, { io }).load().plugins.tarot?.enabled).toBe(false);
    full = false;
    await reg.recorded();
    const after = JSON.parse(JSON.parse(readFileSync(join(dir, "installed.json"), "utf8")).body) as { plugins: Record<string, { enabled?: boolean }> };
    expect(after.plugins.tarot?.enabled).toBe(false);
  });

  test("an engine killed between the tmp write and the rename leaves the old file whole, and a start reads it", async () => {
    const dir = temp();
    const store = fileRegistryStore(dir);
    store.save(state(["old"]));
    await registryWritesSettled();
    const before = readFileSync(join(dir, "installed.json"), "utf8");
    // A process of its own writes the next record and is killed (SIGKILL) where it would rename the tmp over the file.
    const script = join(temp(), "kill.ts");
    writeFileSync(script, [
      `import { mkdir, writeFile } from "node:fs/promises";`,
      `import { fileRegistryStore } from ${JSON.stringify(join(import.meta.dir, "..", "state.ts"))};`,
      `const io = { mkdir: (d: string) => mkdir(d, { recursive: true }), writeFile: (f: string, t: string) => writeFile(f, t), rename: async () => { process.kill(process.pid, "SIGKILL"); await new Promise(() => {}); }, remove: async () => {} };`,
      `fileRegistryStore(${JSON.stringify(dir)}, { io }).save({ v: 1, order: ["new"], plugins: {}, dev: [] });`,
    ].join("\n"));
    const r = Bun.spawnSync([process.execPath, script], { env: { PATH: process.env.PATH ?? "", HOME: dir }, stdout: "pipe", stderr: "pipe" });
    // Killed, not ended: SIGKILL where there are signals, a forced end on Windows.
    expect(process.platform === "win32" ? r.exitCode !== 0 : r.signalCode === "SIGKILL").toBe(true);
    // The tmp was written, the rename never happened: the old file is whole, and a fresh start reads it.
    expect(readdirSync(dir).some((f) => f.startsWith("installed.json.tmp-"))).toBe(true);
    expect(readFileSync(join(dir, "installed.json"), "utf8")).toBe(before);
    expect(fileRegistryStore(dir).load().order).toEqual(["old"]);
  });
});
