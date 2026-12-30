// Temporary: where the time goes in a save with a 40 MB picture. Runs on GitHub only; not kept.
import { test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { grantFiles, PluginGrants } from "../../../packages/core/src/fence/plugin-grants";
import { PiecedWrites } from "../../../packages/core/src/files-pieced/pieced";
import { MossDesktop } from "../client/editor-files";
import { ProjectChannel } from "../host/project-channel";
import { assetName, bytes, channelFor, fakeFiles, startHost } from "./fakes";

const MB = 1024 * 1024, ROUNDS = 12;
let sums = new Map<string, number>();
const add = (k: string, ms: number) => sums.set(k, (sums.get(k) ?? 0) + ms);
async function timed<T>(k: string, f: () => T | Promise<T>): Promise<T> {
  const t = performance.now();
  try { return await f(); } finally { add(k, performance.now() - t); }
}
const rows: Map<string, number>[] = [];
const next = () => { rows.push(sums); sums = new Map(); };
function table(title: string) {
  const keys = [...new Set(rows.flatMap((r) => [...r.keys()]))];
  console.log(`\n== ${title} (${rows.length} rounds, ms) ==\n${"part".padEnd(52)} median     min     max`);
  for (const k of keys) {
    const v = rows.map((r) => r.get(k) ?? 0).sort((a, b) => a - b);
    console.log(`${k.padEnd(52)} ${v[v.length >> 1]!.toFixed(0).padStart(6)} ${v[0]!.toFixed(0).padStart(7)} ${v.at(-1)!.toFixed(0).padStart(7)}`);
  }
  rows.length = 0;
}

async function patch() {
  const digest = crypto.subtle.digest.bind(crypto.subtle);
  (crypto.subtle as any).digest = (a: any, d: any) => timed("  inside: sha256 in the panel", () => digest(a, d));
  const h = await open(import.meta.path, "r");
  const proto = Object.getPrototypeOf(h), sync = proto.sync;
  proto.sync = function () { return timed("  inside: flush (FileHandle.sync)", () => sync.call(this)); };
  await h.close();
}

async function row(big: Uint8Array | undefined) {
  const files = fakeFiles();
  const hub = startHost(files);
  files.tree.set("grant:g1/mochi-project.json", bytes('{"v":1}'));
  files.tree.set("grant:g1/meshes/a.json", bytes('{"kind":"artMesh","uid":"a"}'));
  files.tree.set("grant:g1/notes.txt", bytes("mine"));
  files.tree.set(`grant:g1/${assetName("a")}`, bytes("png-a"));
  files.picks.folder.push({ token: "grant:g1", name: "Hana" });
  const set = files.tree.set.bind(files.tree);
  files.tree.set = (k: string, v: Uint8Array) => {
    const t = performance.now();
    set(k, v);
    add("  inside: the fake's disk write", performance.now() - t);
    return files.tree;
  };
  const link = channelFor(hub);
  const request = link.channel.request.bind(link.channel);
  (link.channel as any).request = (m: string, a: any, o: any) => timed(`  inside: call ${m}`, () => request(m, a, o));
  const desktop = new MossDesktop({ files, channel: link.channel });
  const t = performance.now();
  await timed("open the project", () => desktop.openProject());
  const save: [string, Uint8Array][] = [["mochi-project.json", bytes("{}")]];
  if (big) save.push([assetName("d"), big]);
  await timed("save", () => desktop.saveProject("Hana", "Hana", save, "k"));
  add("open + save", performance.now() - t);
}

// The real host half over the engine's own picked-file writer (nothing between them: no process hop).
async function engine(big: Uint8Array) {
  const home = mkdtempSync(join(tmpdir(), "probe-home-")), user = mkdtempSync(join(tmpdir(), "probe-user-")), folder = mkdtempSync(join(tmpdir(), "probe-project-"));
  const grants = new PluginGrants({ mossHome: home, userHome: user });
  const token = `grant:${crypto.randomUUID()}`;
  grants.add({ pluginId: "mochi-maker", token, path: folder, kind: "folder", access: "write" });
  await grants.kept();
  const g = grantFiles(grants), pieced = new PiecedWrites({ timer: false });
  let calls = 0;
  const api: any = {
    folderSave: (t: string, op: any) => timed("  engine: folderSave (the lock)", () => g.saves.run("mochi-maker", t, op)),
    writeBegin: (p: string, o: any) => timed("  engine: writeBegin", async () =>
      ({ handle: await pieced.begin("mochi-maker", () => g.saves.use("mochi-maker", p, o.saveHandle, () => g.pieced("mochi-maker", p, o))) })),
    writePiece: (h: string, d: Uint8Array, at: number) => { calls++; return timed("  engine: pieces (write and flush each)", () => pieced.piece("mochi-maker", h, at, d)); },
    writeEnd: (h: string, o: any) => timed("  engine: commit (flush, check, rename)", () => pieced.end("mochi-maker", h, o.commit)),
  };
  const channel = new ProjectChannel(api);
  await channel.begin(token);
  await timed("host half: write the 40 MB picture", () => channel.whole(`${token}/${assetName("d")}`, null, big));
  await channel.end(token);
  add("  writePiece calls (a count)", calls);
}

// The same bytes with plain file calls: what the flushes cost by themselves.
async function raw(big: Uint8Array, piece: number, flush: boolean) {
  const dir = mkdtempSync(join(tmpdir(), "probe-raw-"));
  const t = performance.now();
  const h = await open(join(dir, "f"), "w");
  for (let at = 0; at < big.length; at += piece) {
    await h.write(big.subarray(at, at + piece), 0, undefined, at);
    if (flush) await h.sync();
  }
  if (!flush) await h.sync();
  await h.close();
  add(`40 MB, ${piece / MB} MiB pieces, ${flush ? "flushed after each" : "flushed once at the end"}`, performance.now() - t);
}

test("probe", async () => {
  await patch();
  const big = new Uint8Array(40 * MB).fill(9);
  for (let i = 0; i < ROUNDS; i++) { await timed("make 40 MB", () => new Uint8Array(40 * MB).fill(9)); await row(big); next(); }
  table("the test row's own work, 40 MB");
  for (let i = 0; i < ROUNDS; i++) { await row(undefined); next(); }
  table("the same save with no picture");
  for (let i = 0; i < ROUNDS; i++) { await engine(big); next(); }
  table("product: host half over the engine's writer");
  for (let i = 0; i < ROUNDS; i++) { for (const [p, f] of [[1, true], [8, true], [1, false], [8, false]] as const) await raw(big, p * MB, f); next(); }
  table("plain file calls");
}, 900_000);
