import { describe, expect, test } from "bun:test";
import { afterAdopt, type DaemonLauncher } from "../src/engine-launch";

function launcherOf(name: string, seen: string[]): DaemonLauncher {
  return {
    status: async () => { seen.push(`${name} status`); return { registered: true }; },
    enable: async () => { seen.push(`${name} enable`); return { ok: true, code: 0, out: "" }; },
    start: async () => { seen.push(`${name} start`); return { ok: true, code: 0, out: "" }; },
  };
}

describe("dialling before the engine is placed (afterAdopt)", () => {
  test("no login command runs before the placement is done, and each runs from the binary named then", async () => {
    const seen: string[] = [];
    let placed: string | undefined;
    let finish: () => void = () => {};
    const adopted = new Promise<void>((r) => { finish = () => { placed = "home"; seen.push("placed"); r(); }; });
    const l = afterAdopt(adopted, () => launcherOf(placed ?? "own", seen));
    const asked = l.start();
    await new Promise((r) => setTimeout(r, 10));
    expect(seen).toEqual([]);
    finish();
    expect(await asked).toEqual({ ok: true, code: 0, out: "" });
    await l.status();
    await l.enable();
    expect(seen).toEqual(["placed", "home start", "home status", "home enable"]);
  });

  test("a placement that failed still lets the start go, from the app's own copy", async () => {
    const seen: string[] = [];
    const l = afterAdopt(Promise.reject(new Error("no")), () => launcherOf("own", seen));
    expect(await l.status()).toEqual({ registered: true });
    expect(seen).toEqual(["own status"]);
  });

  test("the status the placement read is used once, for the first ask; a later ask goes to the binary", async () => {
    const seen: string[] = [];
    const l = afterAdopt(Promise.resolve(), () => launcherOf("home", seen), () => ({ registered: false }));
    expect(await l.status()).toEqual({ registered: false });
    expect(seen).toEqual([]);
    expect(await l.status()).toEqual({ registered: true });
    expect(seen).toEqual(["home status"]);
  });
});
