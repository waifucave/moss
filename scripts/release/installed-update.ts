// Manual installation from unsigned packages on disposable runners. This cannot
// certify OS signing, a production account or acceptance of a signed feed.
import { createHash, randomUUID } from "node:crypto";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { chmodSync, copyFileSync, createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { rejects } from "node:assert/strict";
import { FeedRefused, MOSS_APP_FEED_PREFIX, verifyingExecutor } from "../../packages/app-release/src/updater";
import { engineBinaryPath, readEngineMarker } from "../../packages/core/src/update/engine-copy";
import { USAGE_INERT_ENV } from "../../packages/core/src/usage/wiring";
import { engineResetCommand } from "../../packages/app-release/src/engine-launch";
import { replaceImage } from "../../packages/app-release/src/appimage-update";
import { startFakeAnthropic } from "../acceptance/fake-anthropic";
import { settingsWithFake } from "../acceptance/state";
import { serveFeed } from "../acceptance/feed-update-step";
import { appFeedFile, installersOf, type AppKey } from "./artifacts";
import { parseUpdateInfo } from "./lib";
import { mountDmg, unmountDmg, type Runner } from "./disk-image";
import { windowsInstallDir } from "./install-check";
import { hostedRunnerRefusal, parseStatus } from "./installer-smoke-win";
import { example, type Kept } from "./update-example";

export type Format = "dmg" | "exe" | "deb" | "AppImage";
const products = { moss: "MOSS", code: "MOSS Code" };
const apps = ["moss", "code"] as const;
const osOf = (kind: Format) => kind === "dmg" ? "mac" : kind === "exe" ? "win" : "linux-x64";
export function installer(kind: Format, app: AppKey, version: string): string {
  const name = installersOf(version, osOf(kind), app).find(n => n.endsWith("." + kind));
  if (!name) throw new Error("Missing installer for " + kind);
  return name;
}

function check(ok: unknown, what: string): asserts ok {
  if (!ok) throw new Error(what);
}
const text = (path: string) => readFileSync(path, "utf8").trim();
const version = (dir: string) => text(join(dir, "VERSION"));
const digest = async (file: string) => {
  const h = createHash("sha512");
  for await (const chunk of createReadStream(file)) h.update(chunk);
  return h.digest("base64");
};

// Source of trust for this manual install is the build job itself. The test
// downloads only its own known filenames and compares them with the originals.
export async function fetchPair(kind: Format, builds: string, downloads: string): Promise<void> {
  const feed = await serveFeed(builds);
  // This server lives for one pair. Its close must not wait on idle HTTP connections.
  const get = (name: string) => fetch(feed.url + name, { headers: { Connection: "close" } });
  try {
    mkdirSync(downloads);
    const v = version(builds);
    for (const app of apps) {
      const file = installer(kind, app, v);
      const original = join(builds, file), dest = join(downloads, file);
      const expected = await digest(original);
      if (kind !== "deb") {
        const name = appFeedFile(app, "latest", osOf(kind));
        const result = await get(name);
        check(result.ok, "feed missing for " + app);
        const body = await result.text();
        const doc = parseUpdateInfo(body);
        check(doc.version === v && doc.files.some(f => f.url === file && f.sha512 === expected), "wrong metadata for " + file);
        // The shipping updater must refuse this feed, even on loopback.
        const executor = verifyingExecutor({
          async request({ path }: { path?: string | null }) {
            const response = await get(path!);
            const bytes = await response.text();
            return response.ok ? bytes : null;
          },
        }, undefined, app === "moss" ? MOSS_APP_FEED_PREFIX : "");
        await rejects(executor.request({ path: name }), (err: unknown) =>
          err instanceof FeedRefused && err.file === name && ["no signature", "no key"].includes(err.verdict.reason));
        check(feed.requests.some(r => r.path === "/" + name + ".sig" && r.status === 404), "signature was not requested");
      }
      const response = await get(file);
      check(response.ok && response.body, "package unavailable");
      await Bun.write(dest, response);
      check(statSync(original).size === statSync(dest).size && await digest(dest) === expected, "package changed in transit");
      if (kind === "AppImage") chmodSync(dest, 0o755);
    }
    copyFileSync(join(builds, "VERSION"), join(downloads, "VERSION"));
    console.log("Both B packages arrived whole from loopback", kind === "deb" ? "(apt)" : "(unsigned feed refused, manual install)");
  } finally { await feed.close(); }
}

function call(argv: string[], env: NodeJS.ProcessEnv, timeout = 120_000) {
  const r = spawnSync(argv[0]!, argv.slice(1), { env, windowsHide: true, encoding: "utf8", timeout });
  return { ok: r.status === 0, out: (r.stdout || "").trim(), why: (r.stderr || "").trim().slice(-240), status: r.status };
}
function must(argv: string[], env: NodeJS.ProcessEnv, timeout?: number): string {
  const r = call(argv, env, timeout);
  check(r.ok, argv[0] + " failed (" + r.status + ") " + r.why);
  return r.out;
}
async function until(what: string, ok: () => boolean, ms = 90_000) {
  const end = Date.now() + ms;
  while (!ok()) {
    check(Date.now() < end, "timed out waiting for " + what);
    await Bun.sleep(500);
  }
}
function running(p: ChildProcess) { return p.pid !== undefined && p.exitCode === null && p.signalCode === null; }
async function end(p: ChildProcess) {
  if (running(p)) p.kill("SIGTERM");
  await until("the child to exit", () => !running(p), 30_000);
}

async function trial(kind: Format, folder: string, baseline = false) {
  check(!hostedRunnerRefusal(process.env), "only GitHub-hosted runners may install packages");
  check(process.platform === ({ dmg: "darwin", exe: "win32", deb: "linux", AppImage: "linux" } as const)[kind], "wrong runner");
  const work = mkdtempSync(join(tmpdir(), "moss-pair-"));
  const home = kind === "dmg" ? join(work, "home") : join(homedir(), ".moss");
  check(!existsSync(home), "runner is not fresh");
  const env = { ...process.env, ...USAGE_INERT_ENV, MOSS_HOME: home, MOSS_NO_AUTOLAUNCH: "1" };
  const path = (key: AppKey) => {
    switch (kind) {
      case "dmg": return join("/Applications", products[key] + ".app");
      case "exe": return windowsInstallDir(process.env.LOCALAPPDATA!, key);
      case "AppImage": return join(work, products[key] + ".AppImage");
      case "deb": return key === "moss" ? "/opt/moss" : "/opt/moss-code";
    }
  };
  const executable = (key: AppKey) => {
    switch (kind) {
      case "dmg": return join(path(key), "Contents/MacOS", products[key]);
      case "exe": return join(path(key), products[key] + ".exe");
      case "AppImage": return path(key);
      case "deb": return join(path(key), key === "moss" ? "moss-app" : "moss-code");
    }
  };
  const disk: Runner = args => call(args, env);
  for (const key of apps) check(!existsSync(path(key)), "unexpected pre-existing installation");
  check(!baseline || kind === "dmg", "only Mac bundles need a separate baseline");
  const a = baseline ? folder : join(folder, "A"), b = join(folder, "B"), downloaded = join(work, "received");
  const va = version(a), vb = baseline ? va : version(b);
  if (!baseline) check(va !== vb && vb.localeCompare(va, "en", { numeric: true }) > 0, "B must be newer");
  const owned = new Set<AppKey>();
  async function install(dir: string, keys: readonly AppKey[] = apps) {
    const v = version(dir);
    const source = (key: AppKey) => join(dir, installer(kind, key, v));
    console.log("Installing", kind, v, keys.join(", "));
    if (kind === "deb") must(["sudo", "apt-get", "install", "-y", "-qq", "--allow-downgrades", ...keys.map(source)], env, 300_000);
    for (const key of keys) {
      const dst = path(key), file = source(key);
      if (kind === "exe") must([file, "/S"], env, 300_000);
      if (kind === "AppImage") {
        const incoming = join(work, key + ".incoming");
        copyFileSync(file, incoming);
        chmodSync(incoming, 0o755);
        replaceImage(dst, incoming);
      }
      if (kind === "dmg") {
        const mount = mkdtempSync(join(work, "mount-"));
        check(mountDmg(file, mount, disk).ok, "could not mount " + key);
        try {
          if (owned.has(key)) rmSync(dst, { recursive: true });
          must(["ditto", join(mount, products[key] + ".app"), dst], env);
        } finally { check(unmountDmg(mount, disk, { image: file }).ok, "could not eject " + key); }
        check(must(["/usr/libexec/PlistBuddy", "-c", "Print :CFBundleShortVersionString", join(dst, "Contents/Info.plist")], env) === v, "wrong Mac app version");
      }
      check(existsSync(executable(key)), "missing " + key + " executable");
      owned.add(key);
    }
  }
  async function remove() {
    if (kind === "deb") must(["sudo", "apt-get", "remove", "-y", "-qq", "moss", "moss-code"], env);
    for (const key of owned) {
      if (kind === "exe") {
        const stub = join(work, key + "-remove.exe");
        copyFileSync(join(path(key), "Uninstall " + products[key] + ".exe"), stub);
        must([stub, "/S", "_?=" + path(key)], env, 300_000);
      }
      if (kind === "dmg" || kind === "AppImage") rmSync(path(key), { recursive: true });
      await until("removal of " + key, () => !existsSync(executable(key)));
    }
    owned.clear();
  }

  const bin = engineBinaryPath(home);
  const local = (key: AppKey) => join(path(key), kind === "dmg" ? "Contents/Resources" : "resources", "daemon", kind === "exe" ? "moss-core.exe" : "moss-core");
  const isUp = (v: string) => {
    if (!existsSync(bin)) return false;
    const r = call([bin, "status"], env, 15_000);
    return r.ok && parseStatus(r.out)?.version === v;
  };
  const roles = () => {
    const lines = kind === "exe"
      ? must(["powershell", "-NoProfile", "-NonInteractive", "-Command",
          "Get-CimInstance Win32_Process | Where-Object { $_.Name -match '^moss' } | ForEach-Object { if ($_.CommandLine -match 'daemon\\x22?\\s+\\x22?run\\b') { 'engine' }; if ($_.CommandLine -match '--moss-program=host' -and $_.CommandLine -notmatch '--type=') { 'host' } }"], env).split(/\r?\n/)
      : must(["ps", "-ax", "-o", "args="], env).split("\n").map(line =>
          /moss-core\s+daemon run\b/.test(line) ? "engine" : /--moss-program=host/.test(line) && !line.includes("--type=") ? "host" : "");
    const count = (role: string) => lines.filter(line => line.trim() === role).length;
    return { engines: count("engine"), hosts: count("host") };
  };
  const start = (key: AppKey) => spawn(executable(key), ["--moss-headless"], { env, windowsHide: true, stdio: "ignore" });
  const launched = (key: AppKey, v: string, since: number) => {
    try {
      const record = JSON.parse(text(join(home, "apps", key + ".json")));
      return record.seenAt >= since && record.program === key && record.release === v && record.carries.engine &&
        JSON.parse(text(join(home, "app-version-" + key))).last === v;
    } catch { return false; }
  };
  async function quit(key: AppKey, proc: ChildProcess) {
    if (!running(proc)) return;
    must([executable(key), "--moss-headless", "--quit"], env, 30_000);
    await until("app quit", () => !running(proc), 30_000);
  }
  async function stop(v: string) {
    if (!isUp(v)) return;
    must([bin, "autostart", "stop"], env);
    await until("engine and background host to stop", () => {
      const state = roles();
      return state.engines === 0 && state.hosts === 0;
    });
  }
  async function verify(v: string, back = false) {
    console.log("Starting both installed apps", v);
    const live = new Map<AppKey, ChildProcess>();
    let bundled: ChildProcess | undefined;
    try {
      for (const key of apps) {
        if (kind !== "AppImage") check(must([local(key), "--version"], env) === "moss " + v, "wrong bundled engine in " + key);
        const since = Date.now();
        const proc = start(key);
        live.set(key, proc);
        await until(key + " to write its installed version", () => {
          check(running(proc), key + " exited before recording its version");
          return launched(key, v, since);
        });
        if (back) check(JSON.parse(text(join(home, "app-version-" + key))).from === vb, "rollback not remembered by " + key);
        if (kind !== "dmg") await until("installed engine " + v, () => isUp(v), 150_000);
      }
      if (kind === "dmg") {
        const refusal = call([local("moss"), "engine", "install", "--app", path("moss")], env);
        check(!refusal.ok && /code signature/.test(refusal.why), "unsigned Mac engine did not give the expected signature refusal");
        // A and B have different unsigned executable identities. Run each
        // daemon on its own disposable Mac account. The installed apps and
        // the example data still share one home across the whole sequence.
        if (v === vb) {
          console.log("Unsigned home engine declined. Starting the installed bundle's engine directly.");
          const cli = local("code");
          bundled = spawn(cli, ["daemon", "run"], { env, stdio: "ignore" });
          await until("the installed Mac engine", () => {
            check(bundled && running(bundled), "bundled Mac engine quit");
            return parseStatus(call([cli, "status"], env, 15_000).out)?.version === v;
          });
          const counts = roles();
          console.log("Bundled Mac engine answered", v, counts);
          check(counts.engines === 1 && counts.hosts <= 1, "wrong number of engines or hosts");
        } else console.log("A's live engine is checked separately on its build runner");
      } else {
        check(readEngineMarker(home)?.release === v && isUp(v), "engine marker and live version disagree");
        const counts = roles();
        console.log("Live processes", counts);
        check(counts.engines === 1 && counts.hosts <= 1, "wrong number of engines or hosts");
      }
      if (providerAdded) check(must([bin, "credentials", "list", "anthropic"], env).includes("signed-in"), "provider login was lost");
      check([...live.values()].every(running), "an app exited while the other opened");
    } finally {
      try { for (const [key, proc] of live) await quit(key, proc); }
      finally { if (bundled) await end(bundled); }
    }
  }

  let providerAdded = false;
  // Start A through the installed Code app, after the NSIS installer has stopped
  // the old task. B's first window must then use release.bring, not a cold install.
  async function windowsSwitch() {
    await install(downloaded, ["moss"]);
    const key = "sk-ant-acceptance-dummy-" + randomUUID();
    const provider = startFakeAnthropic({ key, writePath: join(work, "unused"), writeContent: "", slowHoldMs: 35_000 });
    const settings = join(home, "settings.json");
    await Bun.write(settings, settingsWithFake(text(settings), provider.url));
    const code = start("code");
    let moss: ChildProcess | undefined;
    const ready = join(work, "held"), observed = join(work, "observed");
    const lock = join(dirname(bin), "moss-link.exe");
    const first = join(dirname(bin), "moss-plugin-bun.exe.old");
    try {
      await until("A and its background host", () => isUp(va) && roles().hosts === 1, 150_000);
      const login = Bun.spawn([bin, "login", "anthropic"], {
        env, stdin: new Blob([key + "\n"]), stdout: "ignore", stderr: "ignore", timeout: 30_000,
      });
      check(await login.exited === 0, "could not add the loopback provider");
      providerAdded = true;
      check(!existsSync(first), "earlier rename would obscure this switch");
      const holder = spawn("powershell", ["-NoProfile", "-NonInteractive", "-Command", [
        "$ErrorActionPreference='Stop'",
        "$hosts=@(Get-CimInstance Win32_Process | Where-Object { $_.Name -match '^moss' -and $_.CommandLine -match '--moss-program=host' -and $_.CommandLine -notmatch '--type=' })",
        "if ($hosts.Count -ne 1) { exit 3 }",
        "$liveHost=Get-Process -Id $hosts[0].ProcessId",
        "$file=[IO.File]::Open($env:HELD, 'Open', 'Read', 'Read')",
        "try { [IO.File]::WriteAllText($env:READY, 'yes'); $end=(Get-Date).AddSeconds(120)",
        "while (!(Test-Path -LiteralPath $env:FIRST)) { if ((Get-Date) -ge $end) { exit 2 }; Start-Sleep -Milliseconds 50 }",
        "if ($liveHost.HasExited) { exit 4 }; Start-Sleep -Milliseconds 800; [IO.File]::WriteAllText($env:OBSERVED, 'yes') } finally { $file.Dispose() }",
      ].join("; ")], { env: { ...env, HELD: lock, READY: ready, OBSERVED: observed, FIRST: first }, stdio: "ignore" });
      try {
        await until("the sidecar held", () => {
          check(running(holder), "could not hold the sidecar");
          return existsSync(ready);
        });
        // The user has a real reply in flight on A when the new app opens.
        const turn = Bun.spawn([bin, "-p", "--model", "anthropic/claude-sonnet-5-5", "ACCEPTANCE-SLOW"], {
          env, cwd: work, stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: 90_000,
        });
        const output = new Response(turn.stdout).text();
        await until("A to request a reply on loopback", () => {
          check(turn.exitCode === null, "the print command exited before the reply");
          return provider.requests.some(req => req.answered === "slow");
        });
        const since = Date.now();
        moss = start("moss");
        await until("the newer app alongside the live turn", () => launched("moss", vb, since));
        check(turn.exitCode === null && isUp(va) && !existsSync(first), "A was replaced during work");
        check(await turn.exited === 0 && (await output).includes("ACCEPTANCE-SLOW-DONE"), "the update cut the reply");
        console.log("The installed A finished its live reply with B already open");
        await until("a rename with the file held", () => existsSync(observed), 130_000);
        await until("B to answer after the hold", () => isUp(vb), 150_000);
        check(readEngineMarker(home)?.release === vb, "B did not commit its engine set");
        console.log("A had one host. Its first rename occurred with the next sidecar held. B answered after release.");
      } finally { await end(holder); }
    } finally {
      provider.close();
      if (moss) await quit("moss", moss);
      await quit("code", code);
    }
    await install(downloaded, ["code"]);
  }

  // The actual packaged CLI in addition to the deterministic per-step cases.
  // Limit only the scratch file system. No other runner storage is filled.
  async function interruptInstall() {
    const scratch = mkdtempSync(join(work, "full-"));
    const args = [local("code"), "engine", "install", "--app", path("code")];
    const isolated = { ...env, MOSS_HOME: scratch };
    must(["sudo", "mount", "-t", "tmpfs", "-o", "size=4M,mode=1777", "tmpfs", scratch], env);
    try {
      const result = call(args, isolated);
      // The room is looked for before the first byte, and what is missing is said.
      check(!result.ok && /there isn't room for MOSS's engine .+: free .+ more/.test(result.why), "expected to hear how much room is missing, not: " + result.why);
    } finally { must(["sudo", "umount", scratch], env); }
    // Stop another placement while its staging notes are live.
    const child = spawn(args[0]!, args.slice(1), { env, stdio: "ignore" });
    const deadline = Date.now() + 30_000;
    while (!existsSync(join(home, "bin/.staging.jsonl"))) {
      check(running(child) && Date.now() < deadline, "installer did not start staging");
      await Bun.sleep(10);
    }
    check(child.kill("SIGKILL"), "installer already exited");
    await until("killed installer", () => !running(child));
    check(child.signalCode === "SIGKILL" && readEngineMarker(home)?.release === va, "missed the upgrade");
    console.log("Packaged engine reported a full disk and a killed placement left A committed");
  }

  await install(a);
  await verify(va);
  await stop(va);
  if (baseline) { await remove(); return; }
  const kept: Kept = await example(home);
  await fetchPair(kind, b, downloaded);
  if (kind === "exe") await windowsSwitch();
  else await install(downloaded);
  if (kind === "deb") await interruptInstall();
  await verify(vb);
  await stop(vb);
  await example(home, kept);
  await remove();
  await example(home, kept);
  await install(downloaded);
  await verify(vb);
  await stop(vb);
  await example(home, kept);
  console.log("Uninstall and reinstall kept the home");
  await remove();
  await install(a);
  // Use the command offered by the start card, from the older app.
  if (kind === "AppImage") {
    const out = mkdtempSync(join(work, "reset-"));
    const extracted = spawnSync(path("code"), ["--appimage-extract", "resources/daemon/moss-core"], { cwd: out, env, stdio: "ignore" });
    check(extracted.status === 0, "could not read A's reset command");
    const command = engineResetCommand(join(out, "squashfs-root/resources/daemon/moss-core"), { ...env, APPIMAGE: path("code") });
    rmSync(out, { recursive: true });
    const target = command?.match(/^"(.+)" engine reset$/)?.[1];
    check(target && must([target, "--version"], env) === "moss " + va, "reset command lost after quit");
    must([target, "engine", "reset"], env);
  } else must([local("code"), "engine", "reset"], env);
  await verify(va, true);
  await stop(va);
  await example(home, kept);
  await remove();
  console.log("Rollback kept the home and both apps remembered the newer release");
}

if (import.meta.main) {
  const format = process.argv[2] as Format;
  await trial(format, resolve(process.argv[3]!), process.argv[4] === "--baseline");
}
