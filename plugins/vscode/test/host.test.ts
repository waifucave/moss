// The host half: what a panel's open asks of the engine (which server, which arguments and environment), the page it gets
// back, the session on another computer, a system with no build, the lease and the 15-minute stop, with a fake `outside`
// and a fake clock. No server starts and nothing is fetched: the server is the release's own file (`staged:`).
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EditorHost, type EditorHostApi, type EditorWorld } from "../host/index";
import type { IdleClock } from "../host/idle";
import type { OpenAnswer } from "../shared/protocol";

function fakeClock(): IdleClock & { advance(ms: number): void } {
  let now = 5_000_000;
  let next = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    now: () => now,
    setTimeout: (fn, ms) => { const id = next++; timers.set(id, { at: now + ms, fn }); return id; },
    clearTimeout: (h) => void timers.delete(h as number),
    advance(ms) {
      const end = now + ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (due === undefined) break;
        timers.delete(due[0]);
        now = Math.max(now, due[1].at);
        due[1].fn();
      }
      now = end;
    },
  };
}

interface Served { program: string; args: readonly string[]; opts: { env?: Readonly<Record<string, string>>; name?: string } }

function setup(o: { platform?: string; arch?: string; computer?: string; data?: string | undefined; failServe?: string } = {}) {
  const clock = fakeClock();
  const served: Served[] = [];
  const stopped: string[] = [];
  /** The engine's supervisor in small: a running server answers as it is; one that isn't running is started on a fresh token. */
  let running = false;
  let starts = 0;
  const api: EditorHostApi = {
    plugin: { computer: o.computer ?? "Mac" },
    outside: {
      serve: async (program, args = [], opts = {}) => {
        if (o.failServe !== undefined) throw new Error(o.failServe);
        served.push({ program, args, opts });
        if (!running) { running = true; starts++; }
        return { url: "http://127.0.0.1:43111", token: starts === 1 ? "tok/en+1" : `tok/en+${starts}` };
      },
      stop: async (name) => void stopped.push(name),
    },
    storage: { dataFolder: "data" in o ? o.data : "/Users/me/.moss/plugin-data/vscode" },
  };
  const world: EditorWorld = { platform: o.platform ?? "darwin", arch: o.arch ?? "arm64", userHome: "/Users/me", clock };
  return { host: new EditorHost(api, world), clock, served, stopped, kill: () => { running = false; } };
}

describe("a panel opens", () => {
  test("it serves its server (a file MOSS shipped, no fetch) with the arguments and environment, and answers the page on the session's folder", async () => {
    const { host, served } = setup();
    const answer = await host.open({ lease: "p1", computer: "Mac", root: "home/Mac/proj/my app" });
    expect(served).toHaveLength(1);
    expect(served[0]!.program).toBe("staged:server/node");
    expect(served[0]!.args).toEqual([
      "out/server-main.js", "--host", "${host}", "--port", "${port}", "--connection-token-file", "${tokenFile}",
      "--accept-server-license-terms", "--telemetry-level", "off", "--server-data-dir", "/Users/me/.moss/plugin-data/vscode/server",
    ]);
    expect(served[0]!.opts).toMatchObject({ env: { MOSS_EDITOR_FRAMED: "1" }, name: "editor" });
    expect(answer).toEqual({ kind: "ready", server: "http://127.0.0.1:43111", src: "http://127.0.0.1:43111/?tkn=tok%2Fen%2B1&folder=%2FUsers%2Fme%2Fproj%2Fmy%20app", page: "http://127.0.0.1:43111/?folder=%2FUsers%2Fme%2Fproj%2Fmy%20app" });
  });

  test("on Windows the data folder is a Windows path and the server's data folder is joined to it with backslashes", async () => {
    const t = setup({ platform: "win32", arch: "x64", data: "C:\\Users\\me\\.moss\\plugin-data\\vscode" });
    // (The editor makes a folder in it. Elsewhere than on Windows that path is a name in the folder the test runs in: not in the plugin's own.)
    const was = process.cwd(), away = mkdtempSync(join(tmpdir(), "moss-editor-"));
    process.chdir(away);
    try { await t.host.open({ lease: "p", computer: "Mac", root: "home/Mac/proj" }); } finally { process.chdir(was); rmSync(away, { recursive: true, force: true }); }
    const args = t.served[0]!.args;
    expect(args[args.indexOf("--server-data-dir") + 1]).toBe("C:\\Users\\me\\.moss\\plugin-data\\vscode\\server");
  });

  test("each system serves its own entry: Linux on x64 and arm64, Windows with node.exe", async () => {
    const linux = setup({ platform: "linux", arch: "x64" });
    await linux.host.open({ lease: "p", computer: "Mac", root: "home/Mac" });
    expect(linux.served[0]!.program).toBe("staged:server/node");
    const arm = setup({ platform: "linux", arch: "arm64" });
    await arm.host.open({ lease: "p", computer: "Mac", root: "home/Mac" });
    expect(arm.served[0]!.program).toBe("staged:server/node");
    const win = setup({ platform: "win32", arch: "x64" });
    await win.host.open({ lease: "p", computer: "Mac", root: "home/Mac/proj" });
    expect(win.served[0]!.program).toBe("staged:server/node");
    expect(win.served[0]!.opts.name).toBe("editor");
  });

  test("a second panel gets the same server again (the engine answers the running one)", async () => {
    const { host, served } = setup();
    const a = await host.open({ lease: "p1", computer: "Mac", root: "home/Mac/a" });
    const b = await host.open({ lease: "p2", computer: "Mac", root: "home/Mac/b" });
    expect(a.kind).toBe("ready");
    expect(b.kind).toBe("ready");
    expect(served.map((s) => s.opts.name)).toEqual(["editor", "editor"]);
    expect(host.panels()).toBe(2);
  });

  test("a session on another computer gets the line's computer, and no server is started", async () => {
    const { host, served } = setup();
    const answer = await host.open({ lease: "p1", computer: "Studio PC", root: "home/Studio PC/proj" });
    expect(answer).toEqual({ kind: "elsewhere", computer: "Studio PC" });
    expect(served).toEqual([]);
    expect(host.panels()).toBe(0);
  });

  test("the computer's name is matched without regard to case", async () => {
    const { host } = setup({ computer: "MacBook" });
    expect((await host.open({ lease: "p1", computer: "macbook", root: "home/macbook/x" })).kind).toBe("ready");
  });

  test("a system the editor is not built for is told so, and nothing starts", async () => {
    const { host, served } = setup({ platform: "darwin", arch: "x64" });
    expect(await host.open({ lease: "p1", computer: "Mac", root: "home/Mac" })).toEqual({ kind: "unsupported", system: "darwin-x64" });
    expect(served).toEqual([]);
  });

  test("a start that fails is answered in the engine's words", async () => {
    const { host } = setup({ failServe: "the editor did not answer on its port" });
    expect(await host.open({ lease: "p1", computer: "Mac", root: "home/Mac" })).toEqual({ kind: "failed", message: "the editor did not answer on its port" });
  });

  test("a session with no known folder opens the editor with none, and a call with no name for the panel is refused", async () => {
    const { host } = setup();
    expect(await host.open({ lease: "p1" })).toEqual({ kind: "ready", server: "http://127.0.0.1:43111", src: "http://127.0.0.1:43111/?tkn=tok%2Fen%2B1", page: "http://127.0.0.1:43111/" });
    expect((await host.open({})).kind).toBe("failed");
    expect((await host.open(undefined)).kind).toBe("failed");
  });

  test("with no data folder of its own it says so", async () => {
    const { host } = setup({ data: undefined });
    const answer = (await host.open({ lease: "p1", computer: "Mac", root: "home/Mac" })) as Extract<OpenAnswer, { kind: "failed" }>;
    expect(answer.kind).toBe("failed");
    expect(answer.message).toContain("folder");
  });
});

describe("a server that is gone while a panel is open", () => {
  const open = { lease: "p1", computer: "Mac", root: "home/Mac/proj" };

  test("a beat finds it running and answers the same page", async () => {
    const { host } = setup();
    const a = await host.open(open);
    const b = await host.beat(open);
    expect(b).toEqual(a);
  });

  test("a beat finds it gone (the host half stopped and took it with it), serves it again and answers the new page", async () => {
    const { host, kill, served } = setup();
    const a = (await host.open(open)) as Extract<OpenAnswer, { kind: "ready" }>;
    kill();
    const b = (await host.beat(open)) as Extract<OpenAnswer, { kind: "ready" }>;
    expect(b.kind).toBe("ready");
    expect(b.src).not.toBe(a.src);
    expect(b.src).toBe("http://127.0.0.1:43111/?tkn=tok%2Fen%2B2&folder=%2FUsers%2Fme%2Fproj");
    expect(served).toHaveLength(2);
    expect(host.panels()).toBe(1);
  });

  test("a host half started again, which has never seen the panel, takes its beat as an open", async () => {
    const first = setup();
    await first.host.open(open);
    first.kill();
    const again = new EditorHost(
      { plugin: { computer: "Mac" }, outside: { serve: async () => ({ url: "http://127.0.0.1:43111", token: "new" }), stop: async () => {} }, storage: { dataFolder: "/d" } },
      { platform: "darwin", arch: "arm64", userHome: "/Users/me", clock: first.clock },
    );
    expect(await again.beat(open)).toMatchObject({ kind: "ready", src: "http://127.0.0.1:43111/?tkn=new&folder=%2FUsers%2Fme%2Fproj" });
    expect(again.panels()).toBe(1);
  });
});

describe("the lease and the stop", () => {
  const MIN = 60_000;

  test("the server is stopped by name 15 minutes after the last panel closed", async () => {
    const { host, clock, stopped } = setup();
    await host.open({ lease: "p1", computer: "Mac", root: "home/Mac" });
    for (let i = 0; i < 40; i++) {
      clock.advance(30_000);
      await host.beat({ lease: "p1", computer: "Mac", root: "home/Mac" });
    }
    host.release({ lease: "p1" });
    clock.advance(15 * MIN - 1);
    expect(stopped).toEqual([]);
    clock.advance(1);
    expect(stopped).toEqual(["editor"]);
  });

  test("a panel that beats keeps it, and one that went away without closing does not", async () => {
    const { host, clock, stopped } = setup();
    await host.open({ lease: "p1", computer: "Mac", root: "home/Mac" });
    for (let i = 0; i < 100; i++) {
      clock.advance(30_000);
      expect((await host.beat({ lease: "p1", computer: "Mac", root: "home/Mac" })).kind).toBe("ready");
    }
    expect(stopped).toEqual([]);
    clock.advance(90_000 + 15 * MIN);
    expect(stopped).toEqual(["editor"]);
  });

  test("the count starts when the host half does: no panel ever opens and the server a restart found running is stopped", () => {
    const { clock, stopped } = setup();
    clock.advance(15 * MIN);
    expect(stopped).toEqual(["editor"]);
  });

  test("a system with no build never asks the engine to stop anything", () => {
    const { clock, stopped } = setup({ platform: "freebsd", arch: "x64" });
    clock.advance(60 * MIN);
    expect(stopped).toEqual([]);
  });

  test("closing the host half cancels the stop", () => {
    const { host, clock, stopped } = setup();
    host.close();
    clock.advance(60 * MIN);
    expect(stopped).toEqual([]);
  });

  test("a beat with no name is not a beat", async () => {
    const { host } = setup();
    expect((await host.beat({})).kind).toBe("failed");
    expect((await host.beat(null)).kind).toBe("failed");
  });
});

describe("the editor's look", () => {
  test("a panel's open writes the look as the server's machine settings in the plugin's data folder, once; a later call with the same look writes nothing", async () => {
    const { mkdtempSync, readFileSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const data = mkdtempSync(join(tmpdir(), "moss-editor-look-"));
    try {
      const t = setup({ data });
      const settings = { "workbench.colorTheme": "Default Light Modern", "workbench.colorCustomizations": { "editor.background": "#FFFFFF" } };
      expect((await t.host.open({ lease: "p1", computer: "Mac", root: "home/Mac/proj", look: settings })).kind).toBe("ready");
      const file = join(data, "server", "data", "Machine", "settings.json");
      // MOSS's colours are scoped to MOSS's theme, by its id now and its old name.
      expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ ...settings, "workbench.colorCustomizations": { "[Light Modern][Default Light Modern]": { "editor.background": "#FFFFFF" } } });
      expect(t.host.look({ settings })).toEqual({ written: false });
      const dark = { ...settings, "workbench.colorTheme": "Default Dark Modern" };
      expect(t.host.look({ settings: dark })).toEqual({ written: true });
      expect(JSON.parse(readFileSync(file, "utf8"))["workbench.colorTheme"]).toBe("Default Dark Modern");
      // A look that isn't an object is ignored.
      expect(t.host.look({ settings: "no" })).toEqual({ written: false });
    } finally {
      rmSync(data, { recursive: true, force: true });
    }
  });

  test("the person's own settings win: a look key they set is left out of the machine settings, the rest stays MOSS's, and their file is never written", async () => {
    const { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const data = mkdtempSync(join(tmpdir(), "moss-editor-look-"));
    try {
      const userDir = join(data, "server", "data", "User");
      const machine = join(data, "server", "data", "Machine", "settings.json");
      mkdirSync(join(data, "server", "data", "Machine"), { recursive: true });
      // An install from before: the plugin's look over the whole file, and a machine key that isn't the look's.
      writeFileSync(machine, JSON.stringify({ "editor.minimap.enabled": false, "workbench.colorTheme": "Default Light Modern", "remote.downloadExtensionsLocally": true }));
      mkdirSync(userDir, { recursive: true });
      const own = `{\n  // mine\n  "editor.minimap.enabled": true,\n  "workbench.colorTheme": "Solarized Dark",\n}\n`;
      writeFileSync(join(userDir, "settings.json"), own);
      const t = setup({ data });
      const look = { "workbench.colorTheme": "Default Light Modern", "editor.minimap.enabled": false, "workbench.startupEditor": "none", "workbench.colorCustomizations": { "editor.background": "#FFFFFF" } };
      expect((await t.host.open({ lease: "p1", computer: "Mac", root: "home/Mac/proj", look })).kind).toBe("ready");
      const m = JSON.parse(readFileSync(machine, "utf8")) as Record<string, unknown>;
      expect(Object.hasOwn(m, "editor.minimap.enabled")).toBe(false);
      expect(Object.hasOwn(m, "workbench.colorTheme")).toBe(false);
      expect(m["workbench.startupEditor"]).toBe("none");
      expect(m["remote.downloadExtensionsLocally"]).toBe(true);
      expect(readFileSync(join(userDir, "settings.json"), "utf8")).toBe(own);
      // A file that doesn't parse (mid-edit): the last whole read stands, nothing changes.
      writeFileSync(join(userDir, "settings.json"), `{ "editor.minimap.enabled": tru`);
      expect(t.host.look({ settings: look })).toEqual({ written: false });
      // The person takes the minimap back off by removing their key: MOSS's value again.
      writeFileSync(join(userDir, "settings.json"), `{ "workbench.colorTheme": "Solarized Dark" }`);
      expect(t.host.look({ settings: look })).toEqual({ written: true });
      expect((JSON.parse(readFileSync(machine, "utf8")) as Record<string, unknown>)["editor.minimap.enabled"]).toBe(false);
      t.host.close();
    } finally {
      rmSync(data, { recursive: true, force: true });
    }
  });

  test("a setting the person saves while the editor is open is theirs at once: the watch writes the machine settings again, once", async () => {
    const { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const data = mkdtempSync(join(tmpdir(), "moss-editor-look-"));
    try {
      const t = setup({ data });
      const look = { "workbench.colorTheme": "Default Dark Modern", "editor.minimap.enabled": false };
      expect(t.host.look({ settings: look })).toEqual({ written: true });
      const machine = join(data, "server", "data", "Machine", "settings.json");
      const userDir = join(data, "server", "data", "User");
      mkdirSync(userDir, { recursive: true });
      writeFileSync(join(userDir, "settings.json"), `{ "editor.minimap.enabled": true }`);
      const read = () => JSON.parse(readFileSync(machine, "utf8")) as Record<string, unknown>;
      for (let i = 0; i < 100 && Object.hasOwn(read(), "editor.minimap.enabled"); i++) {
        await new Promise((r) => setTimeout(r, 20));
        t.clock.advance(200);
      }
      expect(Object.hasOwn(read(), "editor.minimap.enabled")).toBe(false);
      expect(read()["workbench.colorTheme"]).toBe("Default Dark Modern");
      // Nothing loops: the result is the same, so a further look writes nothing.
      expect(t.host.look({ settings: look })).toEqual({ written: false });
      t.host.close();
    } finally {
      rmSync(data, { recursive: true, force: true });
    }
  });

  test("a save landing right after the host half starts is applied without waiting for the 30-second beat", async () => {
    const { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const data = mkdtempSync(join(tmpdir(), "moss-editor-look-"));
    try {
      // An install from before: the editor's user folder is there when the host half starts, so the watch starts with it.
      const userDir = join(data, "server", "data", "User");
      mkdirSync(userDir, { recursive: true });
      const t = setup({ data });
      expect(t.host.look({ settings: { "editor.minimap.enabled": false, "workbench.startupEditor": "none" } })).toEqual({ written: true });
      // The person's save, at once: no beat comes (the clock moves under 30 s in all).
      writeFileSync(join(userDir, "settings.json"), `{ "editor.minimap.enabled": true }`);
      const machine = join(data, "server", "data", "Machine", "settings.json");
      const read = () => JSON.parse(readFileSync(machine, "utf8")) as Record<string, unknown>;
      for (let i = 0; i < 50 && Object.hasOwn(read(), "editor.minimap.enabled"); i++) {
        await new Promise((r) => setTimeout(r, 20));
        t.clock.advance(100);
      }
      expect(Object.hasOwn(read(), "editor.minimap.enabled")).toBe(false);
      expect(read()["workbench.startupEditor"]).toBe("none");
      t.host.close();
    } finally {
      rmSync(data, { recursive: true, force: true });
    }
  });
});

test("the workbench reports the front file only to its own folder, then clears it", async () => {
  const { mkdtempSync, writeFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { createHash } = await import("node:crypto");
  const { host, served } = setup({ data: mkdtempSync(join(tmpdir(), "editor-title-")) });
  const session = { lease: "one", computer: "Mac", root: "home/Mac/project" };
  await host.open(session);
  const title = join(served[0]!.opts.env!.MOSS_EDITOR_TITLES!, createHash("sha256").update("/Users/me/project").digest("hex"));
  writeFileSync(title, "readme.md");
  expect(await host.dirty(session)).toMatchObject({ active: "readme.md", dirty: false });
  expect(await host.dirty({ ...session, root: "home/Mac/other" })).not.toHaveProperty("active");
  writeFileSync(title, "");
  expect(await host.dirty(session)).not.toHaveProperty("active");
  host.close();
});
