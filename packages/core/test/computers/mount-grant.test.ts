// A mount's write grant (lane XC's slice b; src/tree/mount-grants.ts): "writes under F on that computer for this
// command", judged once on the holder as the same command running in F there would be (tool.run's judge, then
// peerFolderFor), and then every request of the mount is checked against the grant, the fence and the peer floor alone:
// never a card or a reviewer per request; the device, the session, F's real path, the level (re-read) and the expiry.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Level } from "@waifucave/moss-protocol";
import { peerFolderFor, type PeerFolderOptions } from "../../src/fence/peer-floor";
import type { PeerReviewer } from "../../src/tree/judge";
import { MountGrants, MOUNT_GRANT_MAX_MS } from "../../src/tree/mount-grants";
import { RemoteHolder } from "../../src/tree/remote";
import type { ToolExecutor } from "../../src/tree/service";
import { answersFor, makePhone } from "../tree/answer-support";
import { Cluster } from "../tree/cluster-support";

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
    const g = await holder.grant("home/Beta/Projects/app", "npm install", call);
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

  test("the grant is the caller's own: another session's request, and one after tree.ungrant, are refused", async () => {
    const w = await pair({ level: "ask-risky", reviewer: async () => "risky" });
    if (!w) return;
    const { holder, call } = w.remote();
    const g = await holder.grant("home/Beta/Projects/app", "make", call);
    const other = w.remote("s_other");
    expect(await code(other.holder.writeAt("home/Beta/Projects/app/a.txt", 0, { encoding: "utf8", text: "x" }, { ...other.call, grant: g.grant, noCard: true }))).toBe("refused:EACCES");
    await holder.ungrant(g.grant);
    expect(await code(holder.writeAt("home/Beta/Projects/app/a.txt", 0, { encoding: "utf8", text: "x" }, { ...call, grant: g.grant, noCard: true }))).toBe("refused:EACCES");
    expect(readFileSync(join(w.beta.home, "Projects", "app", "a.txt"), "utf8")).toBe("A");
  });

  test("lowering the holder to read-only voids a grant at once; the person's no gives none; a read-only command needs none", async () => {
    const w = await pair({ level: "ask-risky", reviewer: async () => "risky" });
    if (!w) return;
    const { holder, call } = w.remote();
    const g = await holder.grant("home/Beta/Projects/app", "make", call);
    await cluster!.get("Beta").node.registry.setLevel("Beta", "read-only", { via: "terminal" });
    expect(await code(holder.writeAt("home/Beta/Projects/app/a.txt", 0, { encoding: "utf8", text: "x" }, { ...call, grant: g.grant, noCard: true }))).toBe("refused:EACCES");
    expect(await code(holder.grant("home/Beta/Projects/app", "ls -la", call))).toBe("refused:read_only");
    const n = await pair({ level: "ask-risky", reviewer: async () => "risky", deny: true });
    const r = n!.remote();
    expect((await code(r.holder.grant("home/Beta/Projects/app", "make", r.call))).startsWith("refused")).toBe(true);
  });

  test("never a sensitive place: a grant for a folder the command running there wouldn't get is refused", async () => {
    const w = await pair({ level: "automatic", reviewer: async () => "safe" });
    if (!w) return;
    mkdirSync(join(w.beta.home, "Projects", "app", ".git"), { recursive: true });
    mkdirSync(join(w.beta.home, ".ssh"), { recursive: true });
    const { holder, call } = w.remote();
    expect((await code(holder.grant("home/Beta/Projects/app/.git", "make", call))).startsWith("refused") || (await code(holder.grant("home/Beta/Projects/app/.git", "make", call))).startsWith("fenced")).toBe(true);
    expect((await code(holder.grant("home/Beta/.ssh", "make", call))).match(/^(refused|fenced)/)).not.toBeNull();
    // Automatic with the reviewer's safe on an ordinary folder: granted, no card.
    await holder.grant("home/Beta/Projects/app", "make", call);
    expect(w.phone.shown).toEqual([]);
  });

  test("a symlinked folder is granted by its real path, and the mount's later path through the link is judged by that", async () => {
    const w = await pair({ level: "ask-risky", reviewer: async () => "risky" });
    if (!w) return;
    symlinkSync(join(w.beta.home, "Projects", "app"), join(w.beta.home, "Projects", "via"));
    const { holder, call } = w.remote();
    const g = await holder.grant("home/Beta/Projects/via", "make", call);
    await holder.writeAt("home/Beta/Projects/app/a.txt", 0, { encoding: "utf8", text: "Z" }, { ...call, grant: g.grant, noCard: true });
    expect(readFileSync(join(realpathSync(w.beta.home), "Projects", "app", "a.txt"), "utf8")).toBe("Z");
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
