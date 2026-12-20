// A READ RULE ADDED ON THE SERVING COMPUTER WHILE A MOUNT OF IT IS LIVE (`mount/invalidators.ts`): the mounting side's helper keeps attributes,
// listings and small files' data (the 128 KiB of an open, a listing's inline data), none of which a rule changes the stamp of. So:
//   * the serving computer's engine tells every paired computer that runs the core (`tree.readRules`), and each one tells every live
//     mount of it (`mount.invalidate`, all), whichever form the mount is (a session's helper, a command's launcher);
//   * the serving holder judges every request that does reach it (the person's read rules, BR's judge), so what the helper asks again
//     is refused there;
//   * a notice from a computer that isn't a paired core, or from this computer itself, tells nothing; and the helpers' own age cap
//     (Rust `data_has_a_maximum_age`) bounds a notice that never arrives.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MOUNT_NOTIFICATIONS } from "@waifucave/moss-protocol";
import { personReadRules } from "../../src/fence/person-reads";
import { commandSandboxFor, MOUNT_WRITES_RUNTIME_MIN, type CommandSandboxDeps } from "../../src/mount/command-sandbox";
import { setMountSwitchForTest } from "../../src/mount/engine-mounts";
import { mountWiring, type MountWiringOptions } from "../../src/mount/engine-wiring";
import type { FormALink } from "../../src/mount/form-a";
import { MountInvalidators } from "../../src/mount/invalidators";
import { MountError } from "../../src/mount/link";
import { answersFor, makePhone } from "../tree/answer-support";
import { Cluster } from "../tree/cluster-support";

let cluster: Cluster | undefined;
afterEach(() => { cluster?.close(); cluster = undefined; setMountSwitchForTest(undefined); });
const signal = new AbortController().signal;
const caller = (session: string) => ({ as: { kind: "session" as const, sessionId: session, sessionKind: "bot" as const, bot: "luna" }, level: "automatic" as const });
const errno = (p: Promise<unknown>) => p.then(() => "ok", (e: unknown) => (e instanceof MountError ? e.errno : `${(e as { code?: string }).code}`));
const until = async (ok: () => boolean) => { for (let i = 0; i < 200 && !ok(); i++) await Bun.sleep(10); };

describe("the invalidators", () => {
  test("only the named environment's live mounts are told, each once; a removed one and one that throws change nothing for the others", () => {
    const inv = new MountInvalidators();
    const told: string[] = [];
    const offA = inv.add("Beta", () => told.push("beta-1"));
    inv.add("Beta", () => { throw new Error("its helper is gone"); });
    inv.add("Beta", () => told.push("beta-3"));
    inv.add("Gamma", () => told.push("gamma"));
    expect(inv.invalidate("Beta")).toBe(2);
    expect(told).toEqual(["beta-1", "beta-3"]);
    offA();
    expect(inv.invalidate("Beta")).toBe(1);
    expect(inv.invalidate("Nobody")).toBe(0);
    expect(told).toEqual(["beta-1", "beta-3", "beta-3"]);
  });

  test("the notification the helpers take is `mount.invalidate` with every path dropped", () => {
    expect(MOUNT_NOTIFICATIONS["mount.invalidate"].safeParse({ paths: [], all: true }).success).toBe(true);
  });

  test("a command's live mount is registered while its link lives and let go when it closes; the link is told through `invalidate`", async () => {
    const inv = new MountInvalidators();
    let closeIt!: (why: string) => void;
    let told = 0;
    const link = (async (a: { computer: string; point: string }) => {
      const closed = new Promise<string>((r) => { closeIt = r; });
      const l: FormALink = {
        mountId: "m_1", computer: a.computer, point: a.point, stage: { argv: ["/usr/lib/moss/moss-mount"], fds: [7, 8], ready: true },
        mounted: Promise.resolve(true), closed, failure: () => undefined, end: () => {}, invalidate: () => { told++; },
      };
      return l;
    }) as unknown as NonNullable<CommandSandboxDeps["link"]>;
    const deps: CommandSandboxDeps = {
      os: "linux", runtime: MOUNT_WRITES_RUNTIME_MIN, invalidators: inv, link,
      mounts: { attach: () => {}, prepare: async () => [{ computer: "Beta", point: "/s/home/Beta", expect: "1:2,1:3,1:4" }], commandFailed: () => {}, tell: () => {} },
      linux: { mossMount: "/usr/lib/moss/moss-mount", bwrap: "/usr/bin/bwrap" }, requests: () => async () => ({}), writable: () => false,
      fds: { socketpair: () => [0, 0], pipeHolding: () => 0, close: () => {} },
    };
    const c = commandSandboxFor(deps, { id: "b_luna", scratch: "/s" }, () => ({ enabled: true, filesystem: { allowWrite: ["/s"], denyWrite: [], denyRead: [] } }));
    await c.sandboxFor({ command: "cat home/Beta/x", cwd: "/", background: false, attempt: 0, toolUseId: "t1" });
    expect(inv.size).toBe(1);
    expect(inv.invalidate("Beta")).toBe(1);
    expect(told).toBe(1);
    closeIt("the command ended");
    await until(() => inv.size === 0);
    expect(inv.invalidate("Beta")).toBe(0);
    expect(told).toBe(1);
    c.end("test over");
  });
});

describe("two computers: a read rule added on Beta while Studio mounts it", () => {
  test("Beta's engine tells Studio's; the live mounts of Beta drop what they kept; what is asked again is refused by Beta's judge; nothing from this environment itself or an environment that isn't paired changes anything", async () => {
    setMountSwitchForTest({ linux: true });
    const phone = await makePhone();
    cluster = new Cluster();
    // Beta's rules as the person edits them: read now, so a change is seen at the next request, as the daemon's live reader does.
    let deny: string[] = [];
    const studio = await cluster.add("Studio", { answers: () => answersFor(phone), askUser: () => phone.ask });
    const beta = await cluster.add("Beta", {
      answers: () => answersFor(phone), askUser: () => phone.ask, reviewer: () => async () => "safe",
      personReads: (_n, home) => () => personReadRules({ user: deny, userHome: home, sdkHome: join(home, ".moss", "sdk") }),
    });
    await beta.node.registry.setLevel("Beta", "automatic", { via: "terminal" });
    await cluster.join();
    mkdirSync(join(beta.home, "proj"), { recursive: true });
    writeFileSync(join(beta.home, "proj", "a.txt"), "open");
    writeFileSync(join(beta.home, "proj", "diary.txt"), "private");
    // Studio's engine as the daemon wires it: its mounts of Beta are registered with the invalidators; a notice from a computer drops them.
    const inv = new MountInvalidators();
    const dropped: string[] = [];
    inv.add("Beta", () => dropped.push("beta-mount"));
    inv.add("Elsewhere", () => dropped.push("elsewhere-mount"));
    const off = studio.node.onReadRules((computer) => { inv.invalidate(computer); });
    const heardOwn: string[] = [];
    const offOwn = beta.node.onReadRules((computer) => heardOwn.push(computer));
    const opts: MountWiringOptions = {
      os: "linux", mossHome: join(studio.home, ".moss"), invalidators: inv,
      manager: { folders: () => ["Beta"], sessionsOf: () => ["b_luna"], prepare: async () => [], attach: () => {}, commandFailed: () => {}, tell: () => {} },
      tree: { mountReach: (p, c) => studio.node.tree.mountReach(p, c) },
      callerOf: (s) => (s === "b_luna" ? caller(s) : undefined),
      pair: () => ({ mossMount: "/usr/lib/moss/moss-mount", bwrap: "/usr/bin/bwrap" }), runtime: "0.0.103",
      fds: () => ({ socketpair: () => [0, 0], pipeHolding: () => 0, close: () => {} }),
    };
    const w = mountWiring(opts);
    const requests = w.requests("Beta", "b_luna");
    // Before: the file reads through the mount.
    expect(await errno(requests("mount.open", { path: "proj/diary.txt", length: 131072 }, signal))).toBe("ok");
    // The person adds a rule on Beta. Beta's holder judges the next request that reaches it, and its engine tells the others.
    deny = ["Read(~/proj/diary.txt)"];
    await beta.node.readRulesChanged();
    await until(() => dropped.length > 0);
    console.log(`read-rules-invalidate: after the rule on Beta, Studio's live mounts told: ${JSON.stringify(dropped)}; the same open asked again: ${await errno(requests("mount.open", { path: "proj/diary.txt", length: 131072 }, signal))}; an unruled file: ${await errno(requests("mount.open", { path: "proj/a.txt", length: 131072 }, signal))}; Beta heard its own notice: ${JSON.stringify(heardOwn)}`);
    expect(dropped).toEqual(["beta-mount"]);
    expect(await errno(requests("mount.open", { path: "proj/diary.txt", length: 131072 }, signal))).not.toBe("ok");
    expect(await errno(requests("mount.getattr", { path: "proj/a.txt" }, signal))).toBe("ok");
    expect(await errno(requests("mount.open", { path: "proj/a.txt", length: 131072 }, signal))).toBe("ok");
    // This computer's own notice never tells its own mounts of itself; only the others hear.
    expect(heardOwn).toEqual([]);
    off();
    offOwn();
    // Studio's own change is heard by Beta, as Studio.
    const heardByBeta: string[] = [];
    const offB = beta.node.onReadRules((computer) => heardByBeta.push(computer));
    await studio.node.readRulesChanged();
    await until(() => heardByBeta.length > 0);
    expect(heardByBeta).toEqual(["Studio"]);
    offB();
  });
});
