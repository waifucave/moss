// A mount's requests answered by the holder (src/mount/requests.ts, lane XC's engine slice 3), two computers on the
// fake link in one process (Studio mounts Beta; no kernel mount): each request is ONE call of Beta's `tree.*` code; a
// read goes as the place's owner; a change rides the narrowest live grant covering it, and under none is refused here
// (EROFS) with nothing touched; a change the holder refuses under a grant is kept for the note with the way through.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { peerFolderFor, type PeerFolderOptions } from "../../src/fence/peer-floor";
import { EngineGrants, RefusedChanges } from "../../src/mount/grants";
import { MountError } from "../../src/mount/link";
import { mountRequests, readerOf } from "../../src/mount/requests";
import { RemoteHolder } from "../../src/tree/remote";
import type { ToolExecutor } from "../../src/tree/service";
import { answersFor, makePhone } from "../tree/answer-support";
import { Cluster } from "../tree/cluster-support";

let cluster: Cluster | undefined;
afterEach(() => { cluster?.close(); cluster = undefined; });
const errnoOf = (p: Promise<unknown>) => p.then(() => "ok", (e: unknown) => e instanceof MountError ? e.errno : `${(e as { code?: string }).code}:${(e as { detail?: { errno?: string } }).detail?.errno ?? ""}`);

async function setup() {
  if (process.platform === "win32") return undefined;
  const phone = await makePhone();
  cluster = new Cluster();
  const studio = await cluster.add("Studio", { answers: () => answersFor(phone), askUser: () => phone.ask });
  const beta = await cluster.add("Beta", {
    // Held to its folders whatever the level (`peer-open.test.ts` has the levels with no sandbox).
    held: true,
    answers: () => answersFor(phone), askUser: () => phone.ask, reviewer: () => async () => "safe",
    executor: (_name, home) => {
      const floor: PeerFolderOptions = { userHome: home, mossHome: join(home, ".moss"), os: "macos", pathFolders: [] };
      const e: ToolExecutor = { async run() { return { output: {}, isError: false }; }, peerFolder: (x) => peerFolderFor(x, floor) };
      return e;
    },
  });
  await cluster.get("Beta").node.registry.setLevel("Beta", "automatic", { via: "terminal" });
  await cluster.join();
  mkdirSync(join(beta.home, "proj", "src"), { recursive: true });
  writeFileSync(join(beta.home, "proj", "a.txt"), "hello");
  const holder = new RemoteHolder({ transport: cluster.net.endpoint(studio.device), device: beta.device, computer: () => "Beta", ask: phone.ask });
  const callFor = (session: string) => ({ as: { kind: "session" as const, sessionId: session, sessionKind: "bot" as const, bot: "luna" }, level: "automatic" as const });
  const grants = new EngineGrants(() => Date.now());
  const refused = new RefusedChanges();
  const reached: string[] = [];
  const sessions = ["b_luna", "s_side"];
  const requests = mountRequests({
    computer: "Beta", grants, refused, sessions: () => sessions,
    reach: (_path, session) => { reached.push(session); return { holder, call: callFor(session) }; },
  });
  const signal = new AbortController().signal;
  return { beta, studio, holder, callFor, grants, refused, reached, requests, signal, phone };
}

describe("a mount's requests", () => {
  test("reached through the tree as any tree call (CoreTree.mountReach): Beta's holder, the session's caller and level", async () => {
    const w = await setup();
    if (!w) return;
    const requests = mountRequests({
      computer: "Beta", grants: w.grants, refused: w.refused, sessions: () => ["b_luna"],
      reach: (path, session, signal) => w.studio.node.tree.mountReach(path, { ...w.callFor(session), signal }),
    });
    const dir = (await requests("mount.readdir", { path: "proj" }, w.signal)) as { entries: { name: string }[] };
    expect(dir.entries.map((e) => e.name)).toEqual(["a.txt", "src"]);
    expect(() => w.studio.node.tree.mountReach("home/Nobody/x", w.callFor("b_luna"))).toThrow();
  });

  test("reads: attributes with ids, a folder's entries, a file's first bytes and a part, stamped as the place's owner", async () => {
    const w = await setup();
    if (!w) return;
    const root = (await w.requests("mount.getattr", { path: "" }, w.signal)) as { attr: { type: string; id: string } };
    expect(root.attr.type).toBe("dir");
    expect(root.attr.id).toMatch(/^[1-9][0-9]*$/);
    const dir = (await w.requests("mount.readdir", { path: "proj", inlineMax: 1024 }, w.signal)) as { entries: { name: string; data?: string }[] };
    expect(dir.entries.map((e) => e.name)).toEqual(["a.txt", "src"]);
    expect(Buffer.from(dir.entries[0]!.data!, "base64").toString()).toBe("hello");
    const open = (await w.requests("mount.open", { path: "proj/a.txt" }, w.signal)) as { data: string; eof: boolean };
    expect([Buffer.from(open.data, "base64").toString(), open.eof]).toEqual(["hello", true]);
    const part = (await w.requests("mount.read", { path: "proj/a.txt", offset: 1, length: 3 }, w.signal)) as { data: string; eof: boolean };
    expect([Buffer.from(part.data, "base64").toString(), part.eof]).toEqual(["ell", false]);
    expect((await w.requests("mount.getattr", { path: "nope" }, w.signal) as { attr: unknown }).attr).toBeNull();
    expect(new Set(w.reached)).toEqual(new Set(["b_luna"]));
    expect(readerOf(["s_side", "b_luna"])).toBe("b_luna");
    expect(readerOf(["s_z", "s_a"])).toBe("s_a");
  });

  test("a change under no live grant: EROFS here, nothing sent, kept for the note with how to name the folder", async () => {
    const w = await setup();
    if (!w) return;
    w.reached.length = 0;
    expect(await errnoOf(w.requests("mount.create", { path: "proj/new.txt", exclusive: true }, w.signal))).toBe("EROFS");
    expect(w.reached).toEqual([]);
    expect(existsSync(join(w.beta.home, "proj", "new.txt"))).toBe(false);
    expect(w.refused.take("b_luna")).toContain("name the folder on Beta in the command itself");
  });

  test("no grant at accept edits: EROFS here at once, never sent (the holder would let it in its shell roots); a holder needing the signed answer: given back at once, never asked and retried", async () => {
    const w = await setup();
    if (!w) return;
    await w.beta.node.registry.setLevel("Beta", "accept-edits", { via: "terminal" });
    w.reached.length = 0;
    const started = Date.now();
    expect(await errnoOf(w.requests("mount.mkdir", { path: "proj/made" }, w.signal))).toBe("EROFS");
    expect(await errnoOf(w.requests("mount.write", { path: "proj/a.txt", offset: 0, data: Buffer.from("x").toString("base64") }, w.signal))).toBe("EROFS");
    expect(w.reached).toEqual([]);
    expect(w.phone.shown).toEqual([]);
    expect(readFileSync(join(w.beta.home, "proj", "a.txt"), "utf8")).toBe("hello");
    expect(existsSync(join(w.beta.home, "proj", "made"))).toBe(false);
    // The client itself, should a change ever reach it with no grant, on a holder whose every change needs the person's
    // signed answer (Beta at ask): the holder's "needs an answer" comes back at once as it is, never the ask-and-retry
    // path (`noCard`; writeAt, create and setattr carry no ask context at all).
    await w.beta.node.registry.setLevel("Beta", "ask", { via: "terminal" });
    const call = { ...w.callFor("b_luna"), level: "ask" as const, noCard: true };
    const b64 = Buffer.from("x").toString("base64");
    const outcomes = [
      await errnoOf(w.holder.mkdir("home/Beta/proj/made", { ...call, exact: true })),
      await errnoOf(w.holder.write("home/Beta/proj/b.txt", { encoding: "utf8", text: "x" }, call)),
      await errnoOf(w.holder.remove("home/Beta/proj/a.txt", { ...call, kind: "file" })),
      await errnoOf(w.holder.move("home/Beta/proj/a.txt", "home/Beta/proj/c.txt", call)),
      await errnoOf(w.holder.symlink("home/Beta/proj/l", "a.txt", call)),
      await errnoOf(w.holder.writeAt("home/Beta/proj/a.txt", 0, { encoding: "base64", data: b64 }, call)),
      await errnoOf(w.holder.create("home/Beta/proj/d.txt", { ...call, exclusive: true })),
      await errnoOf(w.holder.setattr("home/Beta/proj/a.txt", { ...call, size: 0 })),
    ];
    expect(outcomes.filter((o) => o === "ok")).toEqual([]);
    expect(w.phone.shown).toEqual([]);
    expect(Date.now() - started).toBeLessThan(5000);
    expect(readFileSync(join(w.beta.home, "proj", "a.txt"), "utf8")).toBe("hello");
    for (const f of ["made", "b.txt", "c.txt", "l", "d.txt"]) expect(existsSync(join(w.beta.home, "proj", f))).toBe(false);
  });

  test("a change under a grant rides it, stamped with the grant's session; outside its folder the holder refuses and the note says so", async () => {
    const w = await setup();
    if (!w) return;
    const g = (await w.holder.grant(["home/Beta/proj/src"], "make", w.callFor("s_side"))).grants[0]!;
    w.grants.settle("k", [{ id: g.grant, session: "s_side", computer: "Beta", folder: "home/Beta/proj/src", expiresAt: g.expiresAt }]);
    w.grants.take("k", "c");
    w.reached.length = 0;
    await w.requests("mount.create", { path: "proj/src/x.c", exclusive: true }, w.signal);
    await w.requests("mount.write", { path: "proj/src/x.c", offset: 0, data: Buffer.from("int x;").toString("base64") }, w.signal);
    expect(readFileSync(join(w.beta.home, "proj", "src", "x.c"), "utf8")).toBe("int x;");
    expect(w.reached).toEqual(["s_side", "s_side"]);
    // A held name under the grant: the holder's peer floor refuses it; the note gives the way through on Beta.
    expect(await errnoOf(w.requests("mount.mkdir", { path: "proj/src/.git" }, w.signal))).not.toBe("ok");
    expect(existsSync(join(w.beta.home, "proj", "src", ".git"))).toBe(false);
    const note = w.refused.take("s_side")!;
    expect(note).toContain("home/Beta/proj/src/.git");
    expect(note).toContain("git init");
    // Outside the grant's folder: no grant covers it, refused here.
    expect(await errnoOf(w.requests("mount.write", { path: "proj/a.txt", offset: 0, data: Buffer.from("x").toString("base64") }, w.signal))).toBe("EROFS");
    expect(readFileSync(join(w.beta.home, "proj", "a.txt"), "utf8")).toBe("hello");
  });
});
