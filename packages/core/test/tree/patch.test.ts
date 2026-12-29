// A patch on another environment (`tree.patch`): all of it is made there or none, once every file is what the caller read, is let through and the
// whole was judged once. Two environments on the fake link, each with its own node.
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, linkSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { TREE_PATCH_FILES_MAX, type TreePatchChange } from "@waifucave/moss-protocol";
import { personReadRules } from "../../src/fence/person-reads";
import { LocalHolder } from "../../src/tree/holder";
import { hostOs } from "../../src/tree/names";
import { applyTreePatch, LostPatches } from "../../src/tree/patch";
import { answersFor, makePhone } from "./answer-support";
import { Cluster, until, type ClusterOptions } from "./cluster-support";

const BOT = { kind: "session", sessionId: "s_alpha", sessionKind: "bot", bot: "alpha" } as const;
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
  const patch = (changes: TreePatchChange[]) => alpha.node.tree.patch(changes, { as: BOT }).then((r) => (r.already ? "already" : "done"), (e: { code?: string; message?: string }) => `${e.code}: ${e.message}`);
  const lost = new LostPatches();
  /** The same as a tool's patch text, by the way a script's (`oneByOne: false`) or a harness's goes. */
  const apply = (text: string[], oneByOne = false) => applyTreePatch(["*** Begin Patch", ...text, "*** End Patch"].join("\n"), alpha.node.tools.files({ session: "s_alpha", sessionKind: "bot", bot: "alpha", callId: "c1" }),
    { folder: "home/Beta/proj", resolve: (cwd, p) => (p.startsWith("home/") ? p : `${cwd}/${p}`) }, { lost, oneByOne });
  return { alpha, beta, phone, at, stands, kept, patch, apply };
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
      expect(await w.patch(both)).toStartWith("refused: ");
      expect(w.stands()).toEqual(files);
      cluster?.close();
    }
  });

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
      const said = await w.patch([change("a.txt", "a", "A"), other]);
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
    if (process.platform === "darwin") expect(await w.patch([change("a.txt", "a", "A"), change("A.TXT", "a", "B")])).toContain("is named twice");
    if (posix) {
      symlinkSync(w.at("dir/x.txt"), w.at("link"));
      expect(await w.patch([change("a.txt", "a", "A"), change("link", "x", "B")])).toContain(`${P("link")} is a link`);
      linkSync(w.at("dir/x.txt"), w.at("second"));
      expect(await w.patch([change("a.txt", "a", "A"), change("second", "x", "B")])).toContain(`${P("second")} has other names (hard links)`);
    }
    expect(w.stands()).toMatchObject({ "a.txt": "a", "dir/x.txt": "x" });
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
      // As a cut in the middle of a file's own write leaves it.
      writeFileSync(w.at("b.txt"), "");
      if (theirs) writeFileSync(w.at("a.txt"), "theirs, from after it");
      const next = new LocalHolder({ clock: { now: () => Date.now() }, name: () => "Beta", home: w.beta.home, mossHome: w.beta.mossHome, os: hostOs() });
      const said: string[] = [];
      next.settlePatches((line) => said.push(line));
      await next.settling;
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
  });
});
