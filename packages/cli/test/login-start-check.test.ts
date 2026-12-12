// `moss-core supervise`'s first step (login-start-check.ts): with no MOSS app installed any more the login item is retired and supervise
// exits 0; asked twice; kept when unknown, on a server's home, or where the check doesn't apply. Over fakes only: nothing here runs
// launchctl, systemctl or schtasks, or starts an engine.
import { describe, expect, test } from "bun:test";
import type { AppPresence } from "@waifucave/moss-core";
import { LOGIN_RECHECK_MS, loginStartCheck, type LoginStartCheckDeps } from "../src/login-start-check";

function fake(o: { applies?: boolean; server?: boolean; seen: AppPresence[]; throws?: boolean }) {
  const calls: string[] = [];
  const lines: string[] = [];
  let i = 0;
  const d: LoginStartCheckDeps = {
    applies: () => o.applies !== false,
    server: () => o.server === true,
    presence: () => {
      if (o.throws) throw new Error("unreadable");
      const presence = o.seen[Math.min(i++, o.seen.length - 1)]!;
      calls.push(`presence ${presence}`);
      return { presence, why: "test" };
    },
    sleep: async (ms) => { calls.push(`sleep ${ms}`); },
    retire: async () => { calls.push("retire"); return { removed: ["a", "b"], failed: [] }; },
    repoint: async () => { calls.push("repoint"); return "written"; },
    log: (l) => lines.push(l),
  };
  return { d, calls, lines };
}

describe("the login start's app check", () => {
  test("no app, then still none 30 s later: the login item is retired, one line said", async () => {
    const f = fake({ seen: ["none", "none"] });
    expect(await loginStartCheck(f.d)).toBe("retired");
    expect(f.calls).toEqual(["presence none", `sleep ${LOGIN_RECHECK_MS}`, "presence none", "retire"]);
    expect(LOGIN_RECHECK_MS).toBe(30_000);
    expect(f.lines.length).toBe(1);
    expect(f.lines[0]).toContain("no MOSS app is installed any more");
  });

  test("an app back within the wait (an update swapping it): supervise runs, nothing retired", async () => {
    const f = fake({ seen: ["none", "present"] });
    expect(await loginStartCheck(f.d)).toBe("run");
    expect(f.calls).not.toContain("retire");
  });

  test("an app installed: runs at once, the host's unit pointed at it", async () => {
    const f = fake({ seen: ["present"] });
    expect(await loginStartCheck(f.d)).toBe("run");
    expect(f.calls).toEqual(["presence present", "repoint"]);
  });

  test("unknown (an app on a disk that isn't there) keeps the item and touches nothing", async () => {
    const f = fake({ seen: ["unknown"] });
    expect(await loginStartCheck(f.d)).toBe("run");
    expect(f.calls).toEqual(["presence unknown"]);
  });

  test("a server install's home, a run the check doesn't apply to, or a check that throws: runs, nothing retired", async () => {
    for (const o of [{ server: true, seen: ["none" as const] }, { applies: false, seen: ["none" as const] }, { throws: true, seen: ["none" as const] }]) {
      const f = fake(o);
      expect(await loginStartCheck(f.d)).toBe("run");
      expect(f.calls).not.toContain("retire");
    }
  });
});
