// What starts a plugin's process while its sandbox's profile is worked out apart from the engine's main thread (`readyToStart`): what the process may reach is
// read again right before the start, one turned off meanwhile isn't started, and a session's hooks start in the order of their events.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { darwinDescribe } from "../../../test/helpers/darwin-only";
import { pluginStdioPrepare } from "../../computers/stdio-mcp";
import { HookRunner } from "../../plugins/hook-runner";
import { pluginHookSpawner } from "../../runtime-sdk/turn-loop/plugin-hook-spawn";
import { childRunner } from "../client-builds";
import { fenceFolders, pluginFenceProfile, setPluginFenceReadDenies, type PluginFenceInput } from "../plugin-fence";
import { readyToStart, setProfileThreadForTests, StartsInOrder } from "../plugin-fence-thread";
import { ensurePluginRunFiles, type PluginRunGuard } from "../plugin-run";

afterEach(() => {
  setPluginFenceReadDenies(undefined);
  setProfileThreadForTests();
});

function world(): { base: string; user: string; moss: string; root: string; guard: PluginRunGuard; fence: PluginFenceInput } {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "moss-starts-"))), user = join(base, "user"), moss = join(user, ".moss"), root = join(base, "plugin");
  for (const d of [join(user, "Decks"), join(moss, "run"), root]) mkdirSync(d, { recursive: true });
  writeFileSync(join(root, "server.ts"), "");
  return { base, user, moss, root, guard: { files: ensurePluginRunFiles(join(moss, "run"), { mossHome: moss }), shared: [], fence: { userHome: user } }, fence: { mossHome: moss, userHome: user, read: [root], write: [], exec: "any" } };
}

describe("a start that waits for its profile", () => {
  test("starts with what may be reached right before it, with the profile of that; what a reading took is given back but for the last", async () => {
    const { user, fence } = world(), held: number[] = [];
    let n = 0, picked: string[] = [];
    const asked = readyToStart({ what: "a test", who: "tarot", read: () => { held.push(++n); return { n, fence: { ...fence, picked } }; }, drop: (r) => { held.splice(held.indexOf(r.n), 1); } });
    picked = [join(user, "Decks")];
    setPluginFenceReadDenies(() => [join(user, "Diary")]);
    const { ready, profile } = await asked;
    expect([ready.fence.picked, held]).toEqual([[join(user, "Decks")], [ready.n]]);
    expect(profile).toBe(pluginFenceProfile(ready.fence));
    expect(profile).toContain(join(user, "Diary"));
  }, 30_000);

  test("isn't made once its plugin is turned off, nor when what it may reach never comes to rest; nothing it took stays taken", async () => {
    const { user, fence } = world();
    let on = true, held = 0, n = 0;
    const off = readyToStart({ what: "a test", who: "tarot", read: () => { if (!on) throw new Error("tarot was turned off"); held++; return { fence }; }, drop: () => { held--; } });
    on = false;
    await expect(off).rejects.toThrow("tarot was turned off");
    const never = readyToStart({ what: "a test", who: "tarot", read: () => { held++; return { fence: { ...fence, picked: [join(user, `${n++}`)] } }; }, drop: () => { held--; } });
    await expect(never).rejects.toMatchObject({ code: "failed", message: "what tarot may reach kept changing as its process started" });
    expect(held).toBe(0);
  }, 30_000);

  test("keeps its place in its session's line, though its profile takes longest; another session's doesn't wait for it, and one given up holds nobody", async () => {
    const { fence } = world(), entry = join(mkdtempSync(join(tmpdir(), "moss-fence-thread-")), "thread.ts");
    // The first asked for takes longest.
    writeFileSync(entry, `self.onmessage = (e) => { const a = () => self.postMessage({ profile: e.data.profile, text: e.data.fence.userHome }); if (e.data.fence.userHome === "/first") { setTimeout(a, 300); } else a(); }; self.postMessage({ ready: true });`);
    setProfileThreadForTests({ entry, answerMs: 10_000 });
    const order = new StartsInOrder(), started: string[] = [];
    const start = async (session: string, userHome: string, fails = false): Promise<void> => {
      const place = order.take(session);
      try {
        await place.turn;
        await readyToStart({ what: "a test", who: "tarot", read: () => { if (fails) throw new Error("off"); return { fence: { ...fence, userHome } }; } });
        started.push(userHome);
      } catch { /* given up */ } finally { place.started(); }
    };
    await Promise.all([start("s1", "/first"), start("s1", "/gone", true), start("s1", "/second"), start("s2", "/other")]);
    expect(started).toEqual(["/other", "/first", "/second"]);
  }, 30_000);
});

darwinDescribe("on a Mac, a plugin turned off while its start waits isn't started", () => {
  test("a hook, by both of its doors; one still on runs", async () => {
    const { moss, root, guard } = world(), ran = join(fenceFolders(moss, "tarot", "hook-tarot").tmp, "ran");
    let on = true;
    const spec = { pluginId: "tarot", command: `echo x > ${JSON.stringify(ran)}`, cwd: root };
    const runner = new HookRunner(guard, { on: () => on });
    const first = runner.run(spec, { event: "pre-tool", sessionId: "s1", pluginId: "tarot", ts: 1 });
    on = false;
    expect([await first, existsSync(ran)]).toEqual([{ status: "ok", stdout: "" }, false]);
    const door = pluginHookSpawner({ guard, pluginRoot: () => root, on: () => on });
    const ask = { command: spec.command, cwd: root, env: { PATH: "/usr/bin:/bin" }, stdin: "", timeoutMs: 10_000, who: { caller: { kind: "session" as const, sessionId: "s1", sessionKind: "coding" as const }, hook: "h", pluginId: "tarot" } };
    on = true;
    const second = door.run(ask);
    on = false;
    expect([await second, existsSync(ran)]).toEqual([{ kind: "refused", reason: "the plugin was turned off" }, false]);
    on = true;
    expect([(await runner.run(spec, { event: "pre-tool", sessionId: "s1", pluginId: "tarot", ts: 1 })).status, existsSync(ran)]).toEqual(["ok", true]);
    expect(await door.run(ask)).toMatchObject({ kind: "exited", code: 0 });
  }, 60_000);

  test("a stdio server; one still on gets a folder picked meanwhile", async () => {
    const { user, moss, root, guard } = world();
    let state = "active", picks: string[] = [];
    const prepare = pluginStdioPrepare({
      guard: { ...guard, picked: () => ({ read: picks, write: [] }) },
      registry: { entries: () => [{ pluginId: "tarot", state, ref: "tarot/mcpServers/srv", value: { type: "stdio", name: "srv", command: "bun", args: ["server.ts"] } }], get: () => ({ id: "tarot", folder: root }) } as never,
      dataDir: () => join(moss, "plugin-data", "tarot"), settings: () => ({ account: {}, device: {} }), secrets: () => ({ get: async () => null }), secretFiles: { write: () => "", release: () => {} } as never,
    });
    const first = prepare("tarot", "srv");
    // (Its secrets are fetched first: turned off once its profile is being worked out.)
    await new Promise((r) => setTimeout(r, 0));
    state = "off";
    await expect(first).rejects.toThrow("tarot has no stdio MCP server srv here");
    state = "active";
    const second = prepare("tarot", "srv");
    picks = [join(user, "Decks")];
    const spec = await second;
    expect(spec.config.args!.join("\n")).toContain(join(user, "Decks"));
    spec.release();
  }, 60_000);

  test("a build of its window's part", async () => {
    const { base, user, moss, root } = world(), stop = new AbortController(), outDir = join(base, "out");
    mkdirSync(outDir);
    writeFileSync(join(root, "client.tsx"), "export const a = 1;");
    const run = childRunner({ mossHome: moss, userHome: user, bun: process.execPath });
    const first = run({ root, entry: "client.tsx", outDir } as never, stop.signal);
    stop.abort();
    expect(await first).toEqual({ ok: false, message: "the build was stopped: the plugin changed" });
  }, 60_000);
});
