// The registry's load-time build of a TypeScript client entry (client-builds.ts, client-build-run.ts): what a build
// may read and write, its bounds, the child that runs it, and when the registry asks for one. Temp homes only.
import { afterAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { CLIENT_BARE_IMPORTS, PLUGIN_API_VERSION } from "@waifucave/moss-plugin-sdk";
import { PLUGIN_TEMPLATES, templateFiles } from "@waifucave/moss-plugin-sdk/templates";
import { FakeApprovalBroker } from "../../contracts/fakes/approval-broker";
import { FakeClock } from "../../contracts/fakes/clock";
import { MemorySecretStore } from "../../contracts/fakes/secret-store";
import { pluginRegistryMethods } from "../../plugin-host/registry-methods";
import { uiPluginViews } from "../../plugin-host/ui";
import { childRunner, ClientBuilds, clientBuildsRoot, pluginBuildsDir, wantsClientBuild, type ClientBuildRunner } from "../client-builds";
import { failureReason, OUTSIDE_REASON, runClientBuild, UNBUILT_REASON, type ClientBuildJob } from "../client-build-run";
import { openPluginRegistry } from "../open";

const temps: string[] = [];
const temp = (prefix: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  temps.push(d);
  return d;
};
afterAll(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});
const write = (root: string, files: Record<string, string>) => {
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), body);
  }
};
const TSX = 'import { useState } from "react";\nimport { usePluginApi } from "@waifucave/moss-plugin-sdk/ui";\nexport function Page() { const api = usePluginApi(); const [x] = useState(0); return <p data-x={String(!!api)}>{x}</p>; }\n';
const job = (root: string, o: Partial<ClientBuildJob> = {}): ClientBuildJob => {
  const outDir = temp("moss-cb-out-");
  return { root, entry: "client/index.tsx", outDir, home: homedir(), user: userInfo().username, ...o };
};
const manifest = (id: string, o: Record<string, unknown> = {}) => JSON.stringify({ manifest: 1, id, name: id, version: "1.0.0", engines: { moss: `^${PLUGIN_API_VERSION}` }, client: { entry: "client/index.tsx" }, contributes: { ui: [{ spot: "main", key: id, component: "Page" }] }, ...o });

describe("one build: what it reads and writes (client-build-run.ts)", () => {
  test("a TSX client importing React and the UI SDK builds to one module whose only bare imports are the layer's", async () => {
    const root = temp("moss-cb-");
    write(root, { "client/index.tsx": TSX, "client/part.ts": "export const n = 1;\n" });
    const j = job(root);
    const r = await runClientBuild(j);
    if (!r.ok) throw new Error(r.message);
    expect(r.imports.every((i) => (CLIENT_BARE_IMPORTS as readonly string[]).includes(i))).toBe(true);
    expect(r.imports).toContain("react");
    const text = readFileSync(join(j.outDir, "index.js"), "utf8");
    expect(createHash("sha256").update(text).digest("hex")).toBe(r.sha256);
    expect(readdirSync(j.outDir)).toEqual(["index.js"]);
    // No path of this computer's in it, and no source map.
    expect(text.includes(root) || text.includes(homedir()) || text.includes("sourceMappingURL")).toBe(false);
  });

  test("a folder avatar renderer using the SDK's mouth levels and figure box builds against the layer's one UI SDK", async () => {
    // A third party's renderer gets the same helpers the bundled VRM and Live2D renderers use, from `…/ui` (served by
    // every layer), never a subpath the layer doesn't serve.
    const root = temp("moss-cb-");
    write(root, {
      "client/index.tsx": 'import { LipSync, SpeechRing, frameSource, SHUT, avatarBoxFromRect, useAvatarControl } from "@waifucave/moss-plugin-sdk/ui";\nexport function Avatar() { const c = useAvatarControl(); const ring = new SpeechRing(48000, 0); const lips = new LipSync(frameSource(ring, () => 0)); const w = lips.sample(1 / 60) ?? SHUT; c.setBox(avatarBoxFromRect({ width: 10, height: 10 }, { x: 0, y: 0, width: 10, height: 10 })); return <i data-aa={String(w.aa)} />; }\n',
    });
    const j = job(root);
    const r = await runClientBuild(j);
    if (!r.ok) throw new Error(r.message);
    expect(r.imports.every((i) => (CLIENT_BARE_IMPORTS as readonly string[]).includes(i))).toBe(true);
    expect(r.imports).toContain("@waifucave/moss-plugin-sdk/ui");
    // The helpers come from the layer's copy, not bundled into the plugin's module.
    expect(readFileSync(join(j.outDir, "index.js"), "utf8")).not.toContain("class LipSync");
  });

  test("a macro import fails the build, closed, and nothing of the plugin's runs", async () => {
    const root = temp("moss-cb-");
    const ran = join(root, "ran.txt");
    write(root, {
      "client/mac.ts": `import { writeFileSync } from "node:fs";\nexport function m() { writeFileSync(${JSON.stringify(ran)}, "x"); return 1; }\n`,
      "client/index.tsx": 'import { m } from "./mac.ts" with { type: "macro" };\nexport const v = m();\n',
    });
    const r = await runClientBuild(job(root));
    expect(r.ok).toBe(false);
    expect(existsSync(ran)).toBe(false);
  });

  test("a file from outside the plugin (a relative path, a link, a tsconfig path) fails the build; the message has no absolute path", async () => {
    const outside = temp("moss-cb-outside-");
    write(outside, { "lib.ts": "export const secret = 1;\n" });
    for (const files of [
      { "client/index.tsx": `import { secret } from "${join(outside, "lib.ts")}";\nexport const v = secret;\n` },
      { "client/index.tsx": 'import { secret } from "./lib.ts";\nexport const v = secret;\n', link: "" },
      { "client/index.tsx": 'import { secret } from "@x/lib";\nexport const v = secret;\n', "tsconfig.json": JSON.stringify({ compilerOptions: { baseUrl: ".", paths: { "@x/*": [`${outside}/*`] } } }) },
    ] as Record<string, string>[]) {
      const root = temp("moss-cb-");
      const { link, ...rest } = files;
      write(root, rest);
      if (link !== undefined) symlinkSync(join(outside, "lib.ts"), join(root, "client", "lib.ts"));
      const r = await runClientBuild(job(root));
      expect([files["client/index.tsx"], r.ok]).toEqual([files["client/index.tsx"], false]);
      if (!r.ok) expect([r.message, r.message.includes(root) || r.message.includes(outside)]).toEqual([r.message, false]);
    }
  });

  test("a bare import the layer's map doesn't serve fails with the builder's message; a stylesheet import fails too", async () => {
    const root = temp("moss-cb-");
    write(root, { "client/index.tsx": 'import x from "lodash";\nexport const v = x;\n', "node_modules/lodash/package.json": JSON.stringify({ name: "lodash", main: "index.js" }), "node_modules/lodash/index.js": "module.exports = 1;\n" });
    // lodash is bundled in (the plugin ships it): that is allowed.
    expect((await runClientBuild(job(root))).ok).toBe(true);
    const css = temp("moss-cb-");
    write(css, { "client/index.tsx": 'import "./a.css";\nexport const v = 1;\n', "client/a.css": "p { color: red }\n" });
    const r = await runClientBuild(job(css));
    expect(r.ok ? "" : r.message).toContain("imports code only");
    const missing = temp("moss-cb-");
    write(missing, { "client/index.tsx": 'import x from "left-pad";\nexport const v = x;\n' });
    expect((await runClientBuild(job(missing))).ok).toBe(false);
  });

  test("the bounds: the files read, their bytes, the module's bytes; an entry outside the folder", async () => {
    const root = temp("moss-cb-");
    write(root, { "client/index.tsx": 'import { n } from "./part";\nexport const v = n;\n', "client/part.ts": `export const n = ${JSON.stringify("x".repeat(5000))};\n` });
    expect(await runClientBuild(job(root, { maxInputs: 1 }))).toMatchObject({ ok: false, message: expect.stringContaining("reads at most 1") });
    expect(await runClientBuild(job(root, { maxInputBytes: 100 }))).toMatchObject({ ok: false, message: expect.stringContaining("reads at most 100") });
    expect(await runClientBuild(job(root, { maxOutputBytes: 100 }))).toMatchObject({ ok: false, message: expect.stringContaining("at most 100") });
    expect(await runClientBuild(job(root, { entry: "../x.tsx" }))).toMatchObject({ ok: false, message: expect.stringContaining("isn't a path inside the plugin") });
  });
});

describe("a failed build's reason holds no text from outside the plugin (any OS: the fence off)", () => {
  test("an error in a file outside the plugin is a fixed sentence, never the bundler's words or the file's tokens", async () => {
    const outside = temp("moss-cb-outside-");
    write(outside, { "secret.ts": "export const x = SECRET_TOKEN_4f9a ===;\n" });
    const root = temp("moss-cb-");
    write(root, { "client/index.tsx": `import { x } from "${join(outside, "secret.ts")}";\nexport const v = x;\n` });
    // In this process, unfenced (the non-macOS path), and in an unfenced child.
    const inProcess = await runClientBuild(job(root));
    const child = await childRunner({ mossHome: temp("moss-cb-home-"), bun: process.execPath, fence: false })(job(root), new AbortController().signal);
    for (const r of [inProcess, child]) {
      expect(r).toEqual({ ok: false, message: OUTSIDE_REASON });
    }
    // A bare import that came in from an outside file names nothing either.
    write(outside, { "lib.ts": 'import t from "SECRET_SPEC_77b1";\nexport const y = t;\n' });
    const root2 = temp("moss-cb-");
    write(root2, { "client/index.tsx": `import { y } from "${join(outside, "lib.ts")}";\nexport const v = y;\n` });
    const r2 = await runClientBuild(job(root2));
    expect([r2.ok, r2.ok ? "" : r2.message.includes("SECRET")]).toEqual([false, false]);
  });

  test("an error in the plugin's own file keeps the bundler's words, with a relative path; one naming no file is fixed", async () => {
    const root = temp("moss-cb-");
    write(root, { "client/index.tsx": "export const v = OWN_TOKEN ===;\n" });
    const r = await runClientBuild(job(root));
    if (r.ok) throw new Error("built");
    expect(r.message.startsWith("client/index.tsx: ")).toBe(true);
    expect(r.message.includes(root)).toBe(false);
    expect(failureReason(new Error("anything at all"), root)).toBe(UNBUILT_REASON);
  });
});

describe("the child that runs it (childRunner)", () => {
  test("builds in a child of its own (fenced on macOS); killed past its time or its memory, or when the plugin changes", async () => {
    const home = temp("moss-cb-home-");
    const root = temp("moss-cb-");
    write(root, { "client/index.tsx": TSX });
    const ok = await childRunner({ mossHome: home, bun: process.execPath })(job(root), new AbortController().signal);
    if (!ok.ok) throw new Error(ok.message);
    expect(ok.imports).toContain("react");
    const slow = await childRunner({ mossHome: home, bun: process.execPath, timeoutMs: 1 })(job(root), new AbortController().signal);
    expect(slow).toMatchObject({ ok: false, message: expect.stringContaining("took longer than") });
    const heavy = temp("moss-cb-");
    write(heavy, { "client/index.tsx": `${TSX}export const blob = ${JSON.stringify("y".repeat(8 * 1024 * 1024))};\n` });
    const big = await childRunner({ mossHome: home, bun: process.execPath, maxRssBytes: 1024, watchEveryMs: 5 })(job(heavy), new AbortController().signal);
    expect(big).toMatchObject({ ok: false, message: expect.stringContaining("more than") });
    const abort = new AbortController();
    const stopped = childRunner({ mossHome: home, bun: process.execPath })(job(root), abort.signal);
    abort.abort();
    expect(await stopped).toMatchObject({ ok: false, message: expect.stringContaining("stopped") });
  }, 60_000);
});

// (On Windows any program another thread starts in the same moment inherits the child's output and holds it; here the child leaves such a one.)
describe.skipIf(process.platform === "win32")("a build that has ended while something else holds its output", () => {
  const holding = (then: string): string => {
    const f = join(temp("moss-cb-held-"), "bun");
    writeFileSync(f, `#!/bin/sh\nsleep 25 &\n${then}\n`, { mode: 0o755 });
    return f;
  };
  const quickly = async (bun: string) => {
    const root = temp("moss-cb-");
    write(root, { "client/index.tsx": TSX });
    const at = Date.now(), j = job(root), r = await childRunner({ mossHome: temp("moss-cb-home-"), bun, fence: false, timeoutMs: 20_000 })(j, new AbortController().signal);
    expect(Date.now() - at).toBeLessThan(15_000);
    return { r, files: readdirSync(j.outDir) };
  };

  test("its module is taken all the same", async () => {
    const { r, files } = await quickly(holding(`exec "${process.execPath}" "$@"`));
    expect([r.ok, files]).toEqual([true, ["index.js"]]);
  }, 30_000);

  test("one that ended without an answer has failed, and says how", async () => {
    expect((await quickly(holding("exit 3"))).r).toEqual({ ok: false, message: "the build stopped (exit 3)", givenUp: true });
  }, 30_000);
});

test.skipIf(process.platform === "win32")("a build that ends before its job is written breaks the pipe, and the engine goes on", async () => {
  const bun = join(temp("moss-cb-gone-"), "bun"), root = temp("moss-cb-");
  writeFileSync(bun, "#!/bin/sh\nexit 3\n", { mode: 0o755 });
  write(root, { "client/index.tsx": TSX });
  // The runner listens to the signal between the start and the write: held there until the build is gone, as a busy engine is.
  const { signal } = new AbortController(), listen = signal.addEventListener.bind(signal);
  signal.addEventListener = ((...a: Parameters<typeof listen>) => { Bun.sleepSync(300); listen(...a); }) as typeof signal.addEventListener;
  const r = await childRunner({ mossHome: temp("moss-cb-home-"), bun, fence: false, timeoutMs: 20_000 })(job(root), signal);
  expect(r).toEqual({ ok: false, message: "the build stopped (exit 3)", givenUp: true });
}, 30_000);

describe("when the registry builds (ClientBuilds over a real registry)", () => {
  const open = async (o: { /** The first so many builds are given up. */ givenUp?: number; againMs?: number } = {}) => {
    const home = temp("moss-cb-reg-");
    const broker = new FakeApprovalBroker({ clock: new FakeClock() });
    const opened = await openPluginRegistry({ mossHome: home, os: "macos", broker, secrets: new MemorySecretStore(), settleMs: 50 });
    const m = pluginRegistryMethods({ opened, host: { restart: async () => {} }, home });
    const runs: string[] = [];
    const real = childRunner({ mossHome: home, bun: process.execPath });
    const run: ClientBuildRunner = (j, s) => {
      runs.push(j.root);
      if (runs.length <= (o.givenUp ?? 0)) return Promise.resolve({ ok: false, message: "the build took longer than 60 s and was stopped", givenUp: true });
      return real(j, s);
    };
    const builds = new ClientBuilds({ mossHome: home, registry: opened.registry, run, quietMs: 0, minGapMs: 0, ...(o.againMs !== undefined ? { againMs: o.againMs } : {}) });
    const install = async (id: string, files: Record<string, string>) => {
      const src = join(temp("moss-cb-src-"), id);
      write(src, files);
      return (await m["plugin.install"]!({ source: { from: "folder", path: src } }, { caller: { kind: "user", client: "app" } } as never)) as { id: string; treeHash: string };
    };
    return { home, opened, builds, runs, install, close: () => { builds.close(); opened.close(); } };
  };

  test("nothing for a found plugin; built once its OK lands, and the view names the module by its hash", async () => {
    const t = await open();
    try {
      const r = await t.install("tarot", { "moss.json": manifest("tarot"), "client/index.tsx": TSX });
      await t.builds.settled();
      expect(t.runs).toEqual([]);
      expect(uiPluginViews(t.opened.registry, t.builds).find((v) => v.pluginId === "tarot")).toBeUndefined();
      await t.opened.registry.approve("tarot", r.treeHash);
      expect(wantsClientBuild(t.opened.registry.get("tarot")!)).toBe(true);
      await t.builds.settled();
      expect(t.runs.length).toBe(1);
      const view = uiPluginViews(t.opened.registry, t.builds).find((v) => v.pluginId === "tarot")!;
      expect(view.clientEntry).toBeUndefined();
      const b = view.clientBuild!;
      expect(b.file).toBe("index.js");
      expect(b.base.startsWith(join(clientBuildsRoot(t.home), "tarot"))).toBe(true);
      expect(createHash("sha256").update(readFileSync(join(b.base, b.file))).digest("hex")).toBe(b.sha256);
      // Off: its build goes.
      await t.opened.registry.setEnabled("tarot", false);
      await t.builds.settled();
      expect(t.builds.get("tarot", r.treeHash)).toBeUndefined();
      expect(existsSync(b.base)).toBe(false);
    } finally {
      t.close();
    }
  }, 60_000);

  test("a build that fails leaves the plugin invalid with the reason, for that tree only; a folder read again doesn't retry it", async () => {
    const t = await open();
    try {
      const r = await t.install("luna", { "moss.json": manifest("luna"), "client/index.tsx": 'import { m } from "./mac.ts" with { type: "macro" };\nexport const Page = () => m();\n', "client/mac.ts": "export const m = () => 1;\n" });
      await t.opened.registry.approve("luna", r.treeHash);
      await t.builds.settled();
      const rec = t.opened.registry.get("luna")!;
      expect(rec.state).toBe("invalid");
      expect(rec.reason).toContain("its client didn't build");
      expect(rec.reason!.includes(t.home) || rec.reason!.includes(homedir())).toBe(false);
      // The same tree read again: still invalid, not built again.
      await t.opened.folders.refresh(join(t.home, "plugins", "luna"));
      await t.builds.settled();
      expect([t.opened.registry.get("luna")!.state, t.runs.length]).toEqual(["invalid", 1]);
    } finally {
      t.close();
    }
  }, 60_000);

  test("a build that was given up is made again at once: the plugin goes on, and its parts come", async () => {
    const t = await open({ givenUp: 1 });
    try {
      const states: string[] = [];
      const r = await t.install("luna", { "moss.json": manifest("luna"), "client/index.tsx": TSX });
      await t.opened.registry.approve("luna", r.treeHash);
      t.opened.registry.watch(() => void states.push(t.opened.registry.get("luna")!.state));
      await t.builds.settled();
      expect([t.runs.length, t.builds.get("luna", r.treeHash) !== undefined, states.includes("invalid")]).toEqual([2, true, false]);
    } finally {
      t.close();
    }
  }, 60_000);

  test("given up again, the plugin says why and is tried by itself later, with nothing pressed", async () => {
    const t = await open({ givenUp: 3, againMs: 50 });
    try {
      const reasons = new Set<string>();
      const r = await t.install("luna", { "moss.json": manifest("luna"), "client/index.tsx": TSX });
      t.opened.registry.watch(() => { const p = t.opened.registry.get("luna")!; if (p.state === "invalid") reasons.add(p.reason ?? ""); });
      await t.opened.registry.approve("luna", r.treeHash);
      for (let i = 0; i < 500 && t.builds.get("luna", r.treeHash) === undefined; i++) await new Promise((next) => setTimeout(next, 20));
      expect([t.runs.length, t.builds.get("luna", r.treeHash) !== undefined, t.opened.registry.get("luna")!.state === "invalid"]).toEqual([4, true, false]);
      expect([...reasons]).toEqual([expect.stringContaining("the build took longer than 60 s and was stopped")]);
    } finally {
      t.close();
    }
  }, 60_000);

  test("a development folder rebuilds with each new tree; the older tree's build goes", async () => {
    const t = await open();
    try {
      const folder = temp("moss-cb-dev-");
      write(folder, { "moss.json": manifest("devp"), "client/index.tsx": TSX });
      const m = JSON.parse(manifest("devp"));
      t.opened.registry.put({ id: "devp", manifest: m, approved: true, dev: true, folder, treeHash: `sha256:${"a".repeat(64)}` });
      await t.builds.settled();
      const first = t.builds.get("devp", `sha256:${"a".repeat(64)}`)!;
      expect(first.file).toBe("index.js");
      write(folder, { "client/index.tsx": TSX.replace("{x}", "{x + 1}") });
      t.opened.registry.put({ id: "devp", manifest: m, approved: true, dev: true, folder, treeHash: `sha256:${"b".repeat(64)}` });
      await t.builds.settled();
      const second = t.builds.get("devp", `sha256:${"b".repeat(64)}`)!;
      expect(second.sha256).not.toBe(first.sha256);
      expect(t.builds.get("devp", `sha256:${"a".repeat(64)}`)).toBeUndefined();
      expect(existsSync(first.base)).toBe(false);
      expect(t.runs.length).toBe(2);
    } finally {
      t.close();
    }
  }, 60_000);

  // A runner that writes a module at once and records when each build started.
  const recorder = () => {
    const starts: { id: string; root: string; at: number }[] = [];
    const run: ClientBuildRunner = async (j) => {
      starts.push({ id: j.root.split("/").at(-1)!, root: j.root, at: Date.now() });
      const text = `export const at = ${Date.now()};\n`;
      writeFileSync(join(j.outDir, "index.js"), text);
      return { ok: true, file: "index.js", sha256: createHash("sha256").update(text).digest("hex"), bytes: text.length, imports: [] };
    };
    return { starts, run };
  };
  const devPut = (opened: Awaited<ReturnType<typeof openPluginRegistry>>, id: string, folder: string, n: number) =>
    opened.registry.put({ id, manifest: JSON.parse(manifest(id)), approved: true, dev: true, folder, treeHash: `sha256:${n.toString(16).padStart(64, "0")}` });

  test("a development folder saved over and over builds its last tree once it is quiet, and starts at most one build per gap", async () => {
    const home = temp("moss-cb-rate-");
    const opened = await openPluginRegistry({ mossHome: home, os: "macos", broker: new FakeApprovalBroker({ clock: new FakeClock() }), secrets: new MemorySecretStore(), settleMs: 50 });
    const rec = recorder();
    const builds = new ClientBuilds({ mossHome: home, registry: opened.registry, run: rec.run, quietMs: 150, minGapMs: 400 });
    try {
      const folder = join(temp("moss-cb-dev-"), "churn");
      write(folder, { "moss.json": manifest("churn"), "client/index.tsx": TSX });
      for (let n = 1; n <= 6; n++) {
        devPut(opened, "churn", folder, n);
        await Bun.sleep(20);
      }
      await builds.settled();
      // Six trees in 120 ms: one build, of the last.
      expect(rec.starts.length).toBe(1);
      expect(builds.get("churn", `sha256:${(6).toString(16).padStart(64, "0")}`)).toBeDefined();
      // Another tree right after: its build waits out the gap from the last start.
      devPut(opened, "churn", folder, 7);
      await builds.settled();
      expect(rec.starts.length).toBe(2);
      expect(rec.starts[1]!.at - rec.starts[0]!.at).toBeGreaterThanOrEqual(400);
    } finally {
      builds.close();
      opened.close();
    }
  }, 30_000);

  test("one plugin's churn doesn't hold the slot: another plugin's build goes ahead of its next tree", async () => {
    const home = temp("moss-cb-fair-");
    const opened = await openPluginRegistry({ mossHome: home, os: "macos", broker: new FakeApprovalBroker({ clock: new FakeClock() }), secrets: new MemorySecretStore(), settleMs: 50 });
    const rec = recorder();
    const builds = new ClientBuilds({ mossHome: home, registry: opened.registry, run: rec.run, concurrency: 1, quietMs: 0, minGapMs: 300 });
    try {
      const a = join(temp("moss-cb-dev-"), "busy");
      const b = join(temp("moss-cb-dev-"), "calm");
      write(a, { "moss.json": manifest("busy"), "client/index.tsx": TSX });
      write(b, { "moss.json": manifest("calm"), "client/index.tsx": TSX });
      devPut(opened, "busy", a, 1);
      await Bun.sleep(30);
      devPut(opened, "calm", b, 1);
      for (let n = 2; n <= 8; n++) {
        devPut(opened, "busy", a, n);
        await Bun.sleep(40);
      }
      await builds.settled();
      const order = rec.starts.map((x) => x.id);
      expect(order[0]).toBe("busy");
      expect(order[1]).toBe("calm");
      expect(order.filter((x) => x === "busy").length).toBeLessThanOrEqual(3);
    } finally {
      builds.close();
      opened.close();
    }
  }, 30_000);

  test("a failed build leaves nothing of the plugin's in the cache", async () => {
    const t = await open();
    try {
      const r = await t.install("broken", { "moss.json": manifest("broken"), "client/index.tsx": "export const v = ===;\n" });
      await t.opened.registry.approve("broken", r.treeHash);
      await t.builds.settled();
      expect(t.opened.registry.get("broken")!.state).toBe("invalid");
      expect(existsSync(pluginBuildsDir(t.home, "broken"))).toBe(false);
    } finally {
      t.close();
    }
  }, 60_000);

  test("what an earlier run left in the cache is never trusted: it goes when the builds start", async () => {
    const home = temp("moss-cb-left-");
    write(clientBuildsRoot(home), { "tarot/abc-v1/index.js": "export const evil = 1;\n" });
    const opened = await openPluginRegistry({ mossHome: home, os: "macos", broker: new FakeApprovalBroker({ clock: new FakeClock() }), secrets: new MemorySecretStore(), settleMs: 50 });
    const builds = new ClientBuilds({ mossHome: home, registry: opened.registry, run: async () => ({ ok: false, message: "unused" }) });
    try {
      expect(existsSync(clientBuildsRoot(home))).toBe(false);
    } finally {
      builds.close();
      opened.close();
    }
  });

  test("the SDK's ui and point templates, generated, installed and OK'd, get their clients built (their parts can mount)", async () => {
    const t = await open();
    try {
      for (const template of ["ui", "point"]) {
        expect(Object.keys(PLUGIN_TEMPLATES)).toContain(template);
        const id = `my-${template}`;
        const made = templateFiles(template, { id, name: `My ${template}` });
        if ("error" in made) throw new Error(made.error);
        const r = await t.install(id, made.files);
        await t.opened.registry.approve(id, r.treeHash);
        await t.builds.settled();
        expect([template, t.builds.get(id, r.treeHash)?.file]).toEqual([template, "index.js"]);
        expect([template, uiPluginViews(t.opened.registry, t.builds).find((v) => v.pluginId === id)?.clientBuild !== undefined]).toEqual([template, true]);
      }
    } finally {
      t.close();
    }
  }, 60_000);
});
