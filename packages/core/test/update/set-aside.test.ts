// The copy an update set aside goes after the new engine's first full start (update/set-aside.ts). Temp homes and stand-in
// files only; no engine is started.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { ENGINE_INSTALL_LOCK } from "@waifucave/moss-protocol";
import { tryFileLock } from "../../src/lock";
import { engineBinaryPath, engineTreePath, ENGINE_MARKER } from "../../src/update/engine-copy";
import { removeSetAsideEngine, runningPaths, type SetAsideAsk } from "../../src/update/set-aside";

// The real path, as a listing of running programs names files (the Mac's temp folder is a link).
const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-set-aside-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let n = 0;

/** A home as an update leaves it: the new engine in place, the old one and its tree set aside. */
function updated(): { home: string; bin: string; oldTree: string; ask: (more?: Partial<SetAsideAsk>) => SetAsideAsk; lines: string[] } {
  const home = join(root, `home${n++}`);
  const bin = engineBinaryPath(home, "linux"), tree = engineTreePath(home);
  for (const [dir, file] of [[dirname(bin), "moss-core"], [dirname(bin), "moss-core.old"], [join(tree, "x"), "a"], [join(`${tree}.old`, "x"), "a"]] as const) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, file), file);
  }
  writeFileSync(join(home, ENGINE_MARKER), JSON.stringify({ release: "1.2.0", build: "20260102030405", from: "/opt/moss" }));
  const lines: string[] = [];
  const ask = (more: Partial<SetAsideAsk> = {}): SetAsideAsk => ({
    home, release: "1.2.0", build: "20260102030405", execPath: bin, platform: "linux", running: async () => [bin], log: (l) => void lines.push(l), ...more,
  });
  return { home, bin, oldTree: `${tree}.old`, ask, lines };
}

describe("the engine copy an update set aside", () => {
  test("goes once asked: the old engine and its tree, and nothing of the new one", async () => {
    const h = updated();
    expect(await removeSetAsideEngine(h.ask())).toEqual({ kind: "removed", count: 2 });
    expect([existsSync(h.oldTree), existsSync(`${h.bin}.old`), existsSync(`${h.bin}.gone`)]).toEqual([false, false, false]);
    expect([existsSync(h.bin), existsSync(join(engineTreePath(h.home), "x", "a"))]).toEqual([true, true]);
    expect(await removeSetAsideEngine(h.ask())).toEqual({ kind: "nothing" });
  });

  test("stays while a program runs from it, and goes at the next start", async () => {
    const h = updated();
    const outcome = await removeSetAsideEngine(h.ask({ running: async () => [join(h.oldTree, "x", "a")] }));
    expect(outcome).toEqual({ kind: "kept", why: "a program still runs from it" });
    expect([existsSync(h.oldTree), existsSync(`${h.bin}.old`)]).toEqual([true, true]);
    expect((await removeSetAsideEngine(h.ask())).kind).toBe("removed");
  });

  test("stays when the running programs can't be listed", async () => {
    const h = updated();
    expect((await removeSetAsideEngine(h.ask({ running: async () => undefined }))).kind).toBe("kept");
    expect(existsSync(h.oldTree)).toBe(true);
  });

  test("is left to a server's own update", async () => {
    const h = updated();
    writeFileSync(join(h.home, "server-install.json"), "{}");
    expect(await removeSetAsideEngine(h.ask())).toEqual({ kind: "nothing" });
    expect(existsSync(h.oldTree)).toBe(true);
  });

  test("is not touched by an engine that runs from somewhere else, another build, or while an install holds the lock", async () => {
    const h = updated();
    expect(await removeSetAsideEngine(h.ask({ execPath: join(root, "app", "moss-core") }))).toEqual({ kind: "nothing" });
    expect((await removeSetAsideEngine(h.ask({ build: "20270101000000" }))).kind).toBe("kept");
    const lock = tryFileLock(join(h.home, ENGINE_INSTALL_LOCK))!;
    try {
      expect((await removeSetAsideEngine(h.ask())).kind).toBe("kept");
    } finally {
      lock.release();
    }
    expect([existsSync(h.oldTree), existsSync(`${h.bin}.old`)]).toEqual([true, true]);
  });

  test("a removal cut short last time is finished", async () => {
    const h = updated();
    expect((await removeSetAsideEngine(h.ask())).kind).toBe("removed");
    mkdirSync(join(`${engineTreePath(h.home)}.gone`, "x"), { recursive: true });
    expect((await removeSetAsideEngine(h.ask())).kind).toBe("removed");
    expect(existsSync(`${engineTreePath(h.home)}.gone`)).toBe(false);
  });

  test.skipIf(process.platform === "win32")("the listing of running programs names this one", async () => {
    const paths = await runningPaths();
    expect(paths?.some((p) => p.includes("bun"))).toBe(true);
  }, 40_000);
});
