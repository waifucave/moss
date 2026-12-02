// A bot session's private network namespace (`fence/session-network.ts`), with a fake holder: one namespace per session and
// the same one at each open, the launcher the runtime is given, a failure kept out of the table, and the end of a session.
import { describe, expect, test } from "bun:test";
import { SessionNetworks, type HolderProcess } from "../../src/fence/session-network";
import { LOCAL_PORTS_RUNTIME_MIN, runtimeAtLeast } from "../../src/runtime-sdk/versions";

function fake(over: { fail?: () => boolean } = {}) {
  const log: string[] = [], started: string[] = [], killed: string[] = [], closed: number[] = [];
  let pid = 4000;
  const nets = new SessionNetworks({
    bwrap: "/usr/bin/bwrap", nsenter: "/usr/bin/nsenter", log: (l) => log.push(l),
    startHolder: (): HolderProcess => {
      const n = ++pid;
      started.push(String(n));
      return { ready: async () => { if (over.fail?.()) throw new Error("the holder ended before it was ready"); return n; }, kill: () => killed.push(String(n)) };
    },
    openNamespaces: (p) => ({ user: p * 10, net: p * 10 + 1, name: `net:[${p}]` }),
  });
  return { nets, log, started, killed, closed };
}

describe("a session's network namespace", () => {
  test("one holder per session, the same one at each open; the launcher is nsenter before bubblewrap, both namespaces by descriptor, 'joined'", async () => {
    const f = fake();
    const a = await f.nets.open("s1");
    const again = await f.nets.open("s1");
    const b = await f.nets.open("s2");
    expect(again).toBe(a);
    expect(b?.namespace).not.toBe(a?.namespace);
    expect(f.started.length).toBe(2);
    expect(a?.launcher).toEqual({
      outer: [{ argv: ["/usr/bin/nsenter", "--user=/proc/self/fd/{fd:0}", "--net=/proc/self/fd/{fd:1}", "--preserve-credentials"], fds: [40010, 40011] }],
      bwrap: "/usr/bin/bwrap", networkNamespace: "joined",
    });
  });
  test("closing a session kills its holder once and lets the next open make a new one; closeAll ends every session's", async () => {
    const f = fake();
    await f.nets.open("s1"); await f.nets.open("s2");
    f.nets.close("s1"); f.nets.close("s1");
    await new Promise((r) => setTimeout(r, 5));
    expect(f.killed).toEqual(["4001"]);
    const fresh = await f.nets.open("s1");
    expect(fresh?.namespace).toBe("net:[4003]");
    f.nets.closeAll();
    await new Promise((r) => setTimeout(r, 5));
    expect(f.killed.sort()).toEqual(["4001", "4002", "4003"]);
  });
  test("a holder that can't start gives undefined (said once, the holder killed) and is retried at the next open; no bubblewrap or no nsenter gives undefined", async () => {
    let failing = true;
    const f = fake({ fail: () => failing });
    expect(await f.nets.open("s1")).toBeUndefined();
    expect(await f.nets.open("s1")).toBeUndefined();
    expect(f.log.length).toBe(1);
    expect(f.log[0]).toContain("each command keeps a network namespace of its own");
    expect(f.killed.length).toBe(2);
    failing = false;
    expect(await f.nets.open("s1")).toBeDefined();
    const none = new SessionNetworks({ bwrap: undefined, nsenter: "/usr/bin/nsenter" });
    expect(await none.open("s")).toBeUndefined();
    expect(none.available).toBe(false);
    const noNsenter = new SessionNetworks({ bwrap: "/usr/bin/bwrap", nsenter: undefined });
    expect(await noNsenter.open("s")).toBeUndefined();
    expect(noNsenter.available).toBe(false);
  });
  test("the runtime version gate: this feature needs 0.0.103 or later; an unreadable version is not enough", () => {
    expect(LOCAL_PORTS_RUNTIME_MIN).toBe("0.0.103");
    expect(runtimeAtLeast("0.0.102", "0.0.103")).toBe(false);
    expect(runtimeAtLeast("0.0.103", "0.0.103")).toBe(true);
    expect(runtimeAtLeast("0.1.0", "0.0.103")).toBe(true);
    expect(runtimeAtLeast("1.0.0", "0.9.99")).toBe(true);
    expect(runtimeAtLeast("0.0.99", "0.0.103")).toBe(false);
    expect(runtimeAtLeast("dev", "0.0.103")).toBe(false);
  });
});
