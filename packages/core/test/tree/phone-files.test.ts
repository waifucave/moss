// The MOSS folder on the person's phone through the tools an agent has: real nodes on an in-memory link, the phone's end a folder in
// memory (`phone-support.ts`). A session's calls go by the level, the cards and the read rules a computer's files have.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Level } from "@waifucave/moss-protocol";
import { personReadRules } from "../../src/fence/person-reads";
import { ThroughHere } from "../../src/links/through-here";
import { PhoneLink } from "../../src/tree/phone-link";
import { TreeRouter, type PhoneEnvironment } from "../../src/tree/route";
import { answersFor, makePhone, type Phone } from "./answer-support";
import { Cluster, type ClusterOptions, type TestComputer } from "./cluster-support";
import { JUDGED } from "./here-support";
import { PhoneFolder } from "./phone-support";

const PHONE = "Sams-iPhone", DEVICE = "p".repeat(32);
let cluster: Cluster;
let links: PhoneLink[] = [];
afterEach(() => { for (const l of links) l.close(); links = []; cluster?.close(); });

async function world(o: { coding?: boolean; level?: Level; rules?: string[]; serves?: boolean; second?: boolean } = {}) {
  cluster = new Cluster();
  const signer: Phone = await makePhone();
  const list: PhoneEnvironment[] = [{ name: PHONE, device: DEVICE, online: true, os: "ios", alias: "Sam's iPhone" }];
  const opts: ClusterOptions = {
    answers: () => answersFor(signer), askUser: () => signer.ask,
    phones: (_name, transport, computers) => {
      const link = new PhoneLink({ transport, device: (name) => list.find((p) => p.name === name)?.device, computers, ...(o.serves === undefined ? {} : { serves: () => o.serves }), readyMs: 200, askMs: 1_000 });
      links.push(link);
      return { list: () => list, link };
    },
    ...(o.rules === undefined ? {} : { personReads: (_name: string, home: string) => { const r = personReadRules({ user: o.rules!, userHome: home, sdkHome: join(home, ".moss", "sdk") }); return () => r; } }),
  };
  const folder = new PhoneFolder(cluster.net.endpoint(DEVICE));
  const studio = await cluster.add("Studio", opts);
  const laptop = o.second === true ? await cluster.add("Laptop", opts) : undefined;
  for (const c of [studio, laptop]) if (c !== undefined) await c.node.registry.setLevel(c.name, o.level ?? "automatic", { via: "terminal" });
  await cluster.net.endpoint(studio.device).connect(DEVICE);
  if (laptop !== undefined) await cluster.join();
  let n = 0;
  const ctx = () => ({ ...(o.coding ? { session: "s_code", sessionKind: "coding" as const } : { session: "s_alpha", sessionKind: "bot" as const, bot: "alpha" }), callId: `c${++n}`, cwd: `home/${PHONE}`, level: o.level ?? "automatic" as Level, here: JUDGED });
  const run = (tool: string, input: unknown, on: TestComputer = studio) => on.node.tools.run(tool, input, ctx());
  const transfer = (input: Parameters<TestComputer["node"]["tools"]["transferFiles"]>[0], on: TestComputer = studio) => on.node.tools.transferFiles(input, ctx());
  return { folder, studio, laptop: laptop as TestComputer, signer, run, transfer, list };
}

describe("the MOSS folder on a phone", () => {
  test("a file is written and read back, by its tree path and by a relative one", async () => {
    const w = await world();
    expect(await w.run("Write", { file_path: `home/${PHONE}/notes/today.txt`, content: "milk\nbread\n" })).toMatchObject({ isError: false, computer: PHONE });
    expect(w.folder.text("notes/today.txt")).toBe("milk\nbread\n");
    const read = await w.run("Read", { file_path: "notes/today.txt" });
    expect(read.isError).toBe(false);
    expect(String(read.output)).toContain("bread");
  });

  test("an edit changes the file; Glob and Grep find it", async () => {
    const w = await world();
    w.folder.put("a/one.md", "red\ngreen\n");
    w.folder.put("a/two.txt", "blue\n");
    expect((await w.run("Edit", { file_path: "a/one.md", old_string: "green", new_string: "yellow" })).isError).toBe(false);
    expect(w.folder.text("a/one.md")).toBe("red\nyellow\n");
    expect((await w.run("Glob", { pattern: "**/*.md" })).output).toEqual({ paths: [`home/${PHONE}/a/one.md`], truncated: false });
    expect((await w.run("Grep", { pattern: "yel+ow" })).output).toEqual({ matches: [{ path: `home/${PHONE}/a/one.md`, line: 2, text: "yellow" }], truncated: false });
  });

  test("a path outside the folder is refused", async () => {
    const w = await world();
    expect((await w.run("Read", { file_path: "../secret.txt" })).isError).toBe(true);
    expect((await w.run("Write", { file_path: "a/../../x.txt", content: "x" })).isError).toBe(true);
    expect(w.folder.asked).toEqual([]);
  });

  test("a phone that is away is said to be away, at once and with what to do", async () => {
    const w = await world();
    cluster.net.partition(DEVICE);
    const r = await w.run("Read", { file_path: "notes.txt" });
    expect(r.isError).toBe(true);
    expect((r.output as { error: string; message: string }).error).toBe("computer_offline");
    expect((r.output as { message: string }).message).toContain("Ask the person to open MOSS on the phone");
    expect((r.output as { message: string }).message).not.toContain("\n");
  });

  test("an app that doesn't serve the folder is told to be updated", async () => {
    const w = await world({ serves: false });
    expect(((await w.run("Read", { file_path: "notes.txt" })).output as { message: string }).message).toContain("update the MOSS app on the phone");
  });

  test("moving, copying and deleting within the folder, a picture too", async () => {
    const w = await world();
    w.folder.put("shot.png", new Uint8Array([0x89, 0x50, 0, 1, 2, 0xff]));
    expect(await w.transfer({ from: "shot.png", to: "pictures/shot.png", move: true })).toMatchObject({ isError: false, output: `Moved:\nhome/${PHONE}/pictures/shot.png` });
    expect((await w.transfer({ from: "pictures/shot.png", to: "copy.png" })).isError).toBe(false);
    expect([...w.folder.files.keys()].sort()).toEqual(["copy.png", "pictures/shot.png"]);
    expect(await w.transfer({ from: ["copy.png", "pictures"], delete: true })).toMatchObject({ isError: false, output: `Deleted:\nhome/${PHONE}/copy.png\nhome/${PHONE}/pictures` });
    expect(w.folder.files.size).toBe(0);
  });

  test("delete is for a phone: on a computer it says to use the shell there", async () => {
    const w = await world();
    writeFileSync(join(w.studio.home, "a.txt"), "a");
    const r = await w.transfer({ from: "home/Studio/a.txt", delete: true });
    expect(r.isError).toBe(true);
    expect(String(r.output)).toContain("delete it in your shell there");
    expect(existsSync(join(w.studio.home, "a.txt"))).toBe(true);
  });

  test("a folder goes to the phone and comes back; a move leaves nothing behind", async () => {
    const w = await world();
    mkdirSync(join(w.studio.home, "trip", "maps"), { recursive: true });
    writeFileSync(join(w.studio.home, "trip", "plan.md"), "day one");
    writeFileSync(join(w.studio.home, "trip", "maps", "a.bin"), Buffer.alloc(900_000, 7));
    const there = await w.transfer({ from: "home/Studio/trip", to: `home/${PHONE}/trip` });
    expect(there).toMatchObject({ isError: false });
    expect(w.folder.text("trip/plan.md")).toBe("day one");
    expect(w.folder.files.get("trip/maps/a.bin")!.bytes.length).toBe(900_000);
    expect(existsSync(join(w.studio.home, "trip", "plan.md"))).toBe(true);
    expect((await w.transfer({ from: `home/${PHONE}/trip`, to: "home/Studio/back", move: true })).isError).toBe(false);
    expect(readFileSync(join(w.studio.home, "back", "plan.md"), "utf8")).toBe("day one");
    expect(readFileSync(join(w.studio.home, "back", "maps", "a.bin")).length).toBe(900_000);
    expect(w.folder.files.size).toBe(0);
  });

  test("nothing that is there is overwritten by a transfer", async () => {
    const w = await world();
    writeFileSync(join(w.studio.home, "a.txt"), "new");
    w.folder.put("a.txt", "old");
    expect((await w.transfer({ from: "home/Studio/a.txt", to: `home/${PHONE}/a.txt` })).isError).toBe(true);
    expect(w.folder.text("a.txt")).toBe("old");
  });

  test("a large file goes on where it stopped after a break", async () => {
    const w = await world();
    const bytes = Buffer.from(Array.from({ length: 1_500_000 }, (_, i) => i % 251));
    writeFileSync(join(w.studio.home, "big.bin"), bytes);
    w.folder.breakAfter = 3; // the first ask of what is there, two pieces, then the break
    expect(await w.transfer({ from: "home/Studio/big.bin", to: `home/${PHONE}/big.bin` })).toMatchObject({ isError: false });
    expect(Buffer.from(w.folder.files.get("big.bin")!.bytes).equals(bytes)).toBe(true);
    // One ask, four pieces, and the one that was cut sent again: never from the start.
    expect(w.folder.asked.filter((m) => m === "files.upload").length).toBe(6);
  });
});

describe("levels, cards and read rules hold as on a computer", () => {
  test("at read-only a file is read and a write is refused", async () => {
    const w = await world({ coding: true, level: "read-only" });
    w.folder.put("a.txt", "a");
    expect((await w.run("Read", { file_path: "a.txt" })).isError).toBe(false);
    expect((await w.run("Write", { file_path: "a.txt", content: "b" })).isError).toBe(true);
    expect(w.folder.text("a.txt")).toBe("a");
    expect(w.signer.shown).toEqual([]);
  });

  test("a delete asks below fully automatic, and a no leaves the file", async () => {
    const w = await world({ coding: true, level: "accept-edits" });
    w.folder.put("a.txt", "a");
    expect((await w.run("Write", { file_path: "b.txt", content: "b" })).isError).toBe(false);
    expect(w.signer.shown).toEqual([]);
    w.signer.deny = true;
    expect((await w.transfer({ from: "a.txt", delete: true })).isError).toBe(true);
    expect(w.folder.text("a.txt")).toBe("a");
    w.signer.deny = false;
    expect((await w.transfer({ from: "a.txt", delete: true })).isError).toBe(false);
    expect(w.folder.text("a.txt")).toBeUndefined();
    expect(w.signer.shown.map((s) => [s.computer, s.method])).toEqual([[PHONE, "tree.remove"], [PHONE, "tree.remove"]]);
  });

  test("at fully automatic a delete asks nothing", async () => {
    const w = await world();
    w.folder.put("a.txt", "a");
    expect((await w.transfer({ from: "a.txt", delete: true })).isError).toBe(false);
    expect(w.signer.shown).toEqual([]);
  });

  test("a read rule for any folder holds there; one for a place of a computer says nothing about a phone", async () => {
    const w = await world({ rules: ["Read(**/.env)", "Read(~/Private/**)"] });
    w.folder.put("app/.env", "KEY=1");
    w.folder.put("Private/a.txt", "a");
    expect((await w.run("Read", { file_path: "app/.env" })).isError).toBe(true);
    expect((await w.transfer({ from: "app", to: "app2", move: true })).isError).toBe(true);
    expect((await w.run("Grep", { pattern: "KEY" })).output).toEqual({ matches: [], truncated: false });
    expect((await w.run("Read", { file_path: "Private/a.txt" })).isError).toBe(false);
  });
});

describe("a session on a computer the phone isn't linked to", () => {
  test("reaches the folder through the one that is", async () => {
    const w = await world({ second: true });
    // As the daemon has it on every computer: streams for a phone linked here are passed on to it.
    new ThroughHere({ transport: cluster.net.endpoint(w.studio.device), phone: (d) => d === DEVICE });
    cluster.net.partition(w.laptop.device, DEVICE);
    expect((await w.run("Write", { file_path: "from-laptop.txt", content: "hello" }, w.laptop)).isError).toBe(false);
    expect(w.folder.text("from-laptop.txt")).toBe("hello");
  });

  test("and is told the phone is away when none is", async () => {
    const w = await world({ second: true });
    new ThroughHere({ transport: cluster.net.endpoint(w.studio.device), phone: (d) => d === DEVICE });
    cluster.net.partition(DEVICE);
    expect(((await w.run("Read", { file_path: "a.txt" }, w.laptop)).output as { error: string }).error).toBe("computer_offline");
  });
});

describe("the router", () => {
  const studio = { name: "Studio", aliases: [], online: true, level: "automatic" as const, device: "a".repeat(32), home: "/Users/sam", os: "macos" as const };
  const router = () => new TreeRouter({
    directory: { self: () => "Studio", get: (n) => (n === "Studio" ? studio : undefined) }, names: () => ["Studio"],
    phones: () => [{ name: PHONE, device: DEVICE, online: true }],
    resolve: (path) => (path.startsWith("home/Studio/") ? { computer: "Studio", path: `/Users/sam/${path.slice(12)}` } : { computer: PHONE, path: "/x" }),
  }, { kind: "session", sessionId: "s_alpha", sessionKind: "bot", bot: "alpha" }, { shell: "attached" });

  test("attached to a phone, a file tool acts in its folder and a command says a phone has no shell", () => {
    const r = router();
    r.attachPhone({ device: DEVICE, name: PHONE });
    expect(r.route("Write", { file_path: "a.txt", content: "" })).toMatchObject({ kind: "other", computer: PHONE, cwd: `home/${PHONE}`, online: true });
    expect(r.route("Read", { file_path: "home/Studio/a.txt" })).toMatchObject({ kind: "refused", reason: expect.stringContaining("attach_environment with Studio") });
    const shell = r.route("Bash", { command: "ls" });
    expect(shell).toMatchObject({ kind: "refused" });
    expect((shell as { reason: string }).reason).toContain("A phone has no shell");
    expect(r.route("Read", { file_path: "/etc/hosts" })).toMatchObject({ kind: "refused" });
    expect(r.route("Read", { file_path: "~/a.txt" })).toMatchObject({ kind: "refused" });
    expect(r.route("Write", { file_path: `home/${PHONE}/../x.txt`, content: "" })).toMatchObject({ kind: "refused" });
  });

  test("a phone path requires attachment before reading or writing", () => {
    const r = router();
    for (const tool of ["Read", "Write"]) expect(r.route(tool, { file_path: `home/${PHONE}/a.txt` })).toEqual({ kind: "refused", reason: `That is on ${PHONE}. Call attach_environment with ${PHONE} first.` });
    r.attachPhone({ device: DEVICE, name: PHONE });
    expect(r.route("Write", { file_path: `home/${PHONE}/a.txt` })).toMatchObject({ kind: "other", computer: PHONE, online: true });
  });
});
