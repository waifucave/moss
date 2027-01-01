// The pieced write (`files.writeBegin`, `files.writePiece`, `files.writeEnd`; `files-pieced/pieced.ts`): a file bigger
// than one call carries, written in pieces through the plugin API's files routes, seen whole or not at all, the same on
// a tree path of this computer, another computer's over the link, and a picked save file.
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import { appendFileSync, chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { filesApiRoutes } from "../../src/computers/api";
import { ContractError, isContractError } from "../../src/contracts/common";
import { MossFence } from "../../src/fence/fence";
import { grantFiles, PluginGrants } from "../../src/fence/plugin-grants";
import { closeAllPiecedWrites, dropPluginPiecedWrites, PiecedWrites, usePiecedRecord, type PiecedBackend } from "../../src/files-pieced/pieced";
import { treePiecedBackend } from "../../src/files-pieced/tree-backend";
import { MOUNT_GRANT_MAX_MS } from "../../src/tree/mount-grants";
import type { CoreTree } from "../../src/tree/tree";
import { answersFor, makePhone } from "../tree/answer-support";
import { Cluster, until } from "../tree/cluster-support";

const MB = 1024 * 1024;
const PIECE = 4 * MB;
const ctx = (pluginId = "office") => ({ pluginId, caller: { kind: "plugin" as const, pluginId } });
const rejection = async (p: Promise<unknown>) => p.then(() => undefined, (e: unknown) => e);
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
type Routes = ReturnType<typeof filesApiRoutes>;

/** Writes `bytes` through the routes in pieces and commits; the handle. */
async function piecedWrite(files: Routes, path: string, bytes: Uint8Array, who = ctx()): Promise<void> {
  const { handle } = (await files["files.writeBegin"]!([path], who)) as { handle: string };
  for (let at = 0; at < bytes.length; at += PIECE) await files["files.writePiece"]!([handle, bytes.subarray(at, Math.min(at + PIECE, bytes.length)), at], who);
  await files["files.writeEnd"]!([handle, { commit: true }], who);
}

/** The names in a folder, the temp a pieced write leaves (`.<name>.moss-write-…`) easy to see. */
const temps = (dir: string) => readdirSync(dir).filter((n) => n.includes(".moss-write-"));

let cluster: Cluster | undefined;
afterEach(() => { cluster?.close(); cluster = undefined; });
const dirs: string[] = [];
afterAll(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

describe("a pieced write to a tree path", () => {
  test("a 40 MB file in pieces on this computer: the bytes match and no temp is left", async () => {
    cluster = new Cluster();
    const studio = await cluster.add("Studio");
    await cluster.join();
    mkdirSync(join(studio.home, "Decks"), { recursive: true });
    const files = filesApiRoutes(studio.node.tree, undefined, new PiecedWrites({ timer: false }));
    const big = new Uint8Array(randomBytes(40 * MB));
    await piecedWrite(files, "home/Studio/Decks/big.pptx", big);
    const back = readFileSync(join(studio.home, "Decks/big.pptx"));
    console.log(`tree path: wrote ${back.length} bytes, hash match ${sha(back) === sha(big)}, temps left ${temps(join(studio.home, "Decks")).length}`);
    expect([back.length, sha(back)]).toEqual([big.length, sha(big)]);
    expect(temps(join(studio.home, "Decks"))).toEqual([]);
  }, 120_000);

  test("a bot and the panel save the same sheet together: one whole file wins and the other save reports a conflict", async () => {
    cluster = new Cluster();
    const studio = await cluster.add("Studio");
    await cluster.join();
    const path = "home/Studio/Budget.xlsx", disk = join(studio.home, "Budget.xlsx");
    writeFileSync(disk, "old");
    // Run through independent routes so the result cannot depend on a queue shared by one handle.
    const save = async (text: string) => {
      const files = filesApiRoutes(studio.node.tree, undefined, new PiecedWrites({ timer: false }));
      const { handle } = await files["files.writeBegin"]!([path], ctx()) as { handle: string };
      await files["files.writePiece"]!([handle, new TextEncoder().encode(text), 0], ctx());
      return () => files["files.writeEnd"]!([handle, { commit: true }], ctx());
    };
    const [bot, panel] = await Promise.all([save("bot"), save("person")]);
    const results = await Promise.allSettled([bot(), panel()]);
    expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
    const lost = results.find(r => r.status === "rejected");
    expect(lost?.status === "rejected" && isContractError(lost.reason, "conflict")).toBe(true);
    expect(readFileSync(disk, "utf8")).toBe(results[0]!.status === "fulfilled" ? "bot" : "person");
    expect(temps(studio.home)).toEqual([]);

    const pending = await save("another edit");
    await filesApiRoutes(studio.node.tree)["files.write"]!([path, "a bot wrote while Save was in flight"], ctx("creative"));
    expect(isContractError(await rejection(Promise.resolve(pending())), "conflict")).toBe(true);
    expect(readFileSync(disk, "utf8")).toBe("a bot wrote while Save was in flight");
    expect(temps(studio.home)).toEqual([]);
  }, 60_000);

  test("a reader sees the old file until the commit, then the whole new one", async () => {
    cluster = new Cluster();
    const studio = await cluster.add("Studio");
    await cluster.join();
    mkdirSync(join(studio.home, "Decks"), { recursive: true });
    writeFileSync(join(studio.home, "Decks/talk.pptx"), "OLD DECK");
    const files = filesApiRoutes(studio.node.tree, undefined, new PiecedWrites({ timer: false }));
    const fresh = new Uint8Array(randomBytes(9 * MB));
    const { handle } = (await files["files.writeBegin"]!(["home/Studio/Decks/talk.pptx"], ctx())) as { handle: string };
    const seen: string[] = [];
    for (let at = 0; at < fresh.length; at += PIECE) {
      await files["files.writePiece"]!([handle, fresh.subarray(at, Math.min(at + PIECE, fresh.length)), at], ctx());
      seen.push(await files["files.readText"]!(["home/Studio/Decks/talk.pptx"], ctx()) as string);
    }
    console.log(`reader during the write saw: ${JSON.stringify(seen)}`);
    expect(seen).toEqual(["OLD DECK", "OLD DECK", "OLD DECK"]);
    await files["files.writeEnd"]!([handle, { commit: true }], ctx());
    expect(sha(readFileSync(join(studio.home, "Decks/talk.pptx")))).toBe(sha(fresh));
  }, 60_000);

  test("a failed write (a refused piece, then no commit) and a plain commit:false leave the original untouched and no temp", async () => {
    cluster = new Cluster();
    const studio = await cluster.add("Studio");
    await cluster.join();
    mkdirSync(join(studio.home, "Decks"), { recursive: true });
    writeFileSync(join(studio.home, "Decks/talk.pptx"), "OLD DECK");
    const files = filesApiRoutes(studio.node.tree, undefined, new PiecedWrites({ timer: false }));
    const { handle } = (await files["files.writeBegin"]!(["home/Studio/Decks/talk.pptx"], ctx())) as { handle: string };
    await files["files.writePiece"]!([handle, new Uint8Array(1000), 0], ctx());
    // A piece past what is written leaves a gap: refused.
    const gap = await rejection(files["files.writePiece"]!([handle, new Uint8Array(10), 5000], ctx()));
    expect(isContractError(gap, "invalid")).toBe(true);
    expect(temps(join(studio.home, "Decks")).length).toBe(1);
    await files["files.writeEnd"]!([handle, { commit: false }], ctx());
    // The handle is gone once ended.
    expect(isContractError(await rejection(files["files.writePiece"]!([handle, new Uint8Array(1), 0], ctx())), "not_found")).toBe(true);
    const second = (await files["files.writeBegin"]!(["home/Studio/Decks/talk.pptx"], ctx())) as { handle: string };
    await files["files.writePiece"]!([second.handle, new Uint8Array(4096), 0], ctx());
    await files["files.writeEnd"]!([second.handle, { commit: false }], ctx());
    console.log(`after a failed write and a commit:false: original ${JSON.stringify(readFileSync(join(studio.home, "Decks/talk.pptx"), "utf8"))}, temps left ${temps(join(studio.home, "Decks")).length}`);
    expect(readFileSync(join(studio.home, "Decks/talk.pptx"), "utf8")).toBe("OLD DECK");
    expect(temps(join(studio.home, "Decks"))).toEqual([]);
  }, 60_000);

  test("another plugin's handle is refused, and a path the plugin may not write is refused at begin", async () => {
    cluster = new Cluster();
    const studio = await cluster.add("Studio");
    await cluster.join();
    mkdirSync(join(studio.home, "Decks"), { recursive: true });
    const files = filesApiRoutes(studio.node.tree, undefined, new PiecedWrites({ timer: false }));
    const { handle } = (await files["files.writeBegin"]!(["home/Studio/Decks/mine.bin"], ctx("office"))) as { handle: string };
    const piece = await rejection(files["files.writePiece"]!([handle, new Uint8Array(4), 0], ctx("other")));
    const end = await rejection(files["files.writeEnd"]!([handle, { commit: true }], ctx("other")));
    console.log(`another plugin's handle: piece not_found ${isContractError(piece, "not_found")}, end not_found ${isContractError(end, "not_found")}`);
    expect([isContractError(piece, "not_found"), isContractError(end, "not_found")]).toEqual([true, true]);
    // Still the owner's to use.
    await files["files.writePiece"]!([handle, new TextEncoder().encode("mine"), 0], ctx("office"));
    await files["files.writeEnd"]!([handle, { commit: true }], ctx("office"));
    expect(readFileSync(join(studio.home, "Decks/mine.bin"), "utf8")).toBe("mine");
    // The MOSS home's run folder is fenced: refused at begin, nothing made there.
    mkdirSync(join(studio.home, ".moss/run"), { recursive: true });
    const fenced = await rejection(files["files.writeBegin"]!(["home/Studio/.moss/run/big.bin"], ctx()));
    console.log(`a fenced path at begin: fenced ${isContractError(fenced, "fenced")}, temps there ${temps(join(studio.home, ".moss/run")).length}`);
    expect(isContractError(fenced, "fenced")).toBe(true);
    expect(temps(join(studio.home, ".moss/run"))).toEqual([]);
  }, 60_000);

  test("an abandoned handle's temp is removed after its lifetime", async () => {
    cluster = new Cluster();
    const studio = await cluster.add("Studio");
    await cluster.join();
    mkdirSync(join(studio.home, "Decks"), { recursive: true });
    let now = 1_000_000;
    const store = new PiecedWrites({ timer: false, idleMs: 60_000, now: () => now });
    const files = filesApiRoutes(studio.node.tree, undefined, store);
    const { handle } = (await files["files.writeBegin"]!(["home/Studio/Decks/left.bin"], ctx())) as { handle: string };
    await files["files.writePiece"]!([handle, new Uint8Array(1024), 0], ctx());
    now += 59_000;
    expect(await store.sweep()).toBe(0);
    expect(temps(join(studio.home, "Decks")).length).toBe(1);
    now += 1_000;
    const swept = await store.sweep();
    console.log(`abandoned after its lifetime: swept ${swept}, temps left ${temps(join(studio.home, "Decks")).length}, handle not_found ${isContractError(await rejection(files["files.writePiece"]!([handle, new Uint8Array(1), 1024], ctx())), "not_found")}`);
    expect(swept).toBe(1);
    expect(temps(join(studio.home, "Decks"))).toEqual([]);
    expect(existsSync(join(studio.home, "Decks/left.bin"))).toBe(false);
  }, 60_000);

  test("the engine's stop ends every pieced write, and a plugin stopped or removed loses its own: their temps go", async () => {
    cluster = new Cluster();
    const studio = await cluster.add("Studio");
    await cluster.join();
    mkdirSync(join(studio.home, "Decks"), { recursive: true });
    const files = filesApiRoutes(studio.node.tree, undefined, new PiecedWrites({ timer: false }));
    const begin = async (name: string, who = ctx()) => ((await files["files.writeBegin"]!([`home/Studio/Decks/${name}`], who)) as { handle: string }).handle;
    const mine = await begin("a.bin");
    const theirs = await begin("b.bin", ctx("other"));
    await files["files.writePiece"]!([mine, new Uint8Array(4096), 0], ctx());
    expect(temps(join(studio.home, "Decks")).length).toBe(2);
    expect(await dropPluginPiecedWrites("office")).toBe(1);
    const dropped = await rejection(files["files.writePiece"]!([mine, new Uint8Array(1), 4096], ctx()));
    console.log(`a plugin removed: its handle not_found ${isContractError(dropped, "not_found")}, temps left ${temps(join(studio.home, "Decks")).length} (the other plugin's)`);
    expect(isContractError(dropped, "not_found")).toBe(true);
    expect(temps(join(studio.home, "Decks")).length).toBe(1);
    await files["files.writePiece"]!([theirs, new Uint8Array(10), 0], ctx("other"));
    await closeAllPiecedWrites();
    console.log(`the engine's stop: temps left ${temps(join(studio.home, "Decks")).length}`);
    expect(temps(join(studio.home, "Decks"))).toEqual([]);
    expect(isContractError(await rejection(files["files.writePiece"]!([theirs, new Uint8Array(1), 10], ctx("other"))), "not_found")).toBe(true);
  }, 60_000);

  test("a piece that fails after part of it landed, then a shorter retry: the commit cuts the file to the length written", async () => {
    cluster = new Cluster();
    const studio = await cluster.add("Studio");
    await cluster.join();
    mkdirSync(join(studio.home, "Decks"), { recursive: true });
    const store = new PiecedWrites({ timer: false });
    let failNext = false;
    const h = await store.begin("office", async () => {
      const b = await treePiecedBackend(studio.node.tree, "home/Studio/Decks/cut.bin", { kind: "plugin", pluginId: "office" });
      return { ...b, piece: async (offset: number, bytes: Uint8Array) => { await b.piece(offset, bytes); if (failNext) { failNext = false; throw new Error("the link dropped"); } } };
    });
    await store.piece("office", h, 0, new Uint8Array(1000).fill(1));
    failNext = true;
    expect(((await rejection(store.piece("office", h, 1000, new Uint8Array(5000).fill(2)))) as Error).message).toBe("the link dropped");
    await store.piece("office", h, 1000, new Uint8Array(100).fill(3));
    await store.end("office", h, true);
    const back = readFileSync(join(studio.home, "Decks/cut.bin"));
    console.log(`after a failed piece and a shorter retry: the file is ${back.length} bytes (1100 written)`);
    expect(back.length).toBe(1100);
    expect(back.subarray(1000).every((b) => b === 3)).toBe(true);
  }, 60_000);

  test("a file with other names (a hard link) is refused at begin", async () => {
    cluster = new Cluster();
    const studio = await cluster.add("Studio");
    await cluster.join();
    mkdirSync(join(studio.home, "Decks"), { recursive: true });
    writeFileSync(join(studio.home, "Decks/one.bin"), "ONE");
    linkSync(join(studio.home, "Decks/one.bin"), join(studio.home, "Decks/two.bin"));
    const files = filesApiRoutes(studio.node.tree, undefined, new PiecedWrites({ timer: false }));
    const linked = await rejection(files["files.writeBegin"]!(["home/Studio/Decks/one.bin"], ctx()));
    console.log(`a hard-linked file at begin: refused ${isContractError(linked, "refused")}, temps ${temps(join(studio.home, "Decks")).length}`);
    expect(isContractError(linked, "refused")).toBe(true);
    expect(temps(join(studio.home, "Decks"))).toEqual([]);
  }, 60_000);

  test("another environment's file over the link at automatic: 40 MB in pieces, the bytes match and no temp is left", async () => {
    cluster = new Cluster();
    const studio = await cluster.add("Studio");
    const laptop = await cluster.add("Laptop1");
    await cluster.get("Laptop1").node.registry.setLevel("Laptop1", "automatic", { via: "terminal" });
    await cluster.join();
    mkdirSync(join(laptop.home, "Decks"), { recursive: true });
    writeFileSync(join(laptop.home, "Decks/big.pptx"), "OLD");
    const files = filesApiRoutes(studio.node.tree, undefined, new PiecedWrites({ timer: false }));
    const big = new Uint8Array(randomBytes(40 * MB));
    await piecedWrite(files, "home/Laptop1/Decks/big.pptx", big);
    const back = readFileSync(join(laptop.home, "Decks/big.pptx"));
    console.log(`remote holder: wrote ${back.length} bytes, hash match ${sha(back) === sha(big)}, temps left ${temps(join(laptop.home, "Decks")).length}`);
    expect([back.length, sha(back)]).toEqual([big.length, sha(big)]);
    expect(temps(join(laptop.home, "Decks"))).toEqual([]);
  }, 180_000);
});

describe("a pieced write to another environment at a level that asks", () => {
  // Tree 1.2's create, writeAt and setattr (a mount's) raise no card over the link: where that computer's level asks
  // the user for an edit, the pieced write is refused at begin, with the holder's reason, and nothing is made there.
  test("is refused at begin, saying the user's answer is needed; nothing is left there", async () => {
    cluster = new Cluster();
    const studio = await cluster.add("Studio");
    const laptop = await cluster.add("Laptop1");
    await cluster.join();
    mkdirSync(join(laptop.home, "Decks"), { recursive: true });
    const files = filesApiRoutes(studio.node.tree, undefined, new PiecedWrites({ timer: false }));
    const asked = await rejection(files["files.writeBegin"]!(["home/Laptop1/Decks/big.pptx"], ctx()));
    console.log(`a remote pieced write at the default level: refused ${isContractError(asked, "refused")}, needsAnswer ${(asked as { detail?: { needsAnswer?: boolean } }).detail?.needsAnswer}, temps ${temps(join(laptop.home, "Decks")).length}`);
    expect(isContractError(asked, "refused")).toBe(true);
    expect(temps(join(laptop.home, "Decks"))).toEqual([]);
  }, 60_000);
});

describe("a pieced write to a picked save file (grant:)", () => {
  const SAVE = "grant:22222222-2222-4222-8222-222222222222";
  const OPEN = "grant:11111111-1111-4111-8111-111111111111";
  function picked() {
    const home = realpathSync.native(mkdtempSync(join(tmpdir(), "pieced-grants-")));
    dirs.push(home);
    const moss = join(home, ".moss");
    for (const d of ["Documents", ".moss/plugins-state"]) mkdirSync(join(home, d), { recursive: true });
    writeFileSync(join(home, "Documents/talk.pptx"), "OLD DECK");
    writeFileSync(join(home, "Documents/source.pptx"), "SOURCE");
    const fenced = () => new MossFence({ home, mossHome: moss }).fencedSet();
    const grants = new PluginGrants({ mossHome: moss, userHome: home, fenced, installed: (id) => id === "office" || id === "other", now: () => 1000 });
    grants.add({ pluginId: "office", token: SAVE, path: join(home, "Documents/talk.pptx"), kind: "file", access: "write" });
    grants.add({ pluginId: "office", token: OPEN, path: join(home, "Documents/source.pptx"), kind: "file", access: "read" });
    // A tree that answers nothing: a `grant:` path must never reach it.
    const tree = new Proxy({}, { get: () => () => { throw new Error("the tree was asked"); } }) as unknown as CoreTree;
    const store = new PiecedWrites({ timer: false });
    return { home, files: filesApiRoutes(tree, () => grantFiles(grants), store), store };
  }

  test("a picked file changed during a panel save keeps the new contents", async () => {
    const { home, files } = picked(), file = join(home, "Documents/talk.pptx");
    const { handle } = await files["files.writeBegin"]!([SAVE], ctx()) as { handle: string };
    await files["files.writePiece"]!([handle, new TextEncoder().encode("panel"), 0], ctx());
    writeFileSync(file, "bot");
    const refused = await rejection(Promise.resolve(files["files.writeEnd"]!([handle, { commit: true }], ctx())));
    expect(isContractError(refused, "conflict")).toBe(true);
    expect(String(refused)).toContain("file changed");
    expect(readFileSync(file, "utf8")).toBe("bot");
    expect(temps(join(home, "Documents"))).toEqual([]);
  });

  test("40 MB into the picked save file: the bytes match, no temp is left, and a reader saw the old file until the commit", async () => {
    const { home, files } = picked();
    const big = new Uint8Array(randomBytes(40 * MB));
    const { handle } = (await files["files.writeBegin"]!([SAVE], ctx())) as { handle: string };
    let oldSeen = true;
    for (let at = 0; at < big.length; at += PIECE) {
      await files["files.writePiece"]!([handle, big.subarray(at, Math.min(at + PIECE, big.length)), at], ctx());
      oldSeen &&= (await files["files.readText"]!([SAVE], ctx())) === "OLD DECK";
    }
    await files["files.writeEnd"]!([handle, { commit: true }], ctx());
    const back = readFileSync(join(home, "Documents/talk.pptx"));
    console.log(`picked save file: wrote ${back.length} bytes, hash match ${sha(back) === sha(big)}, old file seen during the write ${oldSeen}, temps left ${temps(join(home, "Documents")).length}`);
    expect([back.length, sha(back), oldSeen]).toEqual([big.length, sha(big), true]);
    expect(temps(join(home, "Documents"))).toEqual([]);
    // Windows has no mode bits beyond the read-only mark.
    expect(statSync(join(home, "Documents/talk.pptx")).mode & 0o777).toBe(process.platform === "win32" ? 0o666 : 0o644);
  }, 120_000);

  test("refused: an open pick at begin, another plugin's handle; commit:false leaves the original and no temp", async () => {
    const { home, files } = picked();
    const open = await rejection(files["files.writeBegin"]!([OPEN], ctx()));
    expect(isContractError(open, "refused")).toBe(true);
    const otherToken = await rejection(files["files.writeBegin"]!([SAVE], ctx("other")));
    expect(isContractError(otherToken, "not_found")).toBe(true);
    const { handle } = (await files["files.writeBegin"]!([SAVE], ctx())) as { handle: string };
    await files["files.writePiece"]!([handle, new Uint8Array(2048), 0], ctx());
    expect(isContractError(await rejection(files["files.writePiece"]!([handle, new Uint8Array(1), 0], ctx("other"))), "not_found")).toBe(true);
    await files["files.writeEnd"]!([handle, { commit: false }], ctx());
    console.log(`picked file refusals: open pick refused ${isContractError(open, "refused")}, original ${JSON.stringify(readFileSync(join(home, "Documents/talk.pptx"), "utf8"))}, temps left ${temps(join(home, "Documents")).length}`);
    expect(readFileSync(join(home, "Documents/talk.pptx"), "utf8")).toBe("OLD DECK");
    expect(temps(join(home, "Documents"))).toEqual([]);
  });
});

describe("a pieced write to a picked save file (grant:): the rest", () => {
  test("a hard-linked save file is refused at begin; a read-only one is refused in plain words and stays; a failed piece's tail is cut", async () => {
    const home = realpathSync.native(mkdtempSync(join(tmpdir(), "pieced-grants-")));
    dirs.push(home);
    const moss = join(home, ".moss");
    for (const d of ["Documents", ".moss/plugins-state"]) mkdirSync(join(home, d), { recursive: true });
    writeFileSync(join(home, "Documents/ro.pptx"), "OLD");
    chmodSync(join(home, "Documents/ro.pptx"), 0o444);
    writeFileSync(join(home, "Documents/one.pptx"), "ONE");
    linkSync(join(home, "Documents/one.pptx"), join(home, "Documents/two.pptx"));
    const grants = new PluginGrants({ mossHome: moss, userHome: home, fenced: () => new MossFence({ home, mossHome: moss }).fencedSet(), installed: () => true, now: () => 1000 });
    const RO = "grant:33333333-3333-4333-8333-333333333333", LINKED = "grant:44444444-4444-4444-8444-444444444444";
    grants.add({ pluginId: "office", token: RO, path: join(home, "Documents/ro.pptx"), kind: "file", access: "write" });
    grants.add({ pluginId: "office", token: LINKED, path: join(home, "Documents/one.pptx"), kind: "file", access: "write" });
    const picked = grantFiles(grants);
    const tree = new Proxy({}, { get: () => () => { throw new Error("the tree was asked"); } }) as unknown as CoreTree;
    const files = filesApiRoutes(tree, () => picked, new PiecedWrites({ timer: false }));
    expect(isContractError(await rejection(files["files.writeBegin"]!([LINKED], ctx())), "refused")).toBe(true);
    // Marked read-only: refused at begin, before any bytes, and by a plain write.
    const marked = await rejection(files["files.writeBegin"]!([RO], ctx()));
    expect((marked as Error).message).toBe("ro.pptx is read-only on this environment, so it wasn't written over. Save it under another name.");
    const plain = await rejection(Promise.resolve().then(() => files["files.write"]!([RO, "NEW"], ctx())));
    expect((plain as Error).message).toBe((marked as Error).message);
    expect([readFileSync(join(home, "Documents/ro.pptx"), "utf8"), temps(join(home, "Documents"))]).toEqual(["OLD", []]);
    chmodSync(join(home, "Documents/ro.pptx"), 0o644);
    // Marked while a write is under way: the commit says so, and the temp goes.
    const store = new PiecedWrites({ timer: false });
    const late = await store.begin("office", () => picked.pieced("office", RO));
    await store.piece("office", late, 0, new Uint8Array(10).fill(9));
    chmodSync(join(home, "Documents/ro.pptx"), 0o444);
    expect(((await rejection(store.end("office", late, true))) as Error).message).toBe((marked as Error).message);
    expect([readFileSync(join(home, "Documents/ro.pptx"), "utf8"), temps(join(home, "Documents"))]).toEqual(["OLD", []]);
    chmodSync(join(home, "Documents/ro.pptx"), 0o644);
    let failNext = false;
    const h = await store.begin("office", async () => {
      const b = await picked.pieced("office", RO);
      return { ...b, piece: async (offset: number, bytes: Uint8Array) => { await b.piece(offset, bytes); if (failNext) { failNext = false; throw new Error("disk hiccup"); } } };
    });
    await store.piece("office", h, 0, new Uint8Array(1000).fill(1));
    failNext = true;
    await rejection(store.piece("office", h, 1000, new Uint8Array(5000).fill(2)));
    await store.piece("office", h, 1000, new Uint8Array(100).fill(3));
    await store.end("office", h, true);
    expect(readFileSync(join(home, "Documents/ro.pptx")).length).toBe(1100);
    expect(temps(join(home, "Documents"))).toEqual([]);
    expect(readFileSync(join(home, "Documents/two.pptx"), "utf8")).toBe("ONE");
  });

  // Windows has no folder that refuses new files by its mode, and root is refused nothing.
  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)("a folder that can't be written is said in words, not by the system's code", async () => {
    const home = realpathSync.native(mkdtempSync(join(tmpdir(), "pieced-grants-")));
    dirs.push(home);
    const moss = join(home, ".moss"), shut = join(home, "Documents");
    for (const d of ["Documents", ".moss/plugins-state"]) mkdirSync(join(home, d), { recursive: true });
    const grants = new PluginGrants({ mossHome: moss, userHome: home, fenced: () => new MossFence({ home, mossHome: moss }).fencedSet(), installed: () => true, now: () => 1000, name: () => "Studio" });
    const SHUT = "grant:55555555-5555-4555-8555-555555555555";
    grants.add({ pluginId: "office", token: SHUT, path: join(shut, "new.pptx"), kind: "file", access: "write" });
    const picked = grantFiles(grants);
    const said = "new.pptx can't be written on Studio: the system doesn't allow it there. Save it under another name or in another folder.";
    chmodSync(shut, 0o555);
    try {
      expect(((await rejection(picked.pieced("office", SHUT))) as Error).message).toBe(said);
      await expect(picked.write("office", SHUT, Buffer.from("NEW"))).rejects.toThrow(said);
    } finally { chmodSync(shut, 0o755); }
    expect(temps(shut)).toEqual([]);
  });

  test("a crash's leftover temp on this disk is removed at the next start, from the record in the run folder", async () => {
    const home = realpathSync.native(mkdtempSync(join(tmpdir(), "pieced-record-")));
    dirs.push(home);
    const moss = join(home, ".moss"), run = join(moss, "run");
    for (const d of ["Documents", ".moss/plugins-state"]) mkdirSync(join(home, d), { recursive: true });
    writeFileSync(join(home, "Documents/talk.pptx"), "OLD");
    writeFileSync(join(home, "Documents/.keep.moss-write-0123456789abcdef.txt"), "not a temp's name");
    const grants = new PluginGrants({ mossHome: moss, userHome: home, fenced: () => new MossFence({ home, mossHome: moss }).fencedSet(), installed: () => true, now: () => 1000 });
    const SAVE = "grant:55555555-5555-4555-8555-555555555555";
    grants.add({ pluginId: "office", token: SAVE, path: join(home, "Documents/talk.pptx"), kind: "file", access: "write" });
    expect(usePiecedRecord(run)).toBe(0);
    const store = new PiecedWrites({ timer: false });
    const picked = grantFiles(grants);
    const h = await store.begin("office", async () => picked.pieced("office", SAVE));
    await store.piece("office", h, 0, new Uint8Array(2048));
    const recorded = (JSON.parse(readFileSync(join(run, "pieced-writes.json"), "utf8")) as { temps: string[] }).temps;
    expect(recorded.map((t) => t.startsWith(join(home, "Documents", ".talk.pptx.moss-write-")))).toEqual([true]);
    // The engine dies here; the next start reads the record.
    const removed = usePiecedRecord(run);
    console.log(`the next start: removed ${removed}, temps left ${temps(join(home, "Documents")).length - 1} (besides a file that only looks like one), original ${readFileSync(join(home, "Documents/talk.pptx"), "utf8")}`);
    expect(removed).toBe(1);
    expect(temps(join(home, "Documents"))).toEqual([".keep.moss-write-0123456789abcdef.txt"]);
    expect(readFileSync(join(home, "Documents/talk.pptx"), "utf8")).toBe("OLD");
    await store.close();
  });
});

describe("the store", () => {
  /** A backend that records what it was asked. */
  function recorder() {
    const log: string[] = [];
    const backend: PiecedBackend = {
      async piece(offset, bytes) { log.push(`piece ${offset}+${bytes.length}`); },
      async commit(length) { log.push(`commit ${length}`); throw new Error("disk full"); },
      async abort() { log.push("abort"); },
    };
    return { log, backend };
  }

  test("a failed commit removes the temp and says why; pieces run in order; a plugin's open handles are capped", async () => {
    const store = new PiecedWrites({ timer: false });
    const { log, backend } = recorder();
    const h = await store.begin("office", async () => backend);
    await Promise.all([store.piece("office", h, 0, new Uint8Array(10)), store.piece("office", h, 10, new Uint8Array(5)), store.piece("office", h, 5, new Uint8Array(5))]);
    const failed = await rejection(store.end("office", h, true));
    expect((failed as Error).message).toBe("disk full");
    expect(log).toEqual(["piece 0+10", "piece 10+5", "piece 5+5", "commit 15", "abort"]);
    const open: string[] = [];
    for (let i = 0; i < 16; i++) open.push(await store.begin("office", async () => recorder().backend));
    expect(isContractError(await rejection(store.begin("office", async () => recorder().backend)), "refused")).toBe(true);
    // Another plugin's are its own.
    await store.begin("other", async () => recorder().backend);
    await store.close();
    expect(store.size).toBe(0);
  });
});

describe("a pieced write to another computer: one grant for the whole write", () => {
  /** Studio writes to Laptop1, whose level is `level`; the person answers Laptop1's cards on their phone. */
  async function pair(level?: "automatic") {
    const phone = await makePhone();
    cluster = new Cluster();
    const studio = await cluster.add("Studio", { answers: () => answersFor(phone), askUser: () => phone.ask });
    const laptop = await cluster.add("Laptop1", { answers: () => answersFor(phone), askUser: () => phone.ask });
    if (level !== undefined) await cluster.get("Laptop1").node.registry.setLevel("Laptop1", level, { via: "terminal" });
    await cluster.join();
    mkdirSync(join(laptop.home, "Decks"), { recursive: true });
    const files = filesApiRoutes(studio.node.tree, undefined, new PiecedWrites({ timer: false }));
    const grants = () => laptop.node.holder.mountGrants.size;
    return { phone, laptop, files, grants, cards: () => phone.shown.map((s) => s.method) };
  }

  test("a pieced write to another environment at a level that asks: one card at begin, answered yes, the write lands, no card on later pieces", async () => {
    const { laptop, files, grants, cards } = await pair();
    writeFileSync(join(laptop.home, "Decks/big.pptx"), "OLD");
    const big = new Uint8Array(randomBytes(9 * MB));
    const { handle } = (await files["files.writeBegin"]!(["home/Laptop1/Decks/big.pptx"], ctx())) as { handle: string };
    const atBegin = cards().length;
    for (let at = 0; at < big.length; at += PIECE) await files["files.writePiece"]!([handle, big.subarray(at, Math.min(at + PIECE, big.length)), at], ctx());
    const grantsDuring = grants();
    await files["files.writeEnd"]!([handle, { commit: true }], ctx());
    const back = readFileSync(join(laptop.home, "Decks/big.pptx"));
    console.log(`asked at begin: cards ${JSON.stringify(cards())} (${atBegin} at begin), grants during ${grantsDuring}, after ${grants()}, hash match ${sha(back) === sha(big)}, temps ${temps(join(laptop.home, "Decks")).length}`);
    expect(cards()).toEqual(["tree.grant"]);
    expect(atBegin).toBe(1);
    expect(grantsDuring).toBe(1);
    expect(sha(back)).toBe(sha(big));
    expect(temps(join(laptop.home, "Decks"))).toEqual([]);
    expect(grants()).toBe(0);
  }, 60_000);

  test("answered no: refused at begin, nothing written", async () => {
    const { phone, laptop, files, grants, cards } = await pair();
    writeFileSync(join(laptop.home, "Decks/talk.pptx"), "OLD DECK");
    phone.deny = true;
    const no = await rejection(files["files.writeBegin"]!(["home/Laptop1/Decks/talk.pptx"], ctx()));
    const made = await rejection(files["files.writeBegin"]!(["home/Laptop1/Decks/New/fresh.pptx", { createDirs: true }], ctx()));
    console.log(`answered no: refused ${isContractError(no, "refused")} and ${isContractError(made, "refused")}, cards ${cards().length}, original ${readFileSync(join(laptop.home, "Decks/talk.pptx"), "utf8")}, temps ${temps(join(laptop.home, "Decks")).length}, folder made ${existsSync(join(laptop.home, "Decks/New"))}, grants ${grants()}`);
    expect([isContractError(no, "refused"), isContractError(made, "refused")]).toEqual([true, true]);
    expect(cards()).toEqual(["tree.grant", "tree.grant"]);
    expect(readFileSync(join(laptop.home, "Decks/talk.pptx"), "utf8")).toBe("OLD DECK");
    expect(temps(join(laptop.home, "Decks"))).toEqual([]);
    expect(existsSync(join(laptop.home, "Decks/New"))).toBe(false);
    expect(grants()).toBe(0);
  }, 60_000);

  test("a grant does not outlive its write: committed, ended without commit, or with folders made, a later write asks again", async () => {
    const { laptop, files, grants, cards } = await pair();
    await piecedWrite(files, "home/Laptop1/Decks/one.bin", new TextEncoder().encode("first"));
    const afterFirst = [cards().length, grants()];
    const { handle } = (await files["files.writeBegin"]!(["home/Laptop1/Decks/one.bin"], ctx())) as { handle: string };
    await files["files.writePiece"]!([handle, new Uint8Array(64), 0], ctx());
    await files["files.writeEnd"]!([handle, { commit: false }], ctx());
    const afterAbort = [cards().length, grants()];
    const { handle: made } = (await files["files.writeBegin"]!(["home/Laptop1/Decks/A/B/two.bin", { createDirs: true }], ctx())) as { handle: string };
    await files["files.writePiece"]!([made, new TextEncoder().encode("second"), 0], ctx());
    await files["files.writeEnd"]!([made, { commit: true }], ctx());
    const afterMade = [cards().length, grants()];
    console.log(`grants after each write: committed ${JSON.stringify(afterFirst)}, ended ${JSON.stringify(afterAbort)}, folders made ${JSON.stringify(afterMade)} ([cards so far, grants held])`);
    expect([afterFirst, afterAbort, afterMade]).toEqual([[1, 0], [2, 0], [3, 0]]);
    expect(readFileSync(join(laptop.home, "Decks/one.bin"), "utf8")).toBe("first");
    expect(readFileSync(join(laptop.home, "Decks/A/B/two.bin"), "utf8")).toBe("second");
    expect(temps(join(laptop.home, "Decks"))).toEqual([]);
  }, 60_000);

  test("another environment's fenced target is refused at begin, as a write there is, and no card is shown", async () => {
    const { laptop, files, grants, cards } = await pair();
    // Files this computer keeps from other computers' writes, in folders they may list: a shell's start file in the
    // home, and one in a folder that isn't there yet (made only with the write).
    writeFileSync(join(laptop.home, ".bashrc"), "# mine");
    const [parent, missing] = process.platform === "win32" ? ["Documents", "Documents/PowerShell"] : [".config", ".config/environment.d"];
    mkdirSync(join(laptop.home, parent), { recursive: true });
    const fenced = await rejection(files["files.writeBegin"]!(["home/Laptop1/.bashrc"], ctx()));
    const made = await rejection(files["files.writeBegin"]!([`home/Laptop1/${missing}/x.conf`, { createDirs: true }], ctx()));
    console.log(`a fenced target on another computer: ${(fenced as { code?: string }).code} and ${(made as { code?: string }).code}, cards ${cards().length}, temps ${temps(laptop.home).length}, folder made ${existsSync(join(laptop.home, missing))}, grants ${grants()}`);
    expect([isContractError(fenced, "fenced"), isContractError(made, "fenced")]).toEqual([true, true]);
    expect(cards()).toEqual([]);
    expect(temps(laptop.home)).toEqual([]);
    expect(readFileSync(join(laptop.home, ".bashrc"), "utf8")).toBe("# mine");
    expect(existsSync(join(laptop.home, missing))).toBe(false);
    expect(grants()).toBe(0);
  }, 60_000);

  test("a link drop, then an end without commit after the link is back: the temp is removed on the other environment, no second card, the file untouched", async () => {
    const { laptop, files, grants, cards } = await pair();
    const studio = cluster!.get("Studio");
    writeFileSync(join(laptop.home, "Decks/left.bin"), "OLD");
    const { handle } = (await files["files.writeBegin"]!(["home/Laptop1/Decks/left.bin"], ctx())) as { handle: string };
    await files["files.writePiece"]!([handle, new Uint8Array(64), 0], ctx());
    cluster!.net.partition(studio.device, laptop.device);
    await until(() => grants() === 0);
    const leftAfterDrop = laptop.node.holder.mountGrants.temps.left;
    cluster!.net.heal(studio.device, laptop.device);
    const ended = await rejection(files["files.writeEnd"]!([handle, { commit: false }], ctx()));
    console.log(`after a dropped link, an end without commit: error ${ended === undefined ? "none" : (ended as Error).message}, cards ${JSON.stringify(cards())}, leftovers after the drop ${leftAfterDrop}, temps left ${temps(join(laptop.home, "Decks")).length}, file ${readFileSync(join(laptop.home, "Decks/left.bin"), "utf8")}, records ${JSON.stringify(laptop.node.holder.mountGrants.temps)}`);
    expect(ended).toBeUndefined();
    expect(cards()).toEqual(["tree.grant"]);
    expect(leftAfterDrop).toBe(1);
    expect(temps(join(laptop.home, "Decks"))).toEqual([]);
    expect(readFileSync(join(laptop.home, "Decks/left.bin"), "utf8")).toBe("OLD");
    expect(laptop.node.holder.mountGrants.temps).toEqual({ live: 0, left: 0 });
  }, 60_000);

  test("another environment's hard-linked target is refused at begin, before any card", async () => {
    const asks = await pair();
    writeFileSync(join(asks.laptop.home, "Decks/one.bin"), "ONE");
    linkSync(join(asks.laptop.home, "Decks/one.bin"), join(asks.laptop.home, "Decks/two.bin"));
    const linked = await rejection(asks.files["files.writeBegin"]!(["home/Laptop1/Decks/one.bin"], ctx()));
    console.log(`a hard-linked file on another environment at begin: refused ${isContractError(linked, "refused")}, cards ${asks.cards().length}, temps ${temps(join(asks.laptop.home, "Decks")).length}`);
    expect(isContractError(linked, "refused")).toBe(true);
    expect(asks.cards()).toEqual([]);
    expect(temps(join(asks.laptop.home, "Decks"))).toEqual([]);
    expect(readFileSync(join(asks.laptop.home, "Decks/two.bin"), "utf8")).toBe("ONE");
  }, 60_000);

  test("an environment on an older tree protocol (unsupported) keeps today's path: written at automatic, refused at begin where it asks", async () => {
    const older = (laptop: { device: string }) => cluster!.net.peer(laptop.device)!.handle("tree.grant", async () => { throw new ContractError("unsupported", "Laptop1 speaks tree protocol 1.3, which can't take tree.grant as asked"); });
    const auto = await pair("automatic");
    older(auto.laptop);
    await piecedWrite(auto.files, "home/Laptop1/Decks/old.bin", new TextEncoder().encode("written"));
    const written = readFileSync(join(auto.laptop.home, "Decks/old.bin"), "utf8");
    cluster?.close();
    const asks = await pair();
    older(asks.laptop);
    const refused = await rejection(asks.files["files.writeBegin"]!(["home/Laptop1/Decks/old.bin"], ctx()));
    console.log(`an older computer: at automatic ${written}, where it asks refused ${isContractError(refused, "refused")}, temps ${temps(join(asks.laptop.home, "Decks")).length}`);
    expect(written).toBe("written");
    expect(isContractError(refused, "refused")).toBe(true);
    expect(temps(join(asks.laptop.home, "Decks"))).toEqual([]);
  }, 60_000);
});

describe("a pieced write to another computer: the grant through a dropped link and a name's other spelling", () => {
  test("the link drops between pieces at automatic: the next piece and the end go on, and no temp is left", async () => {
    cluster = new Cluster();
    const studio = await cluster.add("Studio");
    const laptop = await cluster.add("Laptop1");
    await cluster.get("Laptop1").node.registry.setLevel("Laptop1", "automatic", { via: "terminal" });
    await cluster.join();
    mkdirSync(join(laptop.home, "Decks"), { recursive: true });
    const files = filesApiRoutes(studio.node.tree, undefined, new PiecedWrites({ timer: false }));
    const { handle } = (await files["files.writeBegin"]!(["home/Laptop1/Decks/drop.bin"], ctx())) as { handle: string };
    await files["files.writePiece"]!([handle, new Uint8Array(1000).fill(1), 0], ctx());
    cluster.net.partition(studio.device, laptop.device);
    await until(() => laptop.node.holder.mountGrants.size === 0);
    cluster.net.heal(studio.device, laptop.device);
    await files["files.writePiece"]!([handle, new Uint8Array(1000).fill(2), 1000], ctx());
    await files["files.writeEnd"]!([handle, { commit: true }], ctx());
    const { handle: second } = (await files["files.writeBegin"]!(["home/Laptop1/Decks/drop2.bin"], ctx())) as { handle: string };
    await files["files.writePiece"]!([second, new Uint8Array(10), 0], ctx());
    cluster.net.partition(studio.device, laptop.device);
    await until(() => laptop.node.holder.mountGrants.size === 0);
    cluster.net.heal(studio.device, laptop.device);
    await files["files.writeEnd"]!([second, { commit: false }], ctx());
    console.log(`after a dropped link: the file is ${readFileSync(join(laptop.home, "Decks/drop.bin")).length} bytes (2000 written), the ended one left ${existsSync(join(laptop.home, "Decks/drop2.bin"))}, temps ${temps(join(laptop.home, "Decks")).length}, grants ${laptop.node.holder.mountGrants.size}`);
    expect(readFileSync(join(laptop.home, "Decks/drop.bin")).length).toBe(2000);
    expect(existsSync(join(laptop.home, "Decks/drop2.bin"))).toBe(false);
    expect(temps(join(laptop.home, "Decks"))).toEqual([]);
    expect(laptop.node.holder.mountGrants.size).toBe(0);
  }, 60_000);

  test("a file named in another case than its own (a volume that folds case): the write lands on it", async () => {
    cluster = new Cluster();
    const studio = await cluster.add("Studio");
    const laptop = await cluster.add("Laptop1");
    await cluster.get("Laptop1").node.registry.setLevel("Laptop1", "automatic", { via: "terminal" });
    await cluster.join();
    mkdirSync(join(laptop.home, "Decks"), { recursive: true });
    writeFileSync(join(laptop.home, "Decks/big.pptx"), "OLD");
    if (!existsSync(join(laptop.home, "Decks/BIG.pptx"))) return; // a volume that keeps case apart: two files, nothing to show
    const files = filesApiRoutes(studio.node.tree, undefined, new PiecedWrites({ timer: false }));
    await piecedWrite(files, "home/Laptop1/Decks/BIG.pptx", new TextEncoder().encode("NEW"));
    console.log(`another spelling: names ${JSON.stringify(readdirSync(join(laptop.home, "Decks")))}, text ${readFileSync(join(laptop.home, "Decks/big.pptx"), "utf8")}`);
    expect(readFileSync(join(laptop.home, "Decks/big.pptx"), "utf8")).toBe("NEW");
    expect(temps(join(laptop.home, "Decks"))).toEqual([]);
  }, 60_000);
});

describe("a pieced write to another environment at each level", () => {
  async function at(level: "ask-risky" | "accept-edits" | "read-only", verdict?: "safe" | "risky") {
    const phone = await makePhone();
    const reviewed: string[] = [];
    cluster = new Cluster();
    const studio = await cluster.add("Studio", { answers: () => answersFor(phone), askUser: () => phone.ask });
    const laptop = await cluster.add("Laptop1", {
      answers: () => answersFor(phone), askUser: () => phone.ask,
      ...(verdict === undefined ? {} : { reviewer: () => async (c: { method: string; params: unknown }) => { reviewed.push(`${c.method} ${JSON.stringify(c.params)}`); return verdict; } }),
    });
    await cluster.get("Laptop1").node.registry.setLevel("Laptop1", level, { via: "terminal" });
    await cluster.join();
    mkdirSync(join(laptop.home, "Decks"), { recursive: true });
    const files = filesApiRoutes(studio.node.tree, undefined, new PiecedWrites({ timer: false }));
    const write = async () => {
      const big = new Uint8Array(randomBytes(6 * MB));
      return rejection(piecedWrite(files, "home/Laptop1/Decks/deck.pptx", big)).then((e) => ({ e, ok: e === undefined && sha(readFileSync(join(laptop.home, "Decks/deck.pptx"))) === sha(big) }));
    };
    return { write, cards: () => phone.shown.map((s) => s.method), reviewed, laptop };
  }

  test("ask for risky actions: the reviewer judges the write once (safe: no card; risky: one card, then it lands)", async () => {
    const safe = await at("ask-risky", "safe");
    const s = await safe.write();
    const safeRow = { ok: s.ok, cards: safe.cards(), reviewed: safe.reviewed };
    cluster?.close();
    const risky = await at("ask-risky", "risky");
    const r = await risky.write();
    const riskyRow = { ok: r.ok, cards: risky.cards(), reviewed: risky.reviewed.length };
    console.log(`ask-risky: safe ${JSON.stringify(safeRow)}, risky ${JSON.stringify(riskyRow)}`);
    expect(safeRow).toEqual({ ok: true, cards: [], reviewed: ['tree.grant {"file":"home/Laptop1/Decks/deck.pptx"}'] });
    expect(riskyRow).toEqual({ ok: true, cards: ["tree.grant"], reviewed: 1 });
  }, 60_000);

  test("accept edits: written with no card; read-only: refused at begin, with no card and nothing left", async () => {
    const edits = await at("accept-edits");
    const e = await edits.write();
    const editsRow = { ok: e.ok, cards: edits.cards() };
    cluster?.close();
    const ro = await at("read-only");
    const r = await ro.write();
    const roRow = { refused: isContractError(r.e, "refused"), cards: ro.cards(), temps: temps(join(ro.laptop.home, "Decks")).length, grants: ro.laptop.node.holder.mountGrants.size };
    console.log(`accept-edits ${JSON.stringify(editsRow)}, read-only ${JSON.stringify(roRow)}`);
    expect(editsRow).toEqual({ ok: true, cards: [] });
    expect(roRow).toEqual({ refused: true, cards: [], temps: 0, grants: 0 });
  }, 60_000);
});

describe("a pieced write's temp left on another environment when the link drops", () => {
  /** Studio writes to Laptop1 at automatic (no cards in the way), and the link drops after the first piece. */
  async function dropped() {
    cluster = new Cluster();
    const studio = await cluster.add("Studio");
    const laptop = await cluster.add("Laptop1");
    await cluster.get("Laptop1").node.registry.setLevel("Laptop1", "automatic", { via: "terminal" });
    await cluster.join();
    mkdirSync(join(laptop.home, "Decks"), { recursive: true });
    writeFileSync(join(laptop.home, "Decks/deck.pptx"), "OLD");
    const files = filesApiRoutes(studio.node.tree, undefined, new PiecedWrites({ timer: false }));
    const grants = laptop.node.holder.mountGrants;
    const { handle } = (await files["files.writeBegin"]!(["home/Laptop1/Decks/deck.pptx"], ctx())) as { handle: string };
    await files["files.writePiece"]!([handle, new Uint8Array(1000).fill(1), 0], ctx());
    const temp = temps(join(laptop.home, "Decks"))[0]!;
    cluster.net.partition(studio.device, laptop.device);
    await until(() => grants.size === 0);
    return { studio, laptop, files, grants, handle, temp, decks: join(laptop.home, "Decks") };
  }

  test("a link drop and the writer never returns: the temp is removed at its deadline, the file untouched", async () => {
    const { grants, decks, temp } = await dropped();
    const early = await grants.sweepLeftovers(Date.now());
    const keptEarly = temps(decks);
    const due = await grants.sweepLeftovers(Date.now() + MOUNT_GRANT_MAX_MS + 1_000);
    console.log(`never returned: swept before the deadline ${early} (kept ${JSON.stringify(keptEarly)}), at it ${due}, temps left ${temps(decks).length}, file ${readFileSync(join(decks, "deck.pptx"), "utf8")}`);
    expect([early, keptEarly]).toEqual([0, [temp]]);
    expect(due).toBe(1);
    expect(temps(decks)).toEqual([]);
    expect(readFileSync(join(decks, "deck.pptx"), "utf8")).toBe("OLD");
    expect(grants.temps).toEqual({ live: 0, left: 0 });
  }, 60_000);

  test("a link drop, then the write goes on under a new grant: its temp is kept past the old deadline and the commit lands", async () => {
    const { studio, laptop, files, grants, handle, decks, temp } = await dropped();
    cluster!.net.heal(studio.device, laptop.device);
    await files["files.writePiece"]!([handle, new Uint8Array(500).fill(2), 1000], ctx());
    const swept = await grants.sweepLeftovers(Date.now() + MOUNT_GRANT_MAX_MS + 1_000);
    const kept = temps(decks);
    await files["files.writeEnd"]!([handle, { commit: true }], ctx());
    const back = readFileSync(join(decks, "deck.pptx"));
    console.log(`went on after a drop: swept past the old deadline ${swept}, temp kept ${JSON.stringify(kept)}, file ${back.length} bytes (1500 written), temps left ${temps(decks).length}, records ${JSON.stringify(grants.temps)}`);
    expect([swept, kept]).toEqual([0, [temp]]);
    expect(back.length).toBe(1500);
    expect(temps(decks)).toEqual([]);
    expect(grants.temps).toEqual({ live: 0, left: 0 });
  }, 60_000);

  test("a leftover's path replaced by another file is kept at the deadline", async () => {
    const { grants, decks, temp } = await dropped();
    // Another file put in its place (made first, then renamed over it: both exist at once, so it is another file on every
    // file system, ext4 too, which gives a freed inode number straight to the next file made).
    writeFileSync(join(decks, "other.tmp"), "SOMEONE ELSE'S");
    renameSync(join(decks, "other.tmp"), join(decks, temp));
    const due = await grants.sweepLeftovers(Date.now() + MOUNT_GRANT_MAX_MS + 1_000);
    console.log(`a replaced leftover: tried ${due}, still there ${existsSync(join(decks, temp))}, text ${readFileSync(join(decks, temp), "utf8")}`);
    expect(due).toBe(1);
    expect(readFileSync(join(decks, temp), "utf8")).toBe("SOMEONE ELSE'S");
    expect(readFileSync(join(decks, "deck.pptx"), "utf8")).toBe("OLD");
  }, 60_000);

  test("a leftover changed in place after the writer's last write (the same file, another change time and size) is kept at the deadline", async () => {
    const { grants, decks, temp } = await dropped();
    const before = statSync(join(decks, temp)).ino;
    appendFileSync(join(decks, temp), "CHANGED HERE");
    const due = await grants.sweepLeftovers(Date.now() + MOUNT_GRANT_MAX_MS + 1_000);
    console.log(`a leftover changed in place: same file ${statSync(join(decks, temp)).ino === before}, tried ${due}, still there ${existsSync(join(decks, temp))}, size ${statSync(join(decks, temp)).size} (1000 written), file ${readFileSync(join(decks, "deck.pptx"), "utf8")}`);
    expect(due).toBe(1);
    expect(statSync(join(decks, temp)).size).toBe(1000 + "CHANGED HERE".length);
    expect(readFileSync(join(decks, "deck.pptx"), "utf8")).toBe("OLD");
  }, 60_000);

  test("a committed write leaves nothing to remove", async () => {
    cluster = new Cluster();
    const studio = await cluster.add("Studio");
    const laptop = await cluster.add("Laptop1");
    await cluster.get("Laptop1").node.registry.setLevel("Laptop1", "automatic", { via: "terminal" });
    await cluster.join();
    mkdirSync(join(laptop.home, "Decks"), { recursive: true });
    const files = filesApiRoutes(studio.node.tree, undefined, new PiecedWrites({ timer: false }));
    await piecedWrite(files, "home/Laptop1/Decks/done.bin", new TextEncoder().encode("DONE"));
    const grants = laptop.node.holder.mountGrants;
    const records = grants.temps;
    cluster.net.partition(studio.device, laptop.device);
    const due = await grants.sweepLeftovers(Date.now() + MOUNT_GRANT_MAX_MS + 1_000);
    console.log(`a committed write: records ${JSON.stringify(records)}, swept ${due}, file ${readFileSync(join(laptop.home, "Decks/done.bin"), "utf8")}`);
    expect(records).toEqual({ live: 0, left: 0 });
    expect(due).toBe(0);
    expect(readFileSync(join(laptop.home, "Decks/done.bin"), "utf8")).toBe("DONE");
  }, 60_000);
});
