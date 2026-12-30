// A mount's write grant (lane XC's slice b; src/tree/mount-grants.ts): "writes under F on that computer for this
// command", judged once on the holder as the same command running in F there would be (tool.run's judge, then
// peerFolderFor), and then every request of the mount is checked against the grant, the fence and the peer floor alone:
// never a card or a reviewer per request; the device, the session, F's real path, the level (re-read) and the expiry.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { callBindingInput, type Level } from "@waifucave/moss-protocol";
import { peerFolderFor, type PeerFolderOptions } from "../../src/fence/peer-floor";
import type { PeerReviewer } from "../../src/tree/judge";
import { MountGrants, MOUNT_GRANT_MAX_MS } from "../../src/tree/mount-grants";
import { RemoteHolder } from "../../src/tree/remote";
import { darwinTest } from "../helpers/darwin-only";
import type { ToolExecutor } from "../../src/tree/service";
import { answersFor, makePhone } from "../tree/answer-support";
import { Cluster, until } from "../tree/cluster-support";

let cluster: Cluster | undefined;
afterEach(() => { cluster?.close(); cluster = undefined; });
const code = async (p: Promise<unknown>): Promise<string> => p.then(() => "ok", (e: unknown) => `${(e as { code?: string }).code}:${(e as { detail?: { reason?: string; errno?: string } }).detail?.errno ?? (e as { detail?: { reason?: string } }).detail?.reason ?? ""}`);
const SESSION = "s_alpha";

/** Studio mounts Beta; Beta judges grants with the executor's folder rule (macOS's, as step 3b's tests). */
async function pair(o: { level: Level; reviewer?: PeerReviewer; deny?: boolean }) {
  if (process.platform === "win32") return undefined;
  const phone = await makePhone();
  if (o.deny) phone.deny = true;
  cluster = new Cluster();
  const reviewed: string[] = [];
  const reviewer: PeerReviewer | undefined = o.reviewer && (async (c) => { reviewed.push(c.method); return o.reviewer!(c); });
  const studio = await cluster.add("Studio", { answers: () => answersFor(phone), askUser: () => phone.ask });
  const beta = await cluster.add("Beta", {
    // Held to its folders whatever the level (`peer-open.test.ts` has the levels with no sandbox).
    held: true,
    answers: () => answersFor(phone), askUser: () => phone.ask, ...(reviewer ? { reviewer: () => reviewer } : {}),
    executor: (_name, home) => {
      const floor: PeerFolderOptions = { userHome: home, mossHome: join(home, ".moss"), os: "macos", pathFolders: [] };
      const e: ToolExecutor = { async run() { return { output: {}, isError: false }; }, peerFolder: (x) => peerFolderFor(x, floor) };
      return e;
    },
  });
  await cluster.get("Beta").node.registry.setLevel("Beta", o.level, { via: "terminal" });
  await cluster.join();
  mkdirSync(join(beta.home, "Projects", "app"), { recursive: true });
  mkdirSync(join(beta.home, "Projects", "other"), { recursive: true });
  writeFileSync(join(beta.home, "Projects", "app", "a.txt"), "A");
  writeFileSync(join(beta.home, "Projects", "other", "b.txt"), "B");
  const remote = (session = SESSION) => ({
    holder: new RemoteHolder({ transport: cluster!.net.endpoint(studio.device), device: beta.device, computer: () => "Beta", ask: phone.ask }),
    call: { as: { kind: "session" as const, sessionId: session, sessionKind: "bot" as const, bot: "alpha" }, level: o.level },
  });
  return { phone, reviewed, studio, beta, remote, holderBeta: beta.node.holder };
}

describe("a mount's write grant, settled once on the holder", () => {
  test("ask for risky actions: one card before the command, then writes under F pass with no card or reviewer; outside F, refused", async () => {
    const w = await pair({ level: "ask-risky", reviewer: async () => "risky" });
    if (!w) return;
    const { holder, call } = w.remote();
    const g = (await holder.grant(["home/Beta/Projects/app"], "npm install", call)).grants[0]!;
    expect(w.phone.shown.map((s) => [s.computer, s.method])).toEqual([["Beta", "tree.grant"]]);
    expect(w.reviewed).toEqual(["tree.grant"]);
    const mount = { ...call, grant: g.grant, noCard: true };
    await holder.create("home/Beta/Projects/app/new.txt", { ...mount, exclusive: true });
    await holder.writeAt("home/Beta/Projects/app/new.txt", 0, { encoding: "utf8", text: "hi" }, mount);
    await holder.setattr("home/Beta/Projects/app/a.txt", { ...mount, size: 0 });
    await holder.mkdir("home/Beta/Projects/app/d", { ...mount, exact: true });
    await holder.move("home/Beta/Projects/app/new.txt", "home/Beta/Projects/app/d/new.txt", { ...mount, replace: true });
    await holder.remove("home/Beta/Projects/app/d/new.txt", { ...mount, kind: "file" });
    expect(w.phone.shown.length).toBe(1);
    expect(w.reviewed).toEqual(["tree.grant"]);
    // Outside F, a move out of F, and a link that lands outside: refused, untouched.
    expect(await code(holder.writeAt("home/Beta/Projects/other/b.txt", 0, { encoding: "utf8", text: "x" }, mount))).toBe("refused:EACCES");
    expect(await code(holder.move("home/Beta/Projects/app/a.txt", "home/Beta/Projects/other/a.txt", mount))).toBe("refused:EACCES");
    expect(await code(holder.symlink("home/Beta/Projects/app/l", "../other/b.txt", mount))).toBe("refused:EACCES");
    expect(readFileSync(join(w.beta.home, "Projects", "other", "b.txt"), "utf8")).toBe("B");
    expect(w.phone.shown.length).toBe(1);
  });

  test("one command's folders on one computer: ONE card naming them all, one answer, a grant per folder; a list that repeats or nests is refused", async () => {
    const w = await pair({ level: "ask-risky", reviewer: async () => "risky" });
    if (!w) return;
    const { holder, call } = w.remote();
    const r = await holder.grant(["home/Beta/Projects/app", "home/Beta/Projects/other"], "make all", call);
    expect(r.grants.map((g) => g.folder)).toEqual(["home/Beta/Projects/app", "home/Beta/Projects/other"]);
    expect(w.phone.shown.length).toBe(1);
    // The one card is bound to both folders and the command together (its text: call-cards.test.ts).
    const bound = createHash("sha256").update(callBindingInput("tree.grant", { folders: ["home/Beta/Projects/app", "home/Beta/Projects/other"], command: "make all" })).digest("hex");
    expect(w.phone.shown[0]!.card!.binds).toEqual({ computer: "Beta", method: "tree.grant", params: bound });
    for (const [i, rel] of [[0, "app/a.txt"], [1, "other/b.txt"]] as const) {
      await holder.writeAt(`home/Beta/Projects/${rel}`, 0, { encoding: "utf8", text: "Z" }, { ...call, grant: r.grants[i]!.grant, noCard: true });
    }
    expect(readFileSync(join(w.beta.home, "Projects", "other", "b.txt"), "utf8")).toBe("Z");
    expect(w.phone.shown.length).toBe(1);
    expect(await code(holder.grant(["home/Beta/Projects/app", "home/Beta/Projects/app"], "make", call))).toBe("invalid:");
    expect(await code(holder.grant(["home/Beta/Projects", "home/Beta/Projects/app"], "make", call))).toBe("invalid:");
    // Judged on the folders themselves: a link to one of them is the same folder; another case is too where the volume
    // folds case.
    symlinkSync(join(w.beta.home, "Projects", "app"), join(w.beta.home, "Projects", "alias"));
    expect(await code(holder.grant(["home/Beta/Projects/app", "home/Beta/Projects/alias"], "make", call))).toBe("invalid:");
    if (process.platform === "darwin") expect(await code(holder.grant(["home/Beta/Projects/app", "home/Beta/Projects/APP"], "make", call))).toBe("invalid:");
  });

  test("the grant is the caller's own: another session's request, and one after tree.ungrant, are refused", async () => {
    const w = await pair({ level: "ask-risky", reviewer: async () => "risky" });
    if (!w) return;
    const { holder, call } = w.remote();
    const g = (await holder.grant(["home/Beta/Projects/app"], "make", call)).grants[0]!;
    const other = w.remote("s_other");
    expect(await code(other.holder.writeAt("home/Beta/Projects/app/a.txt", 0, { encoding: "utf8", text: "x" }, { ...other.call, grant: g.grant, noCard: true }))).toBe("refused:EACCES");
    await holder.ungrant(g.grant);
    expect(await code(holder.writeAt("home/Beta/Projects/app/a.txt", 0, { encoding: "utf8", text: "x" }, { ...call, grant: g.grant, noCard: true }))).toBe("refused:EACCES");
    expect(readFileSync(join(w.beta.home, "Projects", "app", "a.txt"), "utf8")).toBe("A");
  });

  test("a transfer's end never rides a mount grant: the direct path's judgement under a grant is refused with EACCES, even for a path inside F, and nothing changes", async () => {
    const w = await pair({ level: "ask-risky", reviewer: async () => "risky" });
    if (!w) return;
    const { holder, call } = w.remote();
    // tree 1.3: one grant call per command and computer names its folders as a list (one here) and gets a grant per folder.
    const { grants } = await holder.grant(["home/Beta/Projects/app"], "make", call);
    expect(grants.length).toBe(1);
    const g = grants[0]!;
    // The same peer, session and grant the mount uses, but through `judge` (a transfer's move or copy end): a grant judges a mount's own requests, which name
    // their real paths; it never stands in for a transfer's one judgement. Each end, inside F and outside it, is refused the same way.
    const asPeer = { kind: "peer" as const, device: w.studio.device, sessionId: SESSION };
    const ride = (paths: string[], effect: "edit" | "move") =>
      code(w.holderBeta.judge({ as: asPeer, level: "ask-risky", grant: g.grant }, { method: effect === "move" ? "tree.move" : "tree.write", params: { path: paths[0]! } } as never, effect, paths));
    expect(await ride(["home/Beta/Projects/app/a.txt"], "edit")).toBe("refused:EACCES");
    expect(await ride(["home/Beta/Projects/app/a.txt", "home/Beta/Projects/app/moved.txt"], "move")).toBe("refused:EACCES");
    expect(await ride(["home/Beta/Projects/other/b.txt", "home/Beta/Projects/app/b.txt"], "move")).toBe("refused:EACCES");
    expect(readFileSync(join(w.beta.home, "Projects", "app", "a.txt"), "utf8")).toBe("A");
    expect(readFileSync(join(w.beta.home, "Projects", "other", "b.txt"), "utf8")).toBe("B");
    // The grant itself still serves a mount's own request afterwards.
    await holder.writeAt("home/Beta/Projects/app/a.txt", 0, { encoding: "utf8", text: "Z" }, { ...call, grant: g.grant, noCard: true });
    expect(readFileSync(join(w.beta.home, "Projects", "app", "a.txt"), "utf8")).toBe("Z");
  });

  test("lowering the holder to read-only voids a grant at once; the person's no gives none; a read-only command needs none", async () => {
    const w = await pair({ level: "ask-risky", reviewer: async () => "risky" });
    if (!w) return;
    const { holder, call: original } = w.remote();
    // Read only is a coding-session level. Keep the same grant and refusal checks.
    const call = { ...original, as: { kind: "session" as const, sessionId: original.as.sessionId, sessionKind: "coding" as const } };
    const g = (await holder.grant(["home/Beta/Projects/app"], "make", call)).grants[0]!;
    await cluster!.get("Beta").node.registry.setLevel("Beta", "read-only", { via: "terminal" });
    expect(await code(holder.writeAt("home/Beta/Projects/app/a.txt", 0, { encoding: "utf8", text: "x" }, { ...call, grant: g.grant, noCard: true }))).toBe("refused:EACCES");
    expect(await code(holder.grant(["home/Beta/Projects/app"], "ls -la", call))).toBe("refused:read_only");
    const n = await pair({ level: "ask-risky", reviewer: async () => "risky", deny: true });
    const r = n!.remote();
    expect((await code(r.holder.grant(["home/Beta/Projects/app"], "make", r.call))).startsWith("refused")).toBe(true);
  });

  test("never a sensitive place: a grant for a folder the command running there wouldn't get is refused", async () => {
    const w = await pair({ level: "automatic", reviewer: async () => "safe" });
    if (!w) return;
    mkdirSync(join(w.beta.home, "Projects", "app", ".git"), { recursive: true });
    mkdirSync(join(w.beta.home, ".ssh"), { recursive: true });
    const { holder, call } = w.remote();
    expect((await code(holder.grant(["home/Beta/Projects/app/.git"], "make", call))).startsWith("refused") || (await code(holder.grant(["home/Beta/Projects/app/.git"], "make", call))).startsWith("fenced")).toBe(true);
    expect((await code(holder.grant(["home/Beta/.ssh"], "make", call))).match(/^(refused|fenced)/)).not.toBeNull();
    // Automatic with the reviewer's safe on an ordinary folder: granted, no card.
    await holder.grant(["home/Beta/Projects/app"], "make", call);
    expect(w.phone.shown).toEqual([]);
  });

  test("a symlinked folder is granted by its real path, and the mount's later path through the link is judged by that", async () => {
    const w = await pair({ level: "ask-risky", reviewer: async () => "risky" });
    if (!w) return;
    symlinkSync(join(w.beta.home, "Projects", "app"), join(w.beta.home, "Projects", "via"));
    const { holder, call } = w.remote();
    const g = (await holder.grant(["home/Beta/Projects/via"], "make", call)).grants[0]!;
    await holder.writeAt("home/Beta/Projects/app/a.txt", 0, { encoding: "utf8", text: "Z" }, { ...call, grant: g.grant, noCard: true });
    expect(readFileSync(join(realpathSync(w.beta.home), "Projects", "app", "a.txt"), "utf8")).toBe("Z");
  });

  // The security review of engine-8: a write grant never outlives an engine that died in the middle of its command (it
  // never sends `tree.ungrant`). Two ways it ends on the HOLDER, neither the engine's doing.
  test("an engine that stops answering mid-command (frozen, its link still up, no ungrant): the HOLDER's hard expiry ends the grant, and a later change under it is refused, untouched", async () => {
    const w = await pair({ level: "ask-risky", reviewer: async () => "risky" });
    if (!w) return;
    const { holder, call } = w.remote();
    const g = (await holder.grant(["home/Beta/Projects/app"], "make", { ...call, ttlMs: 400 })).grants[0]!;
    const mount = { ...call, grant: g.grant, noCard: true };
    // Mid-command: a change under the grant lands.
    await holder.writeAt("home/Beta/Projects/app/a.txt", 0, { encoding: "utf8", text: "1" }, mount);
    expect(readFileSync(join(w.beta.home, "Projects", "app", "a.txt"), "utf8")).toBe("1");
    // The engine goes silent (no ungrant); past the holder's expiry, the same grant's change is refused.
    await Bun.sleep(500);
    const late = await code(holder.writeAt("home/Beta/Projects/app/a.txt", 0, { encoding: "utf8", text: "2" }, mount));
    console.log(`mount-grant: a change under the grant after the holder's expiry: ${late}`);
    expect(late).toBe("refused:EACCES");
    expect(readFileSync(join(w.beta.home, "Projects", "app", "a.txt"), "utf8")).toBe("1");
    expect(w.holderBeta.mountGrants.size).toBe(0);
  });

  test("an engine killed mid-command (its link goes down, no ungrant): the holder drops every grant of that device at once, without waiting for the expiry", async () => {
    const w = await pair({ level: "ask-risky", reviewer: async () => "risky" });
    if (!w) return;
    const { holder, call } = w.remote();
    const g = (await holder.grant(["home/Beta/Projects/app"], "make", call)).grants[0]!;
    await holder.writeAt("home/Beta/Projects/app/a.txt", 0, { encoding: "utf8", text: "1" }, { ...call, grant: g.grant, noCard: true });
    expect(w.holderBeta.mountGrants.size).toBe(1);
    // The engine's process dies: its node stops and its end of the link closes with it (no ungrant was sent).
    w.studio.node.close();
    await cluster!.net.endpoint(w.studio.device).close();
    await until(() => w.holderBeta.mountGrants.size === 0, 3_000, "Beta dropping the dead engine's grants");
    const peer = { kind: "peer" as const, device: w.studio.device, sessionId: SESSION };
    expect(() => w.holderBeta.mountGrants.check(g.grant, peer, [join(realpathSync(w.beta.home), "Projects", "app", "a.txt")], "edit", "automatic")).toThrow();
    console.log(`mount-grant: after the engine's link went down, Beta holds ${w.holderBeta.mountGrants.size} grants`);
  });
});

describe("a mixed-case request against a grant (macOS, a case-insensitive volume)", () => {
  darwinTest("a request spelled `App` and `APP/A.TXT` against a grant for `app` passes: the holder resolves to the volume's own spelling first", async () => {
    const w = await pair({ level: "ask-risky", reviewer: async () => "risky" });
    if (!w) return;
    const { holder, call } = w.remote();
    const g = (await holder.grant(["home/Beta/Projects/app"], "make", call)).grants[0]!;
    const mount = { ...call, grant: g.grant, noCard: true };
    await holder.writeAt("home/Beta/Projects/App/a.txt", 0, { encoding: "utf8", text: "1" }, mount);
    await holder.writeAt("home/Beta/projects/APP/A.TXT", 1, { encoding: "utf8", text: "2" }, mount);
    expect(readFileSync(join(w.beta.home, "Projects", "app", "a.txt"), "utf8")).toBe("12");
    // A sibling outside F stays outside whatever its case.
    expect(await code(holder.writeAt("home/Beta/Projects/OTHER/b.txt", 0, { encoding: "utf8", text: "x" }, mount))).toBe("refused:EACCES");
  });
});

describe("THE RULE: under a mount nothing is pattern-held locally, so the HOLDER refuses every run-later and secret place on each write, grant or not", () => {
  test("with a write grant for F: .git/hooks, .envrc, .vscode/tasks.json, a start-up file and a planted .git are refused by the holder, untouched", async () => {
    const w = await pair({ level: "automatic", reviewer: async () => "safe" });
    if (!w) return;
    const F = join(w.beta.home, "Projects", "app");
    mkdirSync(join(F, ".git", "hooks"), { recursive: true });
    mkdirSync(join(F, ".vscode"), { recursive: true });
    writeFileSync(join(F, ".git", "hooks", "pre-commit"), "ORIGINAL");
    writeFileSync(join(F, ".envrc"), "ORIGINAL");
    writeFileSync(join(F, ".vscode", "tasks.json"), "ORIGINAL");
    writeFileSync(join(F, ".bashrc"), "ORIGINAL");
    const { holder, call } = w.remote();
    const g = (await holder.grant(["home/Beta/Projects/app"], "make", call)).grants[0]!;
    const mount = { ...call, grant: g.grant, noCard: true };
    const t = (rel: string) => `home/Beta/Projects/app/${rel}`;
    const data = { encoding: "utf8" as const, text: "PLANTED" };
    const refused: [string, string][] = [];
    for (const rel of [".git/hooks/pre-commit", ".envrc", ".vscode/tasks.json", ".bashrc"]) {
      refused.push([`writeAt ${rel}`, await code(holder.writeAt(t(rel), 0, data, mount))]);
      refused.push([`setattr ${rel}`, await code(holder.setattr(t(rel), { ...mount, size: 0 }))]);
      refused.push([`remove ${rel}`, await code(holder.remove(t(rel), { ...mount, kind: "file" }))]);
      refused.push([`write ${rel}`, await code(holder.write(t(rel), data, mount))]);
    }
    refused.push(["create .git/hooks/post-checkout", await code(holder.create(t(".git/hooks/post-checkout"), { ...mount, exclusive: true }))]);
    refused.push(["rename into .git/hooks", await code((async () => { await holder.create(t("x.sh"), { ...mount, exclusive: true }); await holder.move(t("x.sh"), t(".git/hooks/pre-push"), mount); })())]);
    // `git init` through the mount in a subfolder: its first steps (mkdir .git, a config, hooks) are each refused.
    await holder.mkdir(t("sub"), { ...mount, exact: true });
    refused.push(["mkdir sub/.git", await code(holder.mkdir(t("sub/.git"), { ...mount, exact: true }))]);
    refused.push(["create sub/.git/config", await code(holder.create(t("sub/.git/config"), { ...mount, exclusive: true }))]);
    // A link in F to a hook may be made (as a command running there may make one), but nothing is written through it:
    // the holder follows it and refuses the place it leads to.
    await holder.symlink(t("link-hook"), ".git/hooks/pre-commit", mount);
    refused.push(["writeAt through a link to the hook", await code(holder.writeAt(t("link-hook"), 0, data, mount))]);
    refused.push(["setattr through a link to the hook", await code(holder.setattr(t("link-hook"), { ...mount, size: 0 }))]);
    for (const [what, got] of refused) expect([what, /^(fenced|refused):/.test(got)]).toEqual([what, true]);
    for (const f of [".git/hooks/pre-commit", ".envrc", ".vscode/tasks.json", ".bashrc"]) expect([f, readFileSync(join(F, f), "utf8")]).toEqual([f, "ORIGINAL"]);
    const { existsSync } = await import("node:fs");
    expect([existsSync(join(F, "sub", ".git")), existsSync(join(F, ".git", "hooks", "post-checkout")), existsSync(join(F, ".git", "hooks", "pre-push"))]).toEqual([false, false, false]);
  });
});

describe("MountGrants on its own", () => {
  test("a hard expiry whatever the caller asks, a per-device cap, the device's grants dropped with its link", () => {
    let now = 1_000;
    const g = new MountGrants({ os: "linux", now: () => now });
    const as = { kind: "peer" as const, device: "d1", sessionId: "s1" };
    const a = g.add({ device: "d1", session: "s1", real: "/h/p", folder: "home/B/p", level: "automatic" }, 10 * MOUNT_GRANT_MAX_MS);
    expect(a.expiresAt).toBe(1_000 + MOUNT_GRANT_MAX_MS);
    g.check(a.id, as, ["/h/p/x"], "edit", "automatic");
    expect(() => g.check(a.id, as, ["/h/px"], "edit", "automatic")).toThrow();
    expect(() => g.check(a.id, as, [], "edit", "automatic")).toThrow();
    now += MOUNT_GRANT_MAX_MS;
    expect(() => g.check(a.id, as, ["/h/p/x"], "edit", "automatic")).toThrow();
    for (let i = 0; i < 16; i++) g.add({ device: "d1", session: "s1", real: "/h/p", folder: "p", level: "automatic" });
    expect(() => g.add({ device: "d1", session: "s1", real: "/h/p", folder: "p", level: "automatic" })).toThrow();
    g.dropDevice("d1");
    expect(g.size).toBe(0);
  });

  test("paths compare exactly (the disk's own spelling): a case sibling is outside on every OS; the caller's level counts", () => {
    const as = { kind: "peer" as const, device: "d", sessionId: "s" };
    const mac = new MountGrants({ os: "macos", now: () => 0 });
    const m = mac.add({ device: "d", session: "s", real: "/Users/me/App", folder: "f", level: "automatic" });
    mac.check(m.id, as, ["/Users/me/App/x"], "edit", "automatic");
    expect(() => mac.check(m.id, as, ["/Users/me/APP/x"], "edit", "automatic")).toThrow();
    expect(() => mac.check(m.id, as, ["/Users/me/App/x"], "edit", "automatic", "read-only")).toThrow();
    const win = new MountGrants({ os: "windows", now: () => 0 });
    const w = win.add({ device: "d", session: "s", real: "C:\\Users\\me\\App", folder: "f", level: "automatic" });
    win.check(w.id, as, ["C:\\Users\\me\\App\\x"], "edit", "automatic");
    expect(() => win.check(w.id, as, ["C:\\Users\\me\\AppX\\x"], "edit", "automatic")).toThrow();
    const lin = new MountGrants({ os: "linux", now: () => 0 });
    const l = lin.add({ device: "d", session: "s", real: "/home/me/App", folder: "f", level: "automatic" });
    expect(() => lin.check(l.id, as, ["/home/me/app/x"], "edit", "automatic")).toThrow();
  });
});
