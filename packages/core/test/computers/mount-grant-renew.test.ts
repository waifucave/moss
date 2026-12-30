// `tree.renew` on the holder (src/tree/mount-grants.ts `renew`, service.ts; lane MR2): a background job of a command
// keeps the command's write grant past the holder's 15-minute cap by renewing it.
//   (1) only a live, unexpired COMMAND grant, asked by the device and the session it was given to; every other grant
//       gets one refusal that doesn't say which;
//   (2) nothing judged, no card, nothing widened: only the expiry moves, to now plus the cap;
//   (3) everything that retires a grant still retires a renewed one;
//   (4) an older holder answers that it serves no `tree.renew` (`not_found`), told apart from a refusal (`refused`) by
//       the code; the asking side says each in its own sentence.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Level } from "@waifucave/moss-protocol";
import { FakeDeviceRegistry } from "../../src/contracts/fakes/device-registry";
import { peerFolderFor, type PeerFolderOptions } from "../../src/fence/peer-floor";
import { MountWrites, type Timers } from "../../src/mount/writes";
import type { PeerReviewer } from "../../src/tree/judge";
import { MountGrants, MOUNT_GRANT_MAX_MS, RENEW_REFUSED } from "../../src/tree/mount-grants";
import { RemoteHolder } from "../../src/tree/remote";
import type { ToolExecutor } from "../../src/tree/service";
import { Cluster, until } from "../tree/cluster-support";

let cluster: Cluster | undefined;
afterEach(() => { cluster?.close(); cluster = undefined; });
const SESSION = "s_alpha";
const T1 = "11111111-2222-4333-8444-555555555555";
const outcome = async (p: Promise<unknown>): Promise<string> => p.then(() => "ok", (e: unknown) => `${(e as { code?: string }).code}:${(e as Error).message}`);
const REFUSED = `refused:${RENEW_REFUSED}`;

/** Studio mounts Beta at fully automatic (the reviewer's safe: no card); `devices`: each computer's own device list,
 *  so a test can revoke Studio on Beta. */
async function pair(o: { devices?: boolean } = {}) {
  if (process.platform === "win32") return undefined;
  cluster = new Cluster();
  const clock = { now: () => Date.now() };
  let revokeStudio: (() => Promise<void>) | undefined;
  let own: { deviceIds: Record<string, string>; devices: (n: string) => FakeDeviceRegistry } | undefined;
  if (o.devices) {
    const s = await FakeDeviceRegistry.create({ clock, name: "Studio", computer: "Studio" });
    const b = await FakeDeviceRegistry.create({ clock, name: "Beta", computer: "Beta" });
    await s.registry.add({ id: b.device.id, name: "Beta", kind: "desktop", runsCore: true, computer: "Beta", publicKey: b.device.publicKey }, { via: "terminal" });
    await b.registry.add({ id: s.device.id, name: "Studio", kind: "desktop", runsCore: true, computer: "Studio", publicKey: s.device.publicKey }, { via: "terminal" });
    own = { deviceIds: { Studio: s.device.id, Beta: b.device.id }, devices: (n) => (n === "Studio" ? s.registry : b.registry) };
    revokeStudio = () => b.registry.revoke(s.device.id);
  }
  const reviewed: string[] = [];
  const reviewer: PeerReviewer = async (c) => { reviewed.push(c.method); return "safe"; };
  const studio = await cluster.add("Studio", own ?? {});
  const beta = await cluster.add("Beta", {
    ...(own ?? {}), reviewer: () => reviewer,
    executor: (_name, home) => {
      const floor: PeerFolderOptions = { userHome: home, mossHome: join(home, ".moss"), os: "macos", pathFolders: [] };
      const e: ToolExecutor = { async run() { return { output: {}, isError: false }; }, peerFolder: (x) => peerFolderFor(x, floor) };
      return e;
    },
  });
  await beta.node.registry.setLevel("Beta", "automatic", { via: "terminal" });
  await cluster.join();
  mkdirSync(join(beta.home, "Projects", "app"), { recursive: true });
  mkdirSync(join(beta.home, "Projects", "other"), { recursive: true });
  writeFileSync(join(beta.home, "Projects", "app", "a.txt"), "A");
  writeFileSync(join(beta.home, "Projects", "other", "b.txt"), "B");
  const remote = (session = SESSION) => ({
    holder: new RemoteHolder({ transport: cluster!.net.endpoint(studio.device), device: beta.device, computer: () => "Beta" }),
    call: { as: { kind: "session" as const, sessionId: session, sessionKind: "bot" as const, bot: "alpha" }, level: "automatic" as Level },
  });
  return { studio, beta, remote, reviewed, revokeStudio, grants: beta.node.holder.mountGrants };
}

describe("tree.renew on the holder", () => {
  test("(1)(2) the same environment and session renew a live command grant: only its expiry moves, to now plus the cap; its writes pass past the old expiry, outside its folder still refused; nothing judged again", async () => {
    const w = await pair();
    if (!w) return;
    const { holder, call } = w.remote();
    const g = (await holder.grant(["home/Beta/Projects/app"], "make", { ...call, ttlMs: 400 })).grants[0]!;
    const judged = [...w.reviewed];
    const before = Date.now();
    const r = await holder.renew(g.grant, call);
    expect(r.expiresAt).toBeGreaterThanOrEqual(before + MOUNT_GRANT_MAX_MS);
    expect(r.expiresAt).toBeLessThanOrEqual(Date.now() + MOUNT_GRANT_MAX_MS);
    await Bun.sleep(500);
    const mount = { ...call, grant: g.grant, noCard: true };
    await holder.writeAt("home/Beta/Projects/app/a.txt", 0, { encoding: "utf8", text: "Z" }, mount);
    expect(readFileSync(join(w.beta.home, "Projects", "app", "a.txt"), "utf8")).toBe("Z");
    expect((await outcome(holder.writeAt("home/Beta/Projects/other/b.txt", 0, { encoding: "utf8", text: "x" }, mount))).startsWith("refused:")).toBe(true);
    expect(readFileSync(join(w.beta.home, "Projects", "other", "b.txt"), "utf8")).toBe("B");
    // No reviewer, no card: the renewal judged nothing.
    expect(w.reviewed).toEqual(judged);
  });

  test("(2) never past now plus the cap, however long the grant was asked for", async () => {
    const w = await pair();
    if (!w) return;
    const { holder, call } = w.remote();
    const g = (await holder.grant(["home/Beta/Projects/app"], "make", { ...call, ttlMs: 3_600_000 })).grants[0]!;
    expect(g.expiresAt).toBeLessThanOrEqual(Date.now() + MOUNT_GRANT_MAX_MS);
    const r = await holder.renew(g.grant, call);
    expect(r.expiresAt).toBeLessThanOrEqual(Date.now() + MOUNT_GRANT_MAX_MS);
  });

  test("(1) another session's, an ended, an unknown and an expired grant: one refusal, the same for each", async () => {
    const w = await pair();
    if (!w) return;
    const { holder, call } = w.remote();
    const live = (await holder.grant(["home/Beta/Projects/app"], "make", call)).grants[0]!;
    const other = w.remote("s_other");
    const ended = (await holder.grant(["home/Beta/Projects/other"], "make", call)).grants[0]!;
    await holder.ungrant(ended.grant);
    const short = (await holder.grant(["home/Beta/Projects/other"], "make", { ...call, ttlMs: 200 })).grants[0]!;
    await Bun.sleep(300);
    const got = [
      ["another session's", await outcome(other.holder.renew(live.grant, other.call))],
      ["ended", await outcome(holder.renew(ended.grant, call))],
      ["unknown", await outcome(holder.renew("mg_00000000000000000000000000000000", call))],
      ["expired", await outcome(holder.renew(short.grant, call))],
    ];
    for (const [what, o] of got) expect([what, o]).toEqual([what, REFUSED]);
    // The live grant itself is untouched by the refused asks and still renews for its own session.
    expect(await outcome(holder.renew(live.grant, call))).toBe("ok");
  });

  test("(3) the holder's level lowered after a renewal: the renewed grant's writes are refused at once", async () => {
    const w = await pair();
    if (!w) return;
    const { holder, call: original } = w.remote();
    // Read only is a coding-session level. Keep the same grant and refusal checks.
    const call = { ...original, as: { kind: "session" as const, sessionId: original.as.sessionId, sessionKind: "coding" as const } };
    const g = (await holder.grant(["home/Beta/Projects/app"], "make", call)).grants[0]!;
    await holder.renew(g.grant, call);
    await w.beta.node.registry.setLevel("Beta", "read-only", { via: "terminal" });
    expect((await outcome(holder.writeAt("home/Beta/Projects/app/a.txt", 0, { encoding: "utf8", text: "x" }, { ...call, grant: g.grant, noCard: true }))).startsWith("refused:")).toBe(true);
    expect(readFileSync(join(w.beta.home, "Projects", "app", "a.txt"), "utf8")).toBe("A");
  });

  test("(3) the asking session's end (its tree.ungrant) after a renewal: gone, writes and renewals refused", async () => {
    const w = await pair();
    if (!w) return;
    const { holder, call } = w.remote();
    const g = (await holder.grant(["home/Beta/Projects/app"], "make", call)).grants[0]!;
    await holder.renew(g.grant, call);
    await holder.ungrant(g.grant);
    expect(await outcome(holder.renew(g.grant, call))).toBe(REFUSED);
    expect((await outcome(holder.writeAt("home/Beta/Projects/app/a.txt", 0, { encoding: "utf8", text: "x" }, { ...call, grant: g.grant, noCard: true }))).startsWith("refused:")).toBe(true);
  });

  test("(3) the link ending (the asking engine killed) after a renewal: the holder drops the renewed grant at once, and it can't be renewed again", async () => {
    const w = await pair();
    if (!w) return;
    const { holder, call } = w.remote();
    const g = (await holder.grant(["home/Beta/Projects/app"], "make", call)).grants[0]!;
    await holder.renew(g.grant, call);
    expect(w.grants.size).toBe(1);
    w.studio.node.close();
    await cluster!.net.endpoint(w.studio.device).close();
    await until(() => w.grants.size === 0, 3_000, "Beta dropping the dead engine's renewed grant");
    expect(() => w.grants.renew(g.grant, { kind: "peer", device: w.studio.device, sessionId: SESSION })).toThrow(RENEW_REFUSED);
  });

  test("(3) the pairing ended (Studio revoked on Beta) after a renewal: renewals and writes refused", async () => {
    const w = await pair({ devices: true });
    if (!w) return;
    const { holder, call } = w.remote();
    const g = (await holder.grant(["home/Beta/Projects/app"], "make", call)).grants[0]!;
    await holder.renew(g.grant, call);
    await w.revokeStudio!();
    expect((await outcome(holder.renew(g.grant, call))).startsWith("ok")).toBe(false);
    expect((await outcome(holder.writeAt("home/Beta/Projects/app/a.txt", 0, { encoding: "utf8", text: "x" }, { ...call, grant: g.grant, noCard: true }))).startsWith("ok")).toBe(false);
    expect(readFileSync(join(w.beta.home, "Projects", "app", "a.txt"), "utf8")).toBe("A");
    console.log(`mount-grant-renew: after the revocation Beta holds ${w.grants.size} grant(s), none of which any call from Studio reaches`);
  });

  test("(3) the holder's engine ending after a renewal: nothing rides the renewed grant, no renewal is served", async () => {
    const w = await pair();
    if (!w) return;
    const { holder, call } = w.remote();
    const g = (await holder.grant(["home/Beta/Projects/app"], "make", call)).grants[0]!;
    await holder.renew(g.grant, call);
    w.beta.node.close();
    expect(await outcome(holder.renew(g.grant, call))).not.toBe("ok");
    expect(await outcome(holder.writeAt("home/Beta/Projects/app/a.txt", 0, { encoding: "utf8", text: "x" }, { ...call, grant: g.grant, noCard: true }))).not.toBe("ok");
    expect(readFileSync(join(w.beta.home, "Projects", "app", "a.txt"), "utf8")).toBe("A");
    // A holder started anew keeps no grant (they are never on disk).
    expect(() => new MountGrants({ os: "macos", now: Date.now }).renew(g.grant, { kind: "peer", device: w.studio.device, sessionId: SESSION })).toThrow(RENEW_REFUSED);
  });
});

describe("MountGrants.renew on its own", () => {
  test("another device's ask and a file's grant: the same one refusal; the expiry moves only for its own", () => {
    let now = 1_000;
    const g = new MountGrants({ os: "linux", now: () => now });
    const cmd = g.add({ device: "d1", session: "s1", real: "/h/p", folder: "home/B/p", level: "automatic" });
    const file = g.add({ device: "d1", session: "s1", real: "/h/p", folder: "home/B/p/f", level: "automatic", file: ["/h/p/f"] });
    const mine = { kind: "peer" as const, device: "d1", sessionId: "s1" };
    expect(() => g.renew(cmd.id, { kind: "peer", device: "d2", sessionId: "s1" })).toThrow(RENEW_REFUSED);
    expect(() => g.renew(file.id, mine)).toThrow(RENEW_REFUSED);
    expect(() => g.renew(cmd.id, { kind: "core" })).toThrow(RENEW_REFUSED);
    now += 60_000;
    expect(g.renew(cmd.id, mine)).toBe(now + MOUNT_GRANT_MAX_MS);
    // Its folder, level, device and session stay as granted: a change outside is still refused.
    expect(() => g.check(cmd.id, mine, ["/h/q/x"], "edit", "automatic")).toThrow();
    g.check(cmd.id, mine, ["/h/p/x"], "edit", "automatic");
  });
});

describe("(4) the asking side against a real holder", () => {
  /** Timers the test fires by hand, in the order they were set (`n` of them, whatever their wait). */
  function manual() {
    const q: (() => void)[] = [];
    let next = 0;
    const timers: Timers = { set: (fn) => q.push(fn), clear: (h) => { q[(h as number) - 1] = () => {}; } };
    const fire = async (n: number) => {
      for (let k = 0; k < n && next < q.length; k++) { const fn = q[next]!; q[next++] = () => {}; fn(); await Bun.sleep(50); }
    };
    return { timers, fire };
  }

  async function job(w: NonNullable<Awaited<ReturnType<typeof pair>>>) {
    const { holder, call } = w.remote();
    const told: string[] = [];
    const m = manual();
    const writes = new MountWrites({
      os: "linux", on: () => true, folders: () => ["Beta"], isFolder: async (_s, p) => p === "home/Beta/Projects/app",
      grant: (_s, _c, folders, command) => holder.grant(folders, command, call),
      ungrant: (_c, g) => holder.ungrant(g),
      renew: (_s, _c, g) => holder.renew(g, call),
      tell: (_s, line) => told.push(line), now: Date.now, timers: m.timers,
    });
    const command = "make -C home/Beta/Projects/app &";
    writes.tasksNow(SESSION, [T1]);
    await writes.before({ session: SESSION, scratch: "/s", toolUseId: "t1", command, signal: new AbortController().signal });
    const taken = writes.take(SESSION, "t1", command);
    await writes.after({ session: SESSION, toolUseId: "t1", command, result: `[exit 0]\nProcesses this command started are still running. They are background task ${T1} (output_file: /t/${T1}.output); task_stop stops them.` });
    return { writes, told, fire: m.fire, grant: taken[0]!.id, holder, call };
  }

  test("an older holder (no tree.renew): it answers not_found, and the bot is told it runs an older MOSS", async () => {
    const w = await pair();
    if (!w) return;
    const j = await job(w);
    // Beta as a MOSS from before tree.renew: the method isn't served.
    cluster!.net.endpoint(w.beta.device).handle("tree.renew", async () => ({}))();
    expect((await outcome(j.holder.renew(j.grant, j.call))).startsWith("not_found:")).toBe(true);
    // The renewal's time, then the failed grant's expiry.
    await j.fire(2);
    expect(j.told).toEqual([`Beta's write access to home/Beta/Projects/app for background task ${T1} ended after 15 min; Beta runs an older MOSS that can't extend it.`]);
  });

  test("a holder that refuses the renewal (the grant ended there): refused, and the bot is told so", async () => {
    const w = await pair();
    if (!w) return;
    const j = await job(w);
    w.grants.drop(j.grant, w.studio.device);
    expect(await outcome(j.holder.renew(j.grant, j.call))).toBe(REFUSED);
    await j.fire(2);
    expect(j.told).toEqual([`Beta's write access to home/Beta/Projects/app for background task ${T1} ended after 15 min; Beta didn't extend it (its level or the link to it changed since).`]);
  });

  test("a holder that renews: no sentence, the grant's expiry moved on the asking side too", async () => {
    const w = await pair();
    if (!w) return;
    const j = await job(w);
    const was = j.writes.grants.liveOf("s_alpha\0t1\0make -C home/Beta/Projects/app &")[0]!.expiresAt;
    await Bun.sleep(5);
    await j.fire(1);
    expect(j.told).toEqual([]);
    expect(j.writes.grants.liveOf("s_alpha\0t1\0make -C home/Beta/Projects/app &")[0]!.expiresAt).toBeGreaterThan(was);
  });
});
