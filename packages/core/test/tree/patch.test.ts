// A patch on another environment (`tree.patch`): all of it is made there or none, once every file is what the caller read, is let through and the
// whole was judged once. Two environments on the fake link, each with its own node.
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, linkSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { TREE_PATCH_BYTES_MAX, TREE_PATCH_FILES_MAX, type TreePatchChange } from "@waifucave/moss-protocol";
import { personReadRules } from "../../src/fence/person-reads";
import { encode } from "../../src/links/codec";
import { MAX_FRAME } from "../../src/links/frames";
import { LocalHolder } from "../../src/tree/holder";
import { hostOs } from "../../src/tree/names";
import { applyTreePatch, LostPatches } from "../../src/tree/patch";
import type { PatchJournalOptions } from "../../src/tree/patch-journal";
import { patchFits } from "../../src/tree/patch-words";
import { darwinTest } from "../helpers/darwin-only";
import { answersFor, makePhone } from "./answer-support";
import { Cluster, until, type ClusterOptions } from "./cluster-support";

const BOT = { kind: "session", sessionId: "s_alpha", sessionKind: "bot", bot: "alpha" } as const;
const CODE = { kind: "session", sessionId: "s_code", sessionKind: "coding" } as const;
const posix = process.platform !== "win32";

let cluster: Cluster | undefined;
afterEach(() => { cluster?.close(); cluster = undefined; });

type Files = Record<string, string | null>;

/** Alpha, whose session patches, and Beta, whose files `files` are; `meanwhile`: what happens while Beta's card is up. */
async function two(files: Files, o: { level?: "automatic" | "ask" | "accept-edits" | "read-only"; beta?: ClusterOptions; meanwhile?: () => void; deny?: boolean } = {}) {
  const phone = await makePhone();
  phone.deny = o.deny === true;
  cluster = new Cluster();
  const alpha = await cluster.add("Alpha", { answers: () => answersFor(phone), askUser: () => async (need, ctx) => { o.meanwhile?.(); return phone.ask(need, ctx); } });
  const beta = await cluster.add("Beta", { answers: () => answersFor(phone), ...o.beta });
  for (const c of [alpha, beta]) await c.node.registry.setLevel(c.name, o.level ?? "automatic", { via: "terminal" });
  await cluster.join();
  mkdirSync(join(beta.home, "proj"));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(beta.home, "proj", name, ".."), { recursive: true });
    if (text !== null) writeFileSync(join(beta.home, "proj", name), text);
  }
  const at = (name: string) => join(beta.home, "proj", name);
  /** What stands in the folder, by name. */
  const stands = (): Files => Object.fromEntries((readdirSync(join(beta.home, "proj"), { recursive: true }) as string[]).filter((n) => statSync(at(n)).isFile()).map((n) => [n.replaceAll("\\", "/"), readFileSync(at(n), "utf8")]).sort());
  const kept = () => { const dir = join(beta.mossHome, "run", "tree-patches"); return existsSync(dir) ? readdirSync(dir) : []; };
  const patch = (changes: TreePatchChange[], as: typeof BOT | typeof CODE = BOT) => alpha.node.tree.patch(changes, { as }).then((r) => (r.already ? "already" : "done"), (e: { code?: string; message?: string }) => `${e.code}: ${e.message}`);
  const lost = new LostPatches();
  /** The same as a tool's patch text, by the way a script's (`oneByOne: false`) or a harness's goes. */
  const apply = (text: string[], oneByOne = false) => applyTreePatch(["*** Begin Patch", ...text, "*** End Patch"].join("\n"), alpha.node.tools.files({ session: "s_alpha", sessionKind: "bot", bot: "alpha", callId: "c1" }),
    { folder: "home/Beta/proj", resolve: (cwd, p) => (p.startsWith("home/") ? p : `${cwd}/${p}`) }, { lost, oneByOne });
  return { alpha, beta, phone, at, stands, kept, patch, apply };
}

/** Beta's holder as an engine that starts again makes it. */
const holderOn = (w: Awaited<ReturnType<typeof two>>, patchJournal?: PatchJournalOptions) =>
  new LocalHolder({ clock: { now: () => Date.now() }, name: () => "Beta", home: w.beta.home, mossHome: w.beta.mossHome, os: hostOs(), ...(patchJournal === undefined ? {} : { patchJournal }) });
/** The start of Beta's next engine: what it says of patches it finds. */
async function nextEngine(w: Awaited<ReturnType<typeof two>>): Promise<string[]> {
  const said: string[] = [], next = holderOn(w);
  next.settlePatches((line) => said.push(line));
  await next.settling;
  return said;
}

const P = (name: string) => `home/Beta/proj/${name}`;
const change = (name: string, was: string | null, now: string | null, from?: { name: string; was: string }): TreePatchChange => ({ path: P(name), was, now, ...(from === undefined ? {} : { from: { path: P(from.name), was: from.was } }) });

describe("a patch on another environment", () => {
  test("changes, adds, moves and removes files together, on one card that binds them all; a moved script stays one that runs, and nothing is kept of it after", async () => {
    const w = await two({ "a.txt": "one\n", "old.sh": "echo 1\n", "gone.txt": "bye\n" }, { level: "ask" });
    if (posix) chmodSync(w.at("old.sh"), 0o755);
    const r = await w.apply(["*** Update File: a.txt", "@@", "-one", "+ONE", "*** Add File: deep/er/new.txt", "+made", "*** Update File: old.sh", "*** Move to: bin/new.sh", "@@", "-echo 1", "+echo 2", "*** Delete File: gone.txt"]);
    expect(r).toEqual({ text: "Success. Updated the following files:\nM a.txt\nA deep/er/new.txt\nM bin/new.sh\nD gone.txt", isError: false });
    expect(w.stands()).toEqual({ "a.txt": "ONE\n", "bin/new.sh": "echo 2\n", "deep/er/new.txt": "made\n" });
    if (posix) expect(statSync(w.at("bin/new.sh")).mode & 0o777).toBe(0o755);
    expect(w.phone.shown.map((n) => [n.computer, n.method])).toEqual([["Beta", "tree.patch"]]);
    expect(w.kept()).toEqual([]);
  });

  test("a no on the card, and a level that lets nothing change, leave every file as it is", async () => {
    const files = { "a.txt": "a", "b.txt": "b" }, both = [change("a.txt", "a", "A"), change("b.txt", "b", "B")];
    for (const o of [{ level: "ask", deny: true }, { level: "read-only" }] as const) {
      const w = await two(files, o);
      expect(await w.patch(both, o.level === "read-only" ? CODE : BOT)).toStartWith("refused: ");
      expect(w.phone.shown).toHaveLength(o.level === "read-only" ? 0 : 1);
      expect(w.stands()).toEqual(files);
      cluster?.close();
    }
  });

  for (const level of ["read-only", "automatic"] as const) {
    test(`a bot’s patch at a saved ${level} respects the person’s read rules and uses the bot level for ordinary files`, async () => {
      const files = { "a.txt": "a", "notes/diary.txt": "dear" };
      const w = await two(files, {
        level, beta: { personReads: (_name, home) => { const r = personReadRules({ user: ["Read(~/proj/notes/**)"], userHome: home, sdkHome: join(home, ".moss", "sdk") }); return () => r; } },
      });
      const edit = change("a.txt", "a", "A");
      for (const name of ["notes/diary.txt", "notes/new.txt"]) {
        const said = await w.patch([edit, change(name, name === "notes/new.txt" ? null : "dear", "x")]);
        expect(said).toStartWith("fenced: ");
        expect(said).toContain(P(name));
      }
      expect(w.stands()).toEqual(files);
      expect(w.phone.shown).toHaveLength(0);
      expect(await w.patch([edit])).toBe("done");
      expect(w.phone.shown).toHaveLength(level === "automatic" ? 0 : 1);
      expect(w.stands()).toEqual({ ...files, "a.txt": "A" });
    });
  }

  test("one file changed meanwhile, before it or while the card waits: nothing is written, and that file is named", async () => {
    let at = (_: string) => "";
    const w = await two({ "a.txt": "a", "b.txt": "b" }, { level: "ask", meanwhile: () => writeFileSync(at("b.txt"), "theirs") });
    at = w.at;
    const both = [change("a.txt", "a", "A"), change("b.txt", "b", "B")];
    expect(await w.patch(both)).toBe(`conflict: ${P("b.txt")} changed since it was read; read it again and redo the edit`);
    expect(w.phone.shown).toHaveLength(1);
    // Known before anybody is asked, the next time.
    expect(await w.patch(both)).toContain(`${P("b.txt")} changed since`);
    expect(await w.patch([change("a.txt", null, "new")])).toContain(`${P("a.txt")} changed since`);
    expect(w.phone.shown).toHaveLength(1);
    expect(w.stands()).toEqual({ "a.txt": "a", "b.txt": "theirs" });
  });

  test("one file kept out, by a read rule of the person's or by MOSS itself: the whole patch is refused and says which, and nobody is asked", async () => {
    const w = await two({ "a.txt": "a", "notes/diary.txt": "dear" }, {
      level: "ask", beta: { personReads: (_name, home) => { const r = personReadRules({ user: ["Read(~/proj/notes/**)"], userHome: home, sdkHome: join(home, ".moss", "sdk") }); return () => r; } },
    });
    for (const [other, named] of [[change("notes/diary.txt", "dear", "x"), P("notes/diary.txt")], [change("notes/new.txt", null, "x"), P("notes/new.txt")], [{ path: "home/Beta/.moss/settings/settings.json", was: null, now: "{}" }, "home/Beta/.moss/settings/settings.json"]] as const) {
      const said = await w.patch([change("a.txt", "a", "A"), other], CODE);
      expect(said).toStartWith("fenced: ");
      expect(said).toContain(named);
    }
    expect(w.stands()).toEqual({ "a.txt": "a", "notes/diary.txt": "dear" });
    expect(w.phone.shown).toEqual([]);
  });

  test("two names of one place, a folder, a link and a file with other names are refused by name", async () => {
    const w = await two({ "a.txt": "a", "dir/x.txt": "x" });
    expect(await w.patch([change("a.txt", "a", "A"), change("a.txt", "a", "B")])).toContain(`${P("a.txt")} is named twice`);
    expect(await w.patch([change("a.txt", "a", "A"), change("dir", null, "B")])).toContain(`${P("dir")} is a folder`);
    if (posix) {
      symlinkSync(w.at("dir/x.txt"), w.at("link"));
      expect(await w.patch([change("a.txt", "a", "A"), change("link", "x", "B")])).toContain(`${P("link")} is a link`);
      linkSync(w.at("dir/x.txt"), w.at("second"));
      expect(await w.patch([change("a.txt", "a", "A"), change("second", "x", "B")])).toContain(`${P("second")} has other names (hard links)`);
    }
    expect(w.stands()).toMatchObject({ "a.txt": "a", "dir/x.txt": "x" });
  });

  darwinTest("two spellings of one file on a Mac's disk are refused as one named twice", async () => {
    const w = await two({ "a.txt": "a" });
    expect(await w.patch([change("a.txt", "a", "A"), change("A.TXT", "a", "B")])).toContain("is named twice");
    expect(w.stands()).toEqual({ "a.txt": "a" });
  });

  test("a write that fails after others were made puts everything back, folders too; what somebody else changed in between stays theirs and is named", async () => {
    let fails = (_path: string, _done: number): void => {};
    const files = { "a.txt": "a long text of its own", "b.txt": "b", "c.txt": "c" };
    const w = await two(files, { beta: { patchStep: (path, done) => fails(path, done) } });
    const all = [change("a.txt", files["a.txt"], "A"), change("sub/new.txt", null, "n"), change("b.txt", "b", null), change("c.txt", "c", null)];
    fails = (_p, done) => { if (done === 3) throw new Error("the disk is full"); };
    expect(await w.patch(all)).toContain("the disk is full");
    expect(w.stands()).toEqual(files);
    expect(existsSync(w.at("sub"))).toBe(false);
    fails = (_p, done) => { if (done === 3) { writeFileSync(w.at("a.txt"), "theirs"); throw new Error("the disk is full"); } };
    expect(await w.patch(all)).toContain(`not ${P("a.txt")}: something else has changed it since`);
    expect(w.stands()).toEqual({ ...files, "a.txt": "theirs" });
    expect(w.kept()).toEqual([]);
    fails = () => {};
    expect(await w.patch([change("a.txt", "theirs", "A")])).toBe("done");
  });

  test("the link lost on the way says the patch may have been done, and the same patch sent again finds that it was", async () => {
    let cut = (): void => {};
    const w = await two({ "a.txt": "a\n", "b.txt": "b\n" }, { beta: { patchStep: (_p, done) => { if (done === 1) cut(); } } });
    cut = () => cluster!.net.partition(w.alpha.device, w.beta.device);
    const text = ["*** Update File: a.txt", "@@", "-a", "+A", "*** Update File: b.txt", "@@", "-b", "+B"];
    const first = await w.apply(text);
    expect(first).toMatchObject({ isError: true, text: "apply_patch failed: the link to Beta was lost while the patch was on its way: it may have been done there, all of it or nothing. Send the same patch again to find out." });
    await until(() => w.stands()["b.txt"] === "B\n" && w.kept().length === 0, 5000, "the patch's end there");
    cut = () => {};
    cluster!.net.heal(w.alpha.device, w.beta.device);
    await until(() => w.alpha.node.peers.directory().get("Beta")?.online === true, 5000, "Beta back on Alpha");
    expect(await w.apply(text)).toEqual({ isError: false, text: "This patch had been done there already: only its answer was lost.\nSuccess. Updated the following files:\nM a.txt\nM b.txt" });
    // Not done there after all, it is done now.
    writeFileSync(w.at("a.txt"), "a\n");
    writeFileSync(w.at("b.txt"), "b\n");
    expect(await w.apply(text)).toEqual({ isError: false, text: "Success. Updated the following files:\nM a.txt\nM b.txt" });
  });

  test("a record that couldn't be removed says itself that its patch went through: what is changed later stays, however the next engine finds it", async () => {
    // (A scanner holds it, and past every wait; and a power cut that undid the removal.)
    for (const how of ["held", "undone"] as const) {
      let copy: [string, Buffer] | undefined;
      let tries = 0;
      const w = await two({ "a.txt": "a", "b.txt": "b", "c.txt": "c" }, { beta: { patchJournal: { waits: [1, 1], unlink: async (file) => {
        tries++;
        if (how === "held") throw Object.assign(new Error("held"), { code: "EBUSY" });
        copy = [file, readFileSync(file)];
        unlinkSync(file);
      } } } });
      expect(await w.patch([change("a.txt", "a", "A"), change("b.txt", "b", "B"), change("c.txt", "c", null)])).toBe("done");
      expect(tries).toBe(how === "held" ? 3 : 1);
      if (copy !== undefined) writeFileSync(...copy);
      expect(w.kept()).toHaveLength(1);
      writeFileSync(w.at("a.txt"), "A, and more later");
      await nextEngine(w);
      expect(w.stands()).toEqual({ "a.txt": "A, and more later", "b.txt": "B" });
      expect(w.kept()).toEqual([]);
      cluster?.close();
    }
  });

  test("a file that is only held for a moment by another program is waited for: the record goes", async () => {
    let tries = 0;
    const w = await two({ "a.txt": "a" }, { beta: { patchJournal: { waits: [1, 1], unlink: async (file) => { if (++tries < 3) throw Object.assign(new Error("held"), { code: "EPERM" }); unlinkSync(file); } } } });
    expect(await w.patch([change("a.txt", "a", "A")])).toBe("done");
    expect([tries, w.kept()]).toEqual([3, []]);
  });

  test("a putting-back that fails for one file: that one alone is tried again at the next start, and not at all once the change was made again", async () => {
    for (const again of [false, true]) {
      let fails = true;
      const w = await two({ "a.txt": "a", "b.txt": "b", "c.txt": "c" }, { beta: {
        patchStep: (_p, done) => { if (fails && done === 2) throw new Error("the disk is full"); },
        patchJournal: { beforePutBack: (real) => { if (real.endsWith("b.txt")) throw new Error("the disk is full"); } },
      } });
      const said = await w.patch([change("a.txt", "a", "A"), change("b.txt", "b", "B"), change("c.txt", "c", "C")]);
      expect(said).toContain(`not ${P("b.txt")}: what was there couldn't be written back, and is when MOSS next starts there`);
      expect(w.stands()).toEqual({ "a.txt": "a", "b.txt": "B", "c.txt": "c" });
      expect(w.kept()).toHaveLength(1);
      fails = false;
      // The same change again, one file a little differently; the others as the first one had made them.
      if (again) expect(await w.patch([change("a.txt", "a", "A"), change("c.txt", "c", "C, a little differently")])).toBe("done");
      // (And by hand: the very text the patch had written there.)
      else writeFileSync(w.at("a.txt"), "A");
      await nextEngine(w);
      expect(w.stands()).toEqual(again ? { "a.txt": "A", "b.txt": "B", "c.txt": "C, a little differently" } : { "a.txt": "A", "b.txt": "b", "c.txt": "c" });
      expect(w.kept()).toEqual([]);
      cluster?.close();
    }
  });

  test("a file somebody wrote after the engine had stopped isn't written over, be it with the patch's own text", async () => {
    let stopped = (): void => {};
    const reached = new Promise<void>((r) => { stopped = r; });
    const w = await two({ "a.txt": "a", "b.txt": "b", "c.txt": "c" }, { beta: { patchStep: (_p, done) => { if (done === 2) { stopped(); return new Promise<void>(() => {}); } } } });
    void w.patch([change("a.txt", "a", "A"), change("b.txt", "b", "B"), change("c.txt", "c", "C")]);
    await reached;
    await Bun.sleep(20);
    writeFileSync(w.at("a.txt"), "A");
    // The one the patch hadn't come to, as it would have made it.
    writeFileSync(w.at("c.txt"), "C");
    await nextEngine(w);
    expect(w.stands()).toEqual({ "a.txt": "A", "b.txt": "b", "c.txt": "C" });
  });

  test("a call that comes while a half-made patch is put back waits until all of it is", async () => {
    const w = await two({ "a.txt": "a", "b.txt": "b" }, { beta: { patchStep: (_p, done) => (done === 1 ? new Promise<void>(() => {}) : undefined) } });
    void w.patch([change("a.txt", "a", "A"), change("b.txt", "b", "B")]);
    await until(() => w.stands()["a.txt"] === "A", 5000, "the first file");
    let go = (): void => {};
    const slow = new Promise<void>((r) => { go = r; });
    const holder = w.beta.node.holder;
    const next = holderOn(w, { beforePutBack: () => slow });
    next.settlePatches(() => {});
    holder.settling = next.settling;
    const read = w.alpha.node.tree.read(P("a.txt"), { as: BOT });
    expect(await Promise.race([read, Bun.sleep(60).then(() => "waits")])).toBe("waits");
    go();
    expect(await read).toEqual({ encoding: "utf8", text: "a" });
  });

  test("an engine that stops in the middle: the next one puts back what was there, and leaves alone what changed since", async () => {
    const files = { "a.txt": "a long text of its own", "b.txt": "b", "c.txt": "c" };
    for (const theirs of [false, true]) {
      // (The engine stops at the third file: nothing of it runs on.)
      let stopped = (): void => {};
      const reached = new Promise<void>((r) => { stopped = r; });
      const w = await two(files, { beta: { patchStep: (_p, done) => { if (done === 2) { stopped(); return new Promise<void>(() => {}); } } } });
      void w.patch([change("a.txt", files["a.txt"], "A"), change("sub/new.txt", null, "n"), change("b.txt", "b", "B"), change("c.txt", "c", null)]);
      await reached;
      expect(w.stands()).toEqual({ ...files, "a.txt": "A", "sub/new.txt": "n" });
      expect(w.kept()).toHaveLength(1);
      if (theirs) writeFileSync(w.at("a.txt"), "theirs, from after it");
      // As it stands when it stopped while it wrote the third file: said in the record, and the file cut off.
      else {
        const record = join(w.beta.mossHome, "run", "tree-patches", w.kept()[0]!), kept = readFileSync(record);
        kept[kept.indexOf("moss-patch 1 o") + "moss-patch 1 o".length + 2 * 17] = "w".charCodeAt(0);
        writeFileSync(record, kept);
        writeFileSync(w.at("b.txt"), "");
      }
      const said = await nextEngine(w);
      expect(w.stands()).toEqual(theirs ? { ...files, "a.txt": "theirs, from after it" } : files);
      expect(existsSync(w.at("sub"))).toBe(false);
      expect(w.kept()).toEqual([]);
      expect(said).toEqual([`tree: a patch was cut in the middle; ${theirs ? 3 : 4} of its 4 files are as they were${theirs ? ", 1 changed since and stay" : ""}`]);
      cluster?.close();
    }
  });

  test("an environment with an older MOSS: a script's patch says to update it there and changes nothing, a harness's goes file by file", async () => {
    const w = await two({ "a.txt": "a\n", "b.txt": "b\n" }, { level: "ask" });
    // Beta as a MOSS from before the call: it isn't served.
    cluster!.net.endpoint(w.beta.device).handle("tree.patch", async () => ({}))();
    const text = ["*** Update File: a.txt", "@@", "-a", "+A", "*** Update File: b.txt", "@@", "-b", "+B"];
    expect(await w.apply(text)).toEqual({ isError: true, text: "apply_patch failed: Beta needs a newer MOSS to take a patch: update MOSS there, or change the files one by one. Nothing was changed." });
    expect(w.stands()).toEqual({ "a.txt": "a\n", "b.txt": "b\n" });
    expect(await w.apply(text, true)).toEqual({ isError: false, text: "Success. Updated the following files:\nM a.txt\nM b.txt" });
    expect(w.stands()).toEqual({ "a.txt": "A\n", "b.txt": "B\n" });
    expect(w.phone.shown.map((n) => n.method)).toEqual(["tree.write", "tree.write"]);
  });

  test("too many files, and files too large together, are refused in words before anything is sent", async () => {
    const w = await two({});
    const many = await w.apply(Array.from({ length: TREE_PATCH_FILES_MAX + 1 }, (_, i) => [`*** Add File: f${i}.txt`, "+x"]).flat());
    expect(many.text).toBe(`apply_patch failed: this patch changes 101 files, and one to another environment changes at most 100; send it as several. Nothing was changed.`);
    const large = await w.apply(["*** Add File: big.txt", `+${"x".repeat(16 * 1024 * 1024)}`]);
    expect(large.text).toContain("before and after they come to 16.0 MB, and one patch to another environment carries at most 15 MB");
    expect(w.stands()).toEqual({});
    // What the limit lets through fits one link message whatever is in the texts, with a signed answer and its card beside it.
    const texts = [change("q.txt", null, `"\\\n`.repeat(TREE_PATCH_BYTES_MAX / 3))];
    patchFits(texts);
    expect(encode({ changes: texts }).byteLength + 512 * 1024).toBeLessThan(MAX_FRAME);
  });
});
