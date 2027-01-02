// Plugin code in the packaged engine, on a Mac runner (ci.yml's `acceptance-packaged` job): the engine as the release stages it
// (scripts/ci/stage-packaged-mac.ts), on a throwaway home, runs a real plugin, the SDK's own example.
//
//   bun scripts/ci/packaged-plugins.ts <the staged Resources folder> <out>
//
// The engine starts plugin code only on a plugin Bun it accepts. Beside a release's engine that is the one MOSS's team signed, which a runner hasn't;
// in the dev profile it is the home's own copy with its digest recorded, as `bun run dev:daemon` makes it (scripts/dev-engine.ts stageDevPluginBun). So
// these rows run the packaged engine in that profile, on the copy that script makes. What they don't show: the release copy's own signature (the signed
// build's checks do).
//
// The last rows are an update: another engine run is brought the staged bundle as an app brings its own, and is asked something all the while.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { MOSS_PROTOCOL_VERSION } from "../../packages/protocol/src/index";
import { TEST_KEYCHAIN_PASSWORD } from "../../packages/core/src/auth/login-keychain";
import { writeAppRecord } from "../../packages/core/src/update/release-home";
import { USAGE_INERT_ENV } from "../../packages/core/src/usage/wiring";
import { hello, type MossClient } from "../acceptance/client";
import { startFakeAnthropic } from "../acceptance/fake-anthropic";
import { settingsWithFake } from "../acceptance/state";
import { coreEndpoint } from "../acceptance/win";
import { stageDevPluginBun } from "../dev-engine";

const REPO = resolve(import.meta.dir, "..", "..");
const PLUGIN = "example-notes";
const MODEL = "anthropic/claude-sonnet-5-5";
const KEY = "dummy-key-no-service-knows";
if (process.platform !== "darwin") { console.error("packaged-plugins: a Mac only"); process.exit(2); }
const resources = resolve(process.argv[2] ?? ""), out = resolve(process.argv[3] ?? "");
const core = join(resources, "daemon", "moss-core");
if (process.argv.length !== 4 || !existsSync(core)) { console.error("usage: bun scripts/ci/packaged-plugins.ts <the staged Resources folder> <out>"); process.exit(2); }
const release = readFileSync(join(REPO, "VERSION"), "utf8").trim();
mkdirSync(out, { recursive: true });

const rows: { name: string; ok: boolean; said: string }[] = [];
const row = async (name: string, what: () => Promise<string>): Promise<void> => {
  const at = Date.now();
  const r = await what().then((said) => ({ ok: true, said }), (e: unknown) => ({ ok: false, said: e instanceof Error ? e.message : String(e) }));
  rows.push({ name, ...r });
  console.log(`${r.ok ? "PASS" : "FAIL"}  ${name} (${((Date.now() - at) / 1000).toFixed(1)} s): ${r.said}`);
};
const until = async <T>(what: string, ms: number, probe: () => Promise<T | undefined> | T | undefined): Promise<T> => {
  for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(100)) { const v = await probe(); if (v !== undefined) return v; }
  throw new Error(`${what} didn't come within ${ms / 1000} s`);
};

const root = realpathSync(mkdtempSync(join("/private/tmp", "moss-pp-")));
const userHome = join(root, "sam");
mkdirSync(userHome);
const keychain = join(root, "test.keychain-db");
const made = spawnSync("security", ["create-keychain", "-p", TEST_KEYCHAIN_PASSWORD, keychain], { encoding: "utf8" });
if (made.status !== 0) throw new Error(`the throwaway keychain wasn't made: ${made.stderr}`);
spawnSync("security", ["set-keychain-settings", keychain], { stdio: "ignore" });
const fake = startFakeAnthropic({ key: KEY, writePath: join(root, "unused.txt"), writeContent: "unused" });

interface Engine { home: string; proc: ChildProcess; log: () => string; app(extra?: Record<string, unknown>): Promise<MossClient> }
const engines: Engine[] = [];
async function start(name: string, prepare: (home: string) => void, env: Record<string, string>): Promise<Engine> {
  const home = join(userHome, name), log = join(out, `${name}.log`);
  mkdirSync(home, { mode: 0o700 });
  writeFileSync(join(home, "settings.json"), settingsWithFake(undefined, fake.url), { mode: 0o600 });
  prepare(home);
  const fd = openSync(log, "w");
  const proc = spawn(core, ["daemon", "run"], { stdio: ["ignore", fd, fd], env: {
    PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: userHome, TMPDIR: `${root}/`, LANG: "en_US.UTF-8", MOSS_HOME: home, MOSS_TEST_KEYCHAIN: keychain, MOSS_KEYCHAIN_SERVICE: `com.waifucave.moss.core.test.${name}`,
    // The one process that may say hello as an app to this test-marked engine: this one.
    MOSS_TEST_APP_PEER_PID: String(process.pid), ...USAGE_INERT_ENV, ...env,
  } });
  const engine: Engine = { home, proc, log: () => readFileSync(log, "utf8"), app: async (extra = {}) => (await hello(coreEndpoint(home), "app", readFileSync(join(home, "run", "app.token"), "utf8").trim(), "packaged-plugins", MOSS_PROTOCOL_VERSION, { release, ...extra })).client };
  engines.push(engine);
  await until(`${name}'s engine`, 180_000, async () => {
    if (proc.exitCode !== null) throw new Error(`${name}'s engine ended (${proc.exitCode}): ${engine.log().slice(-800)}`);
    if (!existsSync(join(home, "run", "app.token"))) return undefined;
    return await engine.app().then((c) => { c.close(); return true; }, (e: unknown) => { if (/release|update the app/.test(String(e))) throw e; return undefined; });
  });
  return engine;
}
async function stop(e: Engine): Promise<void> {
  if (e.proc.exitCode !== null || e.proc.signalCode !== null) return;
  const gone = new Promise<void>((r) => e.proc.once("exit", () => r()));
  e.proc.kill("SIGTERM");
  await Promise.race([gone, Bun.sleep(30_000).then(() => { e.proc.kill("SIGKILL"); })]);
}

/** The engine's own words about what held its main thread. */
const holds = (e: Engine): string => {
  const held = e.log().split("\n").filter((l) => / held this engine's event loop for /.test(l)).map((l) => l.replace(/^.*\[loop\] /, ""));
  const longest = e.log().split("\n").filter((l) => /\[loop\] the longest block/.test(l)).at(-1)?.replace(/^.*\[loop\] /, "").slice(0, 260);
  return `its log: ${held.length === 0 ? "no step held it for a second" : held.join("; ")}${longest === undefined ? "" : `; ${longest}`}`;
};

async function plugins(): Promise<void> {
  const e = await start("plugins", (home) => stageDevPluginBun({ root: REPO, log: (l) => console.log(`packaged-plugins: ${l}`) }, home), { MOSS_PROFILE: "dev" });
  const c = await e.app();
  type Card = { id: string; hash: string; kind: string; pluginId?: string; options: { id: string; kind: string }[] };
  const approve = async (card: Card): Promise<void> => {
    await c.request("presence.report", { windows: [{ window: "main", focused: true, visible: true, showing: null }] });
    const { channel } = await c.request<{ channel: string }>("card.frame", { id: card.id });
    const r = await c.request<{ accepted: boolean; reason?: string }>("card.answer", { id: card.id, hash: card.hash, option: card.options.find((o) => o.kind === "approve")!.id, proof: { via: "sealed-frame", frame: channel, input: "click", at: Date.now() } });
    if (!r.accepted) throw new Error(`the card wasn't taken: ${r.reason ?? "no reason"}`);
  };
  const store = (): { notes?: { text: string }[]; uses?: number } => { try { return JSON.parse(readFileSync(join(e.home, "settings", "plugin-stores", `${PLUGIN}.json`), "utf8")) as never; } catch { return {}; } };

  await row("a plugin's host starts in the packaged engine", async () => {
    await until("the plugin registry", 120_000, () => c.request("plugin.install", { source: { from: "folder", path: join(REPO, "packages", "plugin-sdk", "examples", PLUGIN) } }, 120_000)
      .then(() => true as const, (err: unknown) => { if (/still opening|not served yet/.test(String(err))) return undefined; throw err; }));
    await approve(await until("its OK card", 60_000, async () => (await c.request<{ cards: Card[] }>("card.list")).cards.find((k) => k.kind === "plugin-ok" && k.pluginId === PLUGIN)));
    await until("the plugin running", 90_000, async () => ((await c.request<{ plugin: { state: string } }>("plugin.get", { id: PLUGIN })).plugin.state === "running" ? true : undefined));
    await until("its tools listed", 90_000, async () => ((await c.request<{ plugins: { pluginId: string; tools: { name: string }[] }[] }>("tool.permissions", {})).plugins.some((p) => p.pluginId === PLUGIN && p.tools.some((t) => t.name === "add_note")) ? true : undefined));
    const refused = /[^\n]*plugin code can't run[^\n]*/.exec(e.log());
    if (refused !== null) throw new Error(`the engine refused a plugin's start: ${refused[0].slice(0, 300)}`);
    return `${PLUGIN} is running and lists its tools`;
  });

  await row("one tool of it answers a turn", async () => {
    const auth = await until("the sign-in", 120_000, () => c.request<{ auth: { index: number; method: string }[] }>("plugin.auth.list", { id: "moss/model-anthropic" }).catch(() => undefined));
    await c.request("plugin.auth.signIn", { id: "moss/model-anthropic", index: auth.auth.find((a) => a.method === "api-key")!.index, key: KEY });
    const computer = (await c.request<{ computers: { name: string }[] }>("computer.list", {})).computers[0]!.name;
    mkdirSync(join(userHome, "work"));
    const { session } = await until("a session", 90_000, () => c.request<{ session: string }>("agent.start", { backend: "moss-code", computer, root: `home/${computer}/work`, model: MODEL }, 60_000).catch(() => undefined));
    const from = fake.requests.length;
    await c.request("session.send", { id: session, message: { text: `ACCEPTANCE-CALL add_note ${JSON.stringify({ text: "the packaged engine wrote this" })}`, clientMessageId: randomUUID() } }, 30_000);
    // (The tool is one that is loaded when it is asked for: that answer comes first.)
    const results = () => fake.requests.slice(from).flatMap((r) => (r.toolResult === undefined ? [] : [r.toolResult]));
    const result = await until("the tool's answer", 90_000, () => results().find((r) => r.text.includes("Noted: the packaged engine wrote this")))
      .catch((err: unknown) => { throw new Error(`${(err as Error).message}; the turn's answers: ${JSON.stringify(results().map((r) => r.text.slice(0, 200)))}`); });
    if (result.isError) throw new Error(`it answered as an error: ${result.text.slice(0, 200)}`);
    if (!(store().notes ?? []).some((n) => n.text === "the packaged engine wrote this")) throw new Error("the note isn't in the plugin's store");
    return JSON.stringify(result.text.slice(0, 120));
  });

  await row("its hook ran after that tool", async () => {
    const uses = await until("the hook's count", 30_000, () => { const s = store(); return s.uses !== undefined && s.uses >= 1 ? s.uses : undefined; });
    return `tool.after counted ${uses} call of its tools`;
  });

  await row("its window part is built", async () => {
    const built = await until("the built window part", 90_000, async () => (await c.request<{ plugins: { pluginId: string; clientBuild?: { base: string; file: string; sha256: string } }[] }>("plugin.ui", {})).plugins.find((p) => p.pluginId === PLUGIN)?.clientBuild);
    const bytes = readFileSync(join(built.base, built.file));
    if (createHash("sha256").update(bytes).digest("hex") !== built.sha256) throw new Error(`${built.file} isn't the bytes the engine named`);
    return `${built.file}, ${bytes.length} bytes`;
  });
  c.close();
  await stop(e);
}

/** An engine of an older release is brought the staged bundle by an app, and asked `release.status` every 20 ms until `over`: the longest it took to answer. */
async function update(name: string, bundle: string, env: Record<string, string>, over: (e: Engine, c: MossClient) => Promise<string>): Promise<string> {
  const e = await start(name, (home) => writeAppRecord(home, { record: 1, program: "code", bundlePath: bundle, release, carries: { engine: true, host: false }, seenAt: Date.now() }), { MOSS_TEST_ENGINE_RELEASE: "0.0.1", ...env });
  // (What a start does by itself is over before the update is measured.)
  await Bun.sleep(20_000);
  const c = await e.app(), asks = await e.app();
  let longest = 0, answered = 0, on = true;
  const asking = (async () => {
    while (on) {
      const at = performance.now();
      const ok = await asks.request("release.status", {}, 60_000).then(() => true, () => false);
      // (The last one may end with the engine's own end: what it waited until then counts.)
      longest = Math.max(longest, performance.now() - at);
      if (!ok) break;
      answered++;
      await Bun.sleep(20);
    }
  })();
  const at = performance.now();
  try {
    const said = await over(e, c);
    const ms = performance.now() - at;
    on = false;
    await asking;
    return `${said}; it took ${(ms / 1000).toFixed(1)} s, the engine answered ${answered} questions meanwhile, the slowest after ${Math.round(longest)} ms; ${holds(e)}`;
  } finally {
    on = false;
    await asking;
    c.close(); asks.close();
    await stop(e);
    console.log(`packaged-plugins: ${name}: the engine's update lines: ${e.log().split("\n").filter((l) => /release:|engine update/.test(l)).slice(-12).map((l) => l.slice(0, 300)).join("\n  ") || "none"}`);
  }
}

async function updates(): Promise<void> {
  const bundle = join(root, "MOSS Code.app");
  mkdirSync(join(bundle, "Contents"), { recursive: true });
  cpSync(resources, join(bundle, "Contents", "Resources"), { recursive: true, verbatimSymlinks: true });
  await row("an update whose engine MOSS's team didn't sign is refused, and the engine answers while it is looked at", () => update("update-refused", bundle, {}, async (e, c) => {
    const why = await c.request("release.bring", { release, bundlePath: bundle, now: true }, 120_000).then(() => "it was taken", (err: unknown) => String((err as Error).message));
    if (!why.includes("the engine copy's code signature isn't MOSS's")) throw new Error(why);
    if (existsSync(join(e.home, "bin", "engine.json"))) throw new Error("something of it was put in place");
    return "refused for its signature, nothing put in place";
  }));
  // A test-marked engine may be told to take a bundle for signed; the new engine's own word on its release is asked all the same.
  await row("an update is put in place and the engine restarts for it, answering until then", () => update("update-taken", bundle, { MOSS_TEST_ENGINE_COPY_CHECK: "pass" }, async (e, c) => {
    await c.request("release.bring", { release, bundlePath: bundle, now: true }, 120_000);
    await until("the engine's own end, for the restart", 240_000, () => (e.proc.exitCode !== null || e.proc.signalCode !== null ? true : undefined));
    const placed = JSON.parse(readFileSync(join(e.home, "bin", "engine.json"), "utf8")) as { release: string };
    if (placed.release !== release) throw new Error(`the home holds ${placed.release}`);
    return `release ${placed.release} is in the home, the engine ended with ${e.proc.exitCode}`;
  }));
}

try {
  await plugins().catch((e: unknown) => { rows.push({ name: "the plugin rows", ok: false, said: String(e) }); console.log(`FAIL  the plugin rows: ${String(e)}`); });
  await updates().catch((e: unknown) => { rows.push({ name: "the update rows", ok: false, said: String(e) }); console.log(`FAIL  the update rows: ${String(e)}`); });
} finally {
  for (const e of engines) await stop(e);
  fake.close();
  spawnSync("security", ["delete-keychain", keychain], { stdio: "ignore" });
  if (root.startsWith("/private/tmp/moss-pp-") && root !== homedir()) try { rmSync(root, { recursive: true, force: true }); } catch (err) { console.log(`packaged-plugins: its folder stays: ${(err as Error).message}`); }
}
writeFileSync(join(out, "rows.json"), `${JSON.stringify(rows, null, 1)}\n`);
process.exit(rows.length >= 6 && rows.every((r) => r.ok) ? 0 : 1);
