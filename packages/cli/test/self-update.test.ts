// A server's daemon updating itself (src/self-update.ts), against a fake release served from memory with a throwaway
// key, on a temp home with shell scripts for binaries: a bad signature, a bad hash, a binary failing `--version`, a
// binary crashing twice (rolled back), and a good swap. Nothing reaches the network or a real home.
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { coreBinaryFile, coreFeedFile, formatCoreFeed, generateFeedKey, signFeed } from "@waifucave/moss-update-feed";
import { UpdateGate, UPDATE_RESTART_EXIT_CODE } from "@waifucave/moss-core";
import { fetchMoving, badBinary, beginUpdatedBoot, replaceBinary, bootWasGood, coreTargetOf, healFromOld, isNewer, MAX_FEED_BYTES, oldBinary, pluginsDirOf, superviseTarget, readCapped, rolledBack, runBundledManifest, runVersion, SelfUpdater, SWAP_BACKOFF_MS, versionEnv, type Fetcher } from "../src/self-update";
import { recoverServerPlugins, treeManifestSha256 } from "../src/plugins-install";
import { engineSidecars } from "../../core/src/bundled-identities";
import { realOps, type DurableOps } from "../src/durable";

const posix = test.if(process.platform !== "win32");
const enc = (s: string) => new TextEncoder().encode(s);
const TARGET = "linux-x64" as const;
const RELEASES = "https://api.github.com/repos/waifucave/moss/releases?per_page=30";

/** A binary as a shell script: `--version` prints `moss <version>` (or whatever `say` makes it do). */
const script = (body: string) => `#!/bin/sh\n${body}\n`;
const versionScript = (version: string) => script(`[ -z "$HOME$MOSS_HOME" ] || exit 3\necho "moss ${version}"`);

interface Release {
  version: string;
  binary: string;
  prerelease?: boolean;
  /** Breaks one thing: the update file's signature, or the hash the update file carries. */
  spoil?: "feed signature" | "hash";
}

/** The releases as GitHub serves them, every file signed with `key`, and the URLs asked for. */
function github(key: { privateKey: string }, releases: Release[]) {
  const files = new Map<string, Uint8Array>();
  const asked: string[] = [];
  const list = releases.map((r) => {
    const tag = `v${r.version}`;
    const url = (name: string) => `https://github.com/waifucave/moss/releases/download/${tag}/${name}`;
    const binName = coreBinaryFile(r.version, TARGET);
    const bin = enc(r.binary);
    const sha512 = r.spoil === "hash" ? createHash("sha512").update("something else").digest("base64") : createHash("sha512").update(bin).digest("base64");
    const feed = enc(formatCoreFeed({ version: r.version, file: binName, sha512, size: bin.length }));
    const assets: Array<{ name: string; browser_download_url: string }> = [];
    const put = (name: string, bytes: Uint8Array) => { files.set(url(name), bytes); assets.push({ name, browser_download_url: url(name) }); };
    for (const ch of r.prerelease ? (["beta"] as const) : (["latest", "beta"] as const)) {
      const name = coreFeedFile(ch, TARGET);
      put(name, feed);
      put(`${name}.sig`, enc(signFeed(name, r.spoil === "feed signature" ? enc("another file") : feed, key.privateKey)));
    }
    put(binName, bin);
    put(`${binName}.sig`, enc(signFeed(binName, bin, key.privateKey)));
    return { tag_name: tag, draft: false, prerelease: r.prerelease ?? false, assets };
  });
  files.set(RELEASES, enc(JSON.stringify(list)));
  /** A newer release put up later: listed first, as GitHub lists the newest. */
  const publish = (r: Release) => {
    const more = github(key, [r]);
    for (const [u, b] of more.files) if (u !== RELEASES) files.set(u, b);
    files.set(RELEASES, enc(JSON.stringify([...JSON.parse(new TextDecoder().decode(more.files.get(RELEASES)!)), ...JSON.parse(new TextDecoder().decode(files.get(RELEASES)!))])));
  };
  const fetch: Fetcher = async (u, opts) => {
    asked.push(u);
    const b = files.get(u);
    return b !== undefined && b.length <= opts.maxBytes ? b : undefined;
  };
  return { fetch, asked, files, publish };
}

/** A plugins tree for `version` written at `dir`, and the SHA-256 of the manifest it measures to. */
function pluginsTree(dir: string, version: string): string {
  mkdirSync(join(dir, "moss"), { recursive: true });
  writeFileSync(join(dir, "moss", "moss.json"), `{"id":"moss","v":"${version}"}`);
  return treeManifestSha256(dir)!;
}

/** The server's bundled plugins (the `<home>/bin/daemon` layout): what the new binary says it carries, and how a
 *  version's tree is staged (or refused). */
interface PluginsOpt { says?: string | "none" | undefined; refuse?: string; final?: boolean }

function server(opts: { version?: string; channel?: "latest" | "beta"; releases: Release[]; busy?: () => number; onRenew?: () => void; drainMs?: number; reopenAfterMs?: number; plugins?: PluginsOpt; ops?: DurableOps }) {
  const home = mkdtempSync(join(tmpdir(), "moss-self-update-"));
  const binDir = opts.plugins === undefined ? join(home, "bin") : join(home, "bin", "daemon");
  mkdirSync(binDir, { recursive: true });
  const bin = join(binDir, "moss-core");
  const pluginsDir = join(home, "bin", "plugins");
  const staged: string[] = [];
  const nextSha = pluginsTree(join(mkdtempSync(join(tmpdir(), "moss-self-update-tree-")), "p"), "1.3.0");
  if (opts.plugins !== undefined) pluginsTree(pluginsDir, opts.version ?? "1.2.3");
  writeFileSync(bin, versionScript(opts.version ?? "1.2.3"), { mode: 0o755 });
  const key = generateFeedKey();
  const gh = github(key, opts.releases);
  const gate = new UpdateGate();
  if (opts.busy) gate.register({ name: "turns", count: opts.busy });
  const did: string[] = [];
  gate.beforeRestart(() => { did.push("lease renewed"); opts.onRenew?.(); });
  let now = 1_000_000;
  const exited: number[] = [];
  const lines: string[] = [];
  const updater = new SelfUpdater({
    home, bin, version: opts.version ?? "1.2.3", target: TARGET, channel: opts.channel ?? "latest", publicKey: key.publicKey,
    fetch: gh.fetch, gate, restartCode: UPDATE_RESTART_EXIT_CODE, idlePollMs: 1, now: () => now,
    drain: async () => {
      did.push("drained");
      if (opts.drainMs !== undefined) {
        await Bun.sleep(opts.drainMs);
        did.push(`still closed after the drain: ${gate.closed}`);
      }
    },
    ...(opts.reopenAfterMs !== undefined ? { reopenAfterMs: opts.reopenAfterMs } : {}),
    exit: (code) => { exited.push(code); },
    log: (l) => lines.push(l),
    ...(opts.ops === undefined ? {} : { ops: opts.ops }),
    ...(opts.plugins === undefined ? {} : {
      runManifest: async () => ("says" in opts.plugins! ? opts.plugins!.says : nextSha),
      plugins: {
        dir: pluginsDir,
        stage: async (version: string, sha: string) => {
          staged.push(`${version} ${sha === nextSha ? "the new manifest" : sha}`);
          if (opts.plugins!.refuse !== undefined) return { why: opts.plugins!.refuse, ...(opts.plugins!.final ? { final: true } : {}) };
          rmSync(`${pluginsDir}.new`, { recursive: true, force: true });
          pluginsTree(`${pluginsDir}.new`, version);
          return { files: 1 };
        },
      },
    }),
  });
  return { home, bin, pluginsDir, staged, nextSha, updater, did, exited, lines, asked: gh.asked, files: gh.files, publish: gh.publish, gate, advance: (ms: number) => { now += ms; } };
}

describe("a server's daemon updating itself", () => {
  test("targets and versions", () => {
    expect(coreTargetOf("linux", "arm64")).toBe("linux-arm64");
    expect(coreTargetOf("win32", "x64")).toBe("windows-x64");
    expect(coreTargetOf("darwin", "x64")).toBeUndefined();
    expect(isNewer("1.2.4", "1.2.3")).toBe(true);
    expect(isNewer("1.10.0", "1.9.9")).toBe(true);
    expect(isNewer("1.2.3", "1.2.3")).toBe(false);
    expect(isNewer("1.2.2", "1.2.3")).toBe(false);
    expect(isNewer("1.3.0-beta.2", "1.3.0-beta.1")).toBe(true);
    expect(isNewer("1.3.0", "1.3.0-beta.9")).toBe(true);
    expect(isNewer("1.3.0-beta.9", "1.3.0")).toBe(false);
    expect(isNewer("1.3.0-beta.10", "1.3.0-beta.9")).toBe(true);
    expect(isNewer("latest", "1.0.0")).toBe(false);
  });

  posix("--version runs with nothing in its environment but PATH, and for at most its time", async () => {
    const dir = mkdtempSync(join(tmpdir(), "moss-version-check-"));
    const ok = join(dir, "ok"), env = join(dir, "env"), hang = join(dir, "hang");
    writeFileSync(ok, versionScript("1.3.0"), { mode: 0o755 });
    writeFileSync(env, script('[ -n "$PATH" ] && [ -z "$HOME$USER$MOSS_HOME" ] && echo clean'), { mode: 0o755 });
    writeFileSync(hang, script("sleep 30"), { mode: 0o755 });
    expect(await runVersion(ok)).toBe("moss 1.3.0");
    expect(await runVersion(env)).toBe("clean");
    const started = Date.now();
    expect(await runVersion(hang, 300)).toBeUndefined();
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(await runVersion(join(dir, "missing"))).toBeUndefined();
  });

  test("an older or equal release, a beta on latest, or no release at all: nothing to do", async () => {
    expect((await server({ releases: [{ version: "1.2.3", binary: versionScript("1.2.3") }] }).updater.check()).kind).toBe("up to date");
    expect((await server({ releases: [{ version: "1.2.2", binary: versionScript("1.2.2") }] }).updater.check()).kind).toBe("up to date");
    expect((await server({ releases: [{ version: "1.3.0-beta.1", binary: versionScript("1.3.0-beta.1"), prerelease: true }] }).updater.check()).kind).toBe("up to date");
    expect((await server({ releases: [] }).updater.check()).kind).toBe("up to date");
  });

  test("a list of releases that doesn't come, is cut off or isn't one is said, never taken for nothing newer; the next look goes on", async () => {
    const s = server({ releases: [{ version: "1.3.0", binary: versionScript("1.3.0") }] });
    const good = s.files.get(RELEASES)!;
    for (const bad of [undefined, enc(new TextDecoder().decode(good).slice(0, 40)), enc("<html>sign in to this network</html>"), enc('{"message":"rate limited"}')]) {
      if (bad === undefined) s.files.delete(RELEASES); else s.files.set(RELEASES, bad);
      expect(await s.updater.check()).toMatchObject({ kind: "refused", why: expect.stringContaining("list of releases could not be read") });
    }
    s.files.set(RELEASES, good);
    if (process.platform !== "win32") expect((await s.updater.check()).kind).toBe("ready");
  });

  test("a download takes as long as it needs while it moves; one that stops is given up", async () => {
    const pieces = (n: number, waitMs: number, then: "end" | "hang") => new ReadableStream<Uint8Array>({
      async start(c) {
        for (let i = 0; i < n; i++) { await Bun.sleep(waitMs); try { c.enqueue(new Uint8Array([i])); } catch { return; } }
        if (then === "end") c.close();
      },
    });
    const web = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (r) => new Response(r.url.endsWith("/slow") ? pieces(12, 60, "end") : pieces(2, 10, "hang")) });
    try {
      expect(await fetchMoving(`${web.url}slow`, { maxBytes: 100 }, 400)).toHaveLength(12);
      expect(await fetchMoving(`${web.url}stops`, { maxBytes: 100 }, 400)).toBeUndefined();
    } finally {
      await web.stop(true);
    }
  });

  posix("the local model's release, the newest in the list and a pre-release, is passed over on either channel", async () => {
    for (const channel of ["latest", "beta"] as const) {
      const s = server({ channel, releases: [{ version: "1.3.0", binary: versionScript("1.3.0") }] });
      const model = { tag_name: "local-model-lfm3-vl-2b-1add221a", draft: false, prerelease: true, assets: ["LFM3-VL-2B-QAD-Q4_0.gguf", "mmproj-LFM3-VL-2B-Q8_0.gguf", "LICENSE"].map((name) => ({ name, browser_download_url: `https://github.com/waifucave/moss/releases/download/local-model-lfm3-vl-2b-1add221a/${name}` })) };
      s.files.set(RELEASES, enc(JSON.stringify([model, ...JSON.parse(new TextDecoder().decode(s.files.get(RELEASES)!))])));
      expect(await s.updater.check()).toMatchObject({ kind: "ready" });
      expect(await runVersion(`${s.bin}.new`)).toBe("moss 1.3.0");
      expect(s.asked.filter((u) => u.includes("local-model"))).toEqual([]);
    }
  });

  test("a bad signature on the update file: refused before it is read, and the binary is never fetched", async () => {
    const s = server({ releases: [{ version: "1.3.0", binary: versionScript("1.3.0"), spoil: "feed signature" }] });
    expect(await s.updater.check()).toEqual({ kind: "refused", why: "latest-core-linux-x64.yml: bad signature" });
    expect(s.asked.some((u) => u.endsWith("/moss-core-1.3.0-linux-x64"))).toBe(false);
    expect(existsSync(`${s.bin}.new`)).toBe(false);
    expect(s.updater.ready()).toBe(false);
  });

  test("a bad hash: the binary is signed but isn't the one the update file names, so it never runs", async () => {
    const s = server({ releases: [{ version: "1.3.0", binary: versionScript("1.3.0"), spoil: "hash" }] });
    expect(await s.updater.check()).toEqual({ kind: "refused", why: "moss-core-1.3.0-linux-x64's sha512 or size doesn't match latest-core-linux-x64.yml" });
    expect(existsSync(`${s.bin}.new`)).toBe(false);
    expect(readFileSync(s.bin, "utf8")).toBe(versionScript("1.2.3"));
  });

  posix("a binary failing --version (an error, or another version) is removed and never installed", async () => {
    const failing = server({ releases: [{ version: "1.3.0", binary: script("exit 1") }] });
    expect(await failing.updater.check()).toMatchObject({ kind: "refused", why: expect.stringContaining("--version said nothing") });
    expect(existsSync(`${failing.bin}.new`)).toBe(false);
    const lying = server({ releases: [{ version: "1.3.0", binary: versionScript("1.2.3") }] });
    expect(await lying.updater.check()).toMatchObject({ kind: "refused", why: expect.stringContaining('"moss 1.2.3", not moss 1.3.0') });
    lying.updater.apply();
    await Bun.sleep(10);
    expect(lying.exited).toEqual([]);
    expect(readFileSync(lying.bin, "utf8")).toBe(versionScript("1.2.3"));
  });

  posix("a good swap: waits for idle, renews the lease, drains, swaps and exits to be started again", async () => {
    let busy = 1;
    const s = server({ releases: [{ version: "1.3.0", binary: versionScript("1.3.0") }], busy: () => busy });
    expect(await s.updater.check()).toEqual({ kind: "ready", version: "1.3.0" });
    expect(s.updater.available()).toBe("1.3.0");
    expect(s.updater.ready()).toBe(true);
    s.updater.apply();
    await Bun.sleep(20);
    expect(s.did).toEqual([]); // a turn runs: nothing stops
    busy = 0;
    for (let i = 0; i < 50 && s.exited.length === 0; i++) await Bun.sleep(10);
    expect(s.did).toEqual(["lease renewed", "drained"]);
    expect(s.exited).toEqual([UPDATE_RESTART_EXIT_CODE]);
    expect(readFileSync(s.bin, "utf8")).toBe(versionScript("1.3.0"));
    expect(readFileSync(`${s.bin}.old`, "utf8")).toBe(versionScript("1.2.3"));
    expect(existsSync(`${s.bin}.new`)).toBe(false);
    // The new version's first start is watched; once it ran long enough, the old binary goes.
    expect(beginUpdatedBoot(s.home, s.bin)).toBe("watching");
    bootWasGood(s.home, s.bin);
    expect(existsSync(`${s.bin}.old`)).toBe(false);
    expect(beginUpdatedBoot(s.home, s.bin)).toBe("normal");
  });

  posix("a binary crashing twice is rolled back to the old one, and that version is never taken again", async () => {
    const s = server({ releases: [{ version: "1.3.0", binary: versionScript("1.3.0") }] });
    await s.updater.check();
    await s.updater.swap();
    expect(s.exited).toEqual([UPDATE_RESTART_EXIT_CODE]);
    // Start 1 crashes, start 2 crashes; start 3 puts the old binary back.
    expect(beginUpdatedBoot(s.home, s.bin)).toBe("watching");
    expect(beginUpdatedBoot(s.home, s.bin)).toBe("watching");
    expect(beginUpdatedBoot(s.home, s.bin)).toBe("rolled-back");
    expect(readFileSync(s.bin, "utf8")).toBe(versionScript("1.2.3"));
    expect(existsSync(`${s.bin}.old`)).toBe(false);
    expect(rolledBack(s.home)).toEqual(["1.3.0"]);
    expect(beginUpdatedBoot(s.home, s.bin)).toBe("normal");
    // The old version, running again, doesn't take 1.3.0 a second time.
    const again = new SelfUpdater({ ...(s.updater as unknown as { d: ConstructorParameters<typeof SelfUpdater>[0] }).d });
    expect(await again.check()).toEqual({ kind: "refused", why: "1.3.0 was rolled back here" });
  });

  test("a good start also takes the old copies an app's install left beside the engine; a server's stay with its own update", () => {
    const left = (server: boolean) => {
      const home = mkdtempSync(join(tmpdir(), "moss-good-"));
      const dir = join(home, "bin", "daemon");
      mkdirSync(dir, { recursive: true });
      mkdirSync(join(home, "bin", "plugins.old"), { recursive: true });
      const names = engineSidecars(process.platform).map((s) => `${s.file}.old`);
      for (const name of ["moss-core", ...names]) writeFileSync(join(dir, name), name);
      if (server) writeFileSync(join(home, "server-install.json"), "{}");
      bootWasGood(home, join(dir, "moss-core"));
      return { names, still: names.filter((name) => existsSync(join(dir, name))), tree: existsSync(join(home, "bin", "plugins.old")) };
    };
    const app = left(false);
    expect(app.names.length).toBeGreaterThan(0);
    expect([app.still, app.tree]).toEqual([[], false]);
    const own = left(true);
    expect(own.still).toEqual(own.names);
  });

  test("the boot check never throws, and does nothing without a swap behind it", () => {
    const home = mkdtempSync(join(tmpdir(), "moss-boot-"));
    expect(beginUpdatedBoot(home, join(home, "bin", "moss-core"))).toBe("normal");
    mkdirSync(join(home, "update"));
    writeFileSync(join(home, "update", "boot.json"), "{not json");
    expect(beginUpdatedBoot(home, join(home, "bin", "moss-core"))).toBe("normal");
    expect(() => bootWasGood(home, join(home, "nowhere", "moss-core"))).not.toThrow();
  });

  test("downloads are bounded: an update file over 64 KiB, or a binary over its signed size, is refused", async () => {
    const big = server({ releases: [{ version: "1.3.0", binary: versionScript("1.3.0") }] });
    const feedUrl = [...big.files.keys()].find((u) => u.endsWith("/latest-core-linux-x64.yml"))!;
    big.files.set(feedUrl, new Uint8Array(MAX_FEED_BYTES + 1));
    expect(await big.updater.check()).toMatchObject({ kind: "refused", why: expect.stringContaining("over 65536 bytes") });
    const long = server({ releases: [{ version: "1.3.0", binary: versionScript("1.3.0") }] });
    const binUrl = [...long.files.keys()].find((u) => u.endsWith("/moss-core-1.3.0-linux-x64"))!;
    long.files.set(binUrl, enc(`${versionScript("1.3.0")}# and more`));
    expect(await long.updater.check()).toMatchObject({ kind: "refused", why: expect.stringContaining("over its") });
    // The reader itself stops at the limit.
    const stream = (chunks: string[]) => new ReadableStream<Uint8Array>({ start(c) { for (const x of chunks) c.enqueue(enc(x)); c.close(); } });
    expect(await readCapped(stream(["abc", "def"]), 6)).toEqual(enc("abcdef"));
    expect(await readCapped(stream(["abc", "defg"]), 6)).toBeUndefined();
    expect(await readCapped(null, 6)).toEqual(new Uint8Array());
  });

  test("--version's environment: PATH alone, and on Windows SystemRoot and windir too", () => {
    const env = { PATH: "/bin", HOME: "/h", SystemRoot: "C:\\Windows", windir: "C:\\Windows", MOSS_HOME: "/c" };
    expect(versionEnv(env, "linux")).toEqual({ PATH: "/bin" });
    expect(versionEnv(env, "darwin")).toEqual({ PATH: "/bin" });
    expect(versionEnv(env, "win32")).toEqual({ PATH: "/bin", SystemRoot: "C:\\Windows", windir: "C:\\Windows" });
    expect(versionEnv({ Path: "C:\\x", SYSTEMROOT: "C:\\W", WINDIR: "C:\\W" }, "win32")).toEqual({ PATH: "C:\\x", SystemRoot: "C:\\W", windir: "C:\\W" });
  });

  posix("a .new changed while it waited is refused just before the rename: the daemon keeps running, the gate reopens, the version backs off", async () => {
    const s = server({ releases: [{ version: "1.3.0", binary: versionScript("1.3.0") }] });
    expect((await s.updater.check()).kind).toBe("ready");
    writeFileSync(`${s.bin}.new`, versionScript("6.6.6"), { mode: 0o755 });
    s.updater.apply();
    for (let i = 0; i < 50 && !s.lines.some((l) => l.includes("failed")); i++) await Bun.sleep(5);
    expect(s.exited).toEqual([]);
    expect(s.did).toEqual(["lease renewed"]);
    expect(s.gate.closed).toBe(false);
    expect(readFileSync(s.bin, "utf8")).toBe(versionScript("1.2.3"));
    expect(existsSync(`${s.bin}.new`)).toBe(false);
    expect(s.lines.some((l) => l.includes("no longer the checked 1.3.0"))).toBe(true);
    expect(s.updater.ready()).toBe(false);
    // The same version waits out its back-off, then is taken again.
    expect(await s.updater.check()).toMatchObject({ kind: "refused", why: expect.stringContaining("tried again later") });
    s.advance(SWAP_BACKOFF_MS + 1);
    expect((await s.updater.check()).kind).toBe("ready");
  });

  posix("a swap that fails before the drain never exits: no restart loop", async () => {
    const s = server({ releases: [{ version: "1.3.0", binary: versionScript("1.3.0") }] });
    await s.updater.check();
    // The binaries' folder refuses the renames (as a Windows file in use would).
    chmodSync(join(s.home, "bin"), 0o555);
    try {
      await s.updater.swap();
    } finally {
      chmodSync(join(s.home, "bin"), 0o755);
    }
    expect(s.exited).toEqual([]);
    expect(s.did).toEqual([]);
    expect(readFileSync(s.bin, "utf8")).toBe(versionScript("1.2.3"));
    expect(s.lines.some((l) => l.includes("installing 1.3.0 failed, the daemon keeps running"))).toBe(true);
    // The boot count written before the renames went with the failure.
    expect(existsSync(join(s.home, "update", "boot.json"))).toBe(false);
  });

  posix("a turn that starts during the steps before the restart sends the swap back to waiting", async () => {
    let busy = 0;
    const s = server({ releases: [{ version: "1.3.0", binary: versionScript("1.3.0") }], busy: () => busy, onRenew: () => { if (busy === 0 && !started) { started = true; busy = 1; } } });
    let started = false;
    await s.updater.check();
    s.updater.apply();
    await Bun.sleep(30);
    // The turn that slipped in during the renew: nothing drained, nothing swapped, the gate open for it.
    expect(s.did).toEqual(["lease renewed"]);
    expect(s.exited).toEqual([]);
    expect(s.gate.closed).toBe(false);
    busy = 0;
    for (let i = 0; i < 50 && s.exited.length === 0; i++) await Bun.sleep(10);
    expect(s.did).toEqual(["lease renewed", "lease renewed", "drained"]);
    expect(s.exited).toEqual([UPDATE_RESTART_EXIT_CODE]);
  });

  posix("a good boot removes the old, the rolled-back and the moved-aside binaries", () => {
    const home = mkdtempSync(join(tmpdir(), "moss-good-boot-"));
    const bin = join(home, "moss-core");
    for (const f of [bin, `${bin}.old`, `${bin}.bad`, `${bin}.old-1700000000000`, `${bin}.new`]) writeFileSync(f, "x");
    bootWasGood(home, bin);
    expect(existsSync(bin)).toBe(true);
    expect(existsSync(`${bin}.new`)).toBe(true);
    for (const f of [`${bin}.old`, `${bin}.bad`, `${bin}.old-1700000000000`]) expect(existsSync(f)).toBe(false);
  });

  posix("committed once the binaries are swapped: a drain longer than the gate's reopen time still lets no turn start", async () => {
    const s = server({ releases: [{ version: "1.3.0", binary: versionScript("1.3.0") }], drainMs: 80, reopenAfterMs: 10 });
    await s.updater.check();
    s.updater.apply();
    for (let i = 0; i < 100 && s.exited.length === 0; i++) await Bun.sleep(10);
    expect(s.did).toEqual(["lease renewed", "drained", "still closed after the drain: true"]);
    expect(s.gate.committed).toBe(true);
    expect(s.exited).toEqual([UPDATE_RESTART_EXIT_CODE]);
  });

  test("a swap with nothing checked fails like any other: gate reopened, no exit", async () => {
    const s = server({ releases: [] });
    s.gate.close();
    await s.updater.swap();
    expect(s.exited).toEqual([]);
    expect(s.gate.closed).toBe(false);
    expect(s.lines.some((l) => l.includes("installing the update failed") && l.includes("no checked update"))).toBe(true);
  });

  posix("the bundled plugins update with the daemon: staged against the new binary's manifest, swapped with it, kept as .old until a good boot", async () => {
    const s = server({ releases: [{ version: "1.3.0", binary: versionScript("1.3.0") }], plugins: {} });
    const before = treeManifestSha256(s.pluginsDir);
    expect(await s.updater.check()).toEqual({ kind: "ready", version: "1.3.0" });
    expect(s.staged).toEqual(["1.3.0 the new manifest"]);
    s.updater.apply();
    for (let i = 0; i < 50 && s.exited.length === 0; i++) await Bun.sleep(10);
    expect(s.exited).toEqual([UPDATE_RESTART_EXIT_CODE]);
    expect(readFileSync(s.bin, "utf8")).toBe(versionScript("1.3.0"));
    expect(treeManifestSha256(s.pluginsDir)).toBe(s.nextSha);
    expect(treeManifestSha256(`${s.pluginsDir}.old`)).toBe(before);
    expect(existsSync(`${s.pluginsDir}.new`)).toBe(false);
    expect(pluginsDirOf(s.bin)).toBe(s.pluginsDir);
    expect(beginUpdatedBoot(s.home, s.bin)).toBe("watching");
    bootWasGood(s.home, s.bin);
    expect(existsSync(`${s.pluginsDir}.old`)).toBe(false);
  });

  posix("a rollback puts the old plugins back with the old binary", async () => {
    const s = server({ releases: [{ version: "1.3.0", binary: versionScript("1.3.0") }], plugins: {} });
    const before = treeManifestSha256(s.pluginsDir);
    await s.updater.check();
    s.updater.apply();
    for (let i = 0; i < 50 && s.exited.length === 0; i++) await Bun.sleep(10);
    expect(beginUpdatedBoot(s.home, s.bin)).toBe("watching");
    expect(beginUpdatedBoot(s.home, s.bin)).toBe("watching");
    expect(beginUpdatedBoot(s.home, s.bin)).toBe("rolled-back");
    expect(readFileSync(s.bin, "utf8")).toBe(versionScript("1.2.3"));
    expect(treeManifestSha256(s.pluginsDir)).toBe(before);
    expect(treeManifestSha256(`${s.pluginsDir}.bad`)).toBe(s.nextSha);
    bootWasGood(s.home, s.bin);
    expect(existsSync(`${s.pluginsDir}.bad`)).toBe(false);
  });

  posix("a new binary with no manifest, or plugins that can't be had, refuse the update: nothing waits", async () => {
    const none = server({ releases: [{ version: "1.3.0", binary: versionScript("1.3.0") }], plugins: { says: "none" } });
    expect(await none.updater.check()).toEqual({ kind: "refused", why: "moss-core-1.3.0-linux-x64 carries no bundled-plugins manifest" });
    expect(existsSync(`${none.bin}.new`)).toBe(false);
    const silent = server({ releases: [{ version: "1.3.0", binary: versionScript("1.3.0") }], plugins: { says: undefined } });
    expect((await silent.updater.check()).kind).toBe("refused");
    const refused = server({ releases: [{ version: "1.3.0", binary: versionScript("1.3.0") }], plugins: { refuse: "moss-plugins-1.3.0-linux-x64.tar.gz: bad signature" } });
    expect(await refused.updater.check()).toEqual({ kind: "refused", why: "the bundled plugins for 1.3.0: moss-plugins-1.3.0-linux-x64.tar.gz: bad signature" });
    expect(existsSync(`${refused.bin}.new`)).toBe(false);
    expect(refused.updater.ready()).toBe(false);
  });

  posix("a version refused for its plugins' own files is not downloaded again; a newer one is tried, and a refusal that may pass is tried again", async () => {
    const why = "moss-plugins-1.3.0-linux-x64.tar.gz: bad signature";
    const s = server({ releases: [{ version: "1.3.0", binary: versionScript("1.3.0") }], plugins: { refuse: why, final: true } });
    expect(await s.updater.check()).toEqual({ kind: "refused", why: `the bundled plugins for 1.3.0: ${why}` });
    const asked = s.asked.length;
    expect(await s.updater.check()).toEqual({ kind: "refused", why: `1.3.0 is not downloaded again while this daemon runs: its bundled plugins were refused (${why}); a newer version is taken when the feed offers one` });
    // Only the listing and the update file with its signature were read: not the binary, not the plugins.
    expect(s.asked.slice(asked).filter((u) => !u.endsWith(".yml") && !u.endsWith(".yml.sig") && !u.includes("/releases?"))).toEqual([]);
    expect(s.staged).toEqual(["1.3.0 the new manifest"]);
    s.publish({ version: "1.3.1", binary: versionScript("1.3.1") });
    expect((await s.updater.check()).kind).toBe("refused");
    expect(s.asked.some((u) => u.endsWith("/moss-core-1.3.1-linux-x64"))).toBe(true);
    expect(s.staged).toEqual(["1.3.0 the new manifest", "1.3.1 the new manifest"]);
    // A refusal that may pass (the network, a full disk) is tried again at the next check.
    const t = server({ releases: [{ version: "1.3.0", binary: versionScript("1.3.0") }], plugins: { refuse: "moss-plugins-1.3.0-linux-x64.tar.gz could not be read (or is over its 10 bytes)" } });
    await t.updater.check();
    await t.updater.check();
    expect(t.staged).toEqual(["1.3.0 the new manifest", "1.3.0 the new manifest"]);
  });

  posix("plugins.new changed while it waited: refused at the swap, the daemon keeps running on both old ones", async () => {
    const s = server({ releases: [{ version: "1.3.0", binary: versionScript("1.3.0") }], plugins: {} });
    const before = treeManifestSha256(s.pluginsDir);
    await s.updater.check();
    writeFileSync(join(`${s.pluginsDir}.new`, "moss", "planted.js"), "globalThis.x = 1;");
    await s.gate.closeForRestart({ timeoutMs: 1_000 });
    await s.updater.swap();
    expect(s.exited).toEqual([]);
    expect(s.gate.closed).toBe(false);
    expect(readFileSync(s.bin, "utf8")).toBe(versionScript("1.2.3"));
    expect(treeManifestSha256(s.pluginsDir)).toBe(before);
    expect(existsSync(`${s.pluginsDir}.new`)).toBe(false);
    expect(s.lines.at(-1)).toContain("is no longer the checked plugins for 1.3.0");
  });

  posix("__bundled-manifest is asked like --version: PATH alone, its SHA-256 or none, and nothing else counts", async () => {
    const dir = mkdtempSync(join(tmpdir(), "moss-manifest-check-"));
    const sha = "a".repeat(64);
    const answer = (name: string, body: string) => { writeFileSync(join(dir, name), script(body), { mode: 0o755 }); return join(dir, name); };
    expect(await runBundledManifest(answer("one", `[ "$1" = __bundled-manifest ] && [ -z "$HOME" ] && echo "bundled-manifest: 996 files, sha256 ${sha}"`))).toBe(sha);
    expect(await runBundledManifest(answer("none", 'echo "bundled-manifest: 0 files, sha256 none"'))).toBe("none");
    expect(await runBundledManifest(answer("odd", 'echo "bundled-manifest: refused (two)"; exit 1'))).toBeUndefined();
    expect(await runBundledManifest(answer("hang", "sleep 30"), 300)).toBeUndefined();
  });

  /** Every step a swap takes, with `look` run before each one and once after the last: a power cut can fall between
   *  any two steps (each one atomic on its own), so what `look` sees is what a restart after a cut would find. */
  const watched = (look: (step: string) => void): { ops: DurableOps; steps: string[] } => {
    const steps: string[] = [];
    const wrap = <A extends unknown[]>(name: string, fn: (...a: A) => void) => (...a: A) => { look(`before ${name}`); steps.push(name); fn(...a); };
    return { steps, ops: { rename: wrap("rename", realOps.rename), link: wrap("link", realOps.link), rm: wrap("rm", realOps.rm), syncFile: realOps.syncFile, syncDir: wrap("syncDir", realOps.syncDir) } };
  };

  posix("a power cut at any step of the swap leaves a whole binary at bin, and plugins a start can recover", async () => {
    const seen: string[] = [];
    let s!: ReturnType<typeof server>;
    let oldSha = "";
    const look = (step: string) => {
      const bin = existsSync(s.bin) ? readFileSync(s.bin, "utf8") : "missing";
      seen.push(`${step}: bin ${bin === versionScript("1.2.3") ? "old" : bin === versionScript("1.3.0") ? "new" : bin}`);
      const tree = treeManifestSha256(s.pluginsDir);
      const recoverable = tree === oldSha || tree === s.nextSha || treeManifestSha256(`${s.pluginsDir}.new`) === s.nextSha || treeManifestSha256(`${s.pluginsDir}.old`) === oldSha;
      if (!recoverable) seen.push(`${step}: plugins unrecoverable`);
    };
    const w = watched(look);
    s = server({ releases: [{ version: "1.3.0", binary: versionScript("1.3.0") }], plugins: {}, ops: w.ops });
    oldSha = treeManifestSha256(s.pluginsDir)!;
    await s.updater.check();
    s.updater.apply();
    for (let i = 0; i < 50 && s.exited.length === 0; i++) await Bun.sleep(10);
    look("after the last step");
    expect(s.exited).toEqual([UPDATE_RESTART_EXIT_CODE]);
    expect(w.steps).toEqual(["rm", "link", "syncDir", "rename", "syncDir", "rm", "rename", "rename", "syncDir"]);
    expect(seen.filter((l) => !/: bin (old|new)$/.test(l))).toEqual([]);
    // A cut between the plugins' two renames: the folder is gone, `.new` is the new tree, and the start's recovery
    // (an update watched: `.new` only) takes it back.
    rmSync(s.pluginsDir, { recursive: true, force: true });
    rmSync(`${s.pluginsDir}.new`, { recursive: true, force: true });
    pluginsTree(`${s.pluginsDir}.new`, "1.3.0");
    expect(recoverServerPlugins({ dir: s.pluginsDir, manifestSha256: s.nextSha, watching: true, log: () => {} })).toEqual({ kind: "recovered", from: ".new" });
    expect(treeManifestSha256(s.pluginsDir)).toBe(s.nextSha);
  });

  posix("a power cut at any step of a rollback leaves a whole binary, and the version is recorded before the first", async () => {
    const s = server({ releases: [{ version: "1.3.0", binary: versionScript("1.3.0") }], plugins: {} });
    await s.updater.check();
    s.updater.apply();
    for (let i = 0; i < 50 && s.exited.length === 0; i++) await Bun.sleep(10);
    expect(beginUpdatedBoot(s.home, s.bin)).toBe("watching");
    expect(beginUpdatedBoot(s.home, s.bin)).toBe("watching");
    const seen: string[] = [];
    const w = watched((step) => {
      const bin = existsSync(s.bin) ? readFileSync(s.bin, "utf8") : "missing";
      if (bin !== versionScript("1.2.3") && bin !== versionScript("1.3.0")) seen.push(`${step}: bin ${bin}`);
      if (!rolledBack(s.home).includes("1.3.0")) seen.push(`${step}: not yet recorded`);
    });
    expect(beginUpdatedBoot(s.home, s.bin, () => {}, w.ops)).toBe("rolled-back");
    expect(seen).toEqual([]);
    expect(w.steps.slice(0, 4)).toEqual(["rm", "link", "syncDir", "rename"]);
    expect(readFileSync(s.bin, "utf8")).toBe(versionScript("1.2.3"));
  });

  posix("a swap step that fails puts everything back: the old binary at bin, the old plugins, no restart", async () => {
    let renames = 0;
    const failing: DurableOps = { ...realOps, rename: (a, b) => { renames++; if (renames === 3) throw new Error("injected: the disk refused"); realOps.rename(a, b); } };
    const s = server({ releases: [{ version: "1.3.0", binary: versionScript("1.3.0") }], plugins: {}, ops: failing });
    const before = treeManifestSha256(s.pluginsDir);
    await s.updater.check();
    await s.gate.closeForRestart({ timeoutMs: 1_000 });
    await s.updater.swap();
    expect(s.exited).toEqual([]);
    expect(readFileSync(s.bin, "utf8")).toBe(versionScript("1.2.3"));
    expect(treeManifestSha256(s.pluginsDir)).toBe(before);
    expect(s.lines.at(-1)).toContain("injected: the disk refused");
  });

  test("restartWhenIdle: at the next idle moment the gate closes and commits, the daemon drains and exits to restart", async () => {
    let busy = 1;
    const s = server({ releases: [], busy: () => busy });
    s.updater.restartWhenIdle("the bundled plugins were fetched again");
    await Bun.sleep(20);
    expect(s.exited).toEqual([]);
    busy = 0;
    for (let i = 0; i < 50 && s.exited.length === 0; i++) await Bun.sleep(10);
    expect(s.gate.committed).toBe(true);
    expect(s.did).toContain("drained");
    expect(s.exited).toEqual([UPDATE_RESTART_EXIT_CODE]);
    expect(s.lines.at(-1)).toContain("the bundled plugins were fetched again");
  });

  test("Windows names: the rollback copies end in .exe, so cmd.exe and the logon task can start them", () => {
    expect(oldBinary("C:\\h\\bin\\daemon\\moss-core.exe")).toBe("C:\\h\\bin\\daemon\\moss-core.old.exe");
    expect(badBinary("C:\\h\\bin\\daemon\\moss-core.exe")).toBe("C:\\h\\bin\\daemon\\moss-core.bad.exe");
    expect(oldBinary("/h/bin/daemon/moss-core")).toBe("/h/bin/daemon/moss-core.old");
  });

  test("supervise started as the .old copy takes the binary once it is back, and only a server's", () => {
    const have = (set: string[]) => (p: string) => set.includes(p);
    expect(superviseTarget("/h/bin/daemon/moss-core.old", have(["/h/bin/daemon/moss-core"]))).toBe("/h/bin/daemon/moss-core");
    expect(superviseTarget("/h/bin/daemon/moss-core.old", have([]))).toBe("/h/bin/daemon/moss-core.old");
    expect(superviseTarget("C:/h/bin/daemon/moss-core.old.exe", have(["C:/h/bin/daemon/moss-core.exe"]))).toBe("C:/h/bin/daemon/moss-core.exe");
    expect(superviseTarget("/h/bin/daemon/moss-core", have([]))).toBe("/h/bin/daemon/moss-core");
    expect(superviseTarget("/elsewhere/x.old", have(["/elsewhere/x"]))).toBe("/elsewhere/x.old");
  });

  posix("a daemon started as .old with the binary missing finishes the swap from .new when it hashes to the recorded SHA-512", async () => {
    const s = server({ releases: [{ version: "1.3.0", binary: versionScript("1.3.0") }] });
    await s.updater.check();
    await s.gate.closeForRestart({ timeoutMs: 1_000 });
    await s.updater.swap();
    // A cut between Windows' two renames: the binary is gone, the new one still `.new`.
    const { renameSync } = await import("node:fs");
    renameSync(s.bin, `${s.bin}.new`);
    expect(healFromOld(s.home, s.bin, oldBinary(s.bin))).toEqual({ kind: "finished the swap" });
    expect(readFileSync(s.bin, "utf8")).toBe(versionScript("1.3.0"));
    expect(beginUpdatedBoot(s.home, s.bin)).toBe("watching");
  });

  posix("... and else copies itself back durably and drops the boot record; with the binary there, nothing to do", async () => {
    const s = server({ releases: [{ version: "1.3.0", binary: versionScript("1.3.0") }] });
    await s.updater.check();
    await s.gate.closeForRestart({ timeoutMs: 1_000 });
    await s.updater.swap();
    expect(healFromOld(s.home, s.bin, oldBinary(s.bin))).toEqual({ kind: "not needed" });
    rmSync(s.bin);
    writeFileSync(`${s.bin}.new`, "not the checked binary");
    expect(healFromOld(s.home, s.bin, oldBinary(s.bin))).toEqual({ kind: "restored", from: oldBinary(s.bin) });
    expect(readFileSync(s.bin, "utf8")).toBe(versionScript("1.2.3"));
    expect(beginUpdatedBoot(s.home, s.bin)).toBe("normal");
    // A daemon that isn't the .old copy never heals anything.
    rmSync(s.bin);
    expect(healFromOld(s.home, s.bin, join(s.home, "elsewhere"))).toEqual({ kind: "not needed" });
  });

  posix("a folder flush that fails after the rename is reported as swapped, never undone", async () => {
    let syncs = 0;
    const flaky: DurableOps = { ...realOps, syncDir: (p) => { syncs++; if (syncs === 2) throw new Error("injected: flush failed"); realOps.syncDir(p); } };
    const s = server({ releases: [{ version: "1.3.0", binary: versionScript("1.3.0") }], ops: flaky });
    await s.updater.check();
    s.updater.apply();
    for (let i = 0; i < 50 && s.exited.length === 0; i++) await Bun.sleep(10);
    expect(s.exited).toEqual([UPDATE_RESTART_EXIT_CODE]);
    expect(readFileSync(s.bin, "utf8")).toBe(versionScript("1.3.0"));
    expect(s.lines.some((l) => l.includes("is swapped in, but flushing its folder failed: injected: flush failed"))).toBe(true);
  });

  test("replaceBinary on this OS (links on macOS and Linux, renames on Windows): the new one in place, the old one aside, a failure undone", () => {
    const dir = mkdtempSync(join(tmpdir(), "moss-replace-"));
    const bin = join(dir, process.platform === "win32" ? "moss-core.exe" : "moss-core");
    writeFileSync(bin, "old");
    writeFileSync(`${bin}.new`, "new");
    expect(replaceBinary(bin, `${bin}.new`, oldBinary(bin))).toBeUndefined();
    expect(readFileSync(bin, "utf8")).toBe("new");
    expect(readFileSync(oldBinary(bin), "utf8")).toBe("old");
    expect(existsSync(`${bin}.new`)).toBe(false);
    const refusing: DurableOps = { ...realOps, rename: (a, b) => { if (a.endsWith(".missing")) throw new Error("injected"); realOps.rename(a, b); } };
    expect(() => replaceBinary(bin, `${bin}.missing`, oldBinary(bin), refusing)).toThrow("injected");
    expect(readFileSync(bin, "utf8")).toBe("new");
  });

  // Windows is where healing happens: these build the state a cut between its two renames leaves, with its .exe names,
  // from plain files, so they run on every OS (CI's Windows leg included).
  const cutBetweenRenames = (newBytes: string, recorded: string) => {
    const home = mkdtempSync(join(tmpdir(), "moss-heal-"));
    const bin = join(home, "bin", "daemon", "moss-core.exe");
    mkdirSync(join(home, "bin", "daemon"), { recursive: true });
    mkdirSync(join(home, "update"), { recursive: true });
    writeFileSync(oldBinary(bin), "old version");
    writeFileSync(`${bin}.new`, newBytes);
    writeFileSync(join(home, "update", "boot.json"), JSON.stringify({ version: "1.3.0", boots: 0, sha512: createHash("sha512").update(recorded).digest("base64") }));
    return { home, bin };
  };

  test("healing, Windows names: .new that hashes to the recorded SHA-512 finishes the swap, and its starts stay watched", () => {
    const c = cutBetweenRenames("new version", "new version");
    expect(healFromOld(c.home, c.bin, oldBinary(c.bin))).toEqual({ kind: "finished the swap" });
    expect(readFileSync(c.bin, "utf8")).toBe("new version");
    expect(existsSync(`${c.bin}.new`)).toBe(false);
    expect(beginUpdatedBoot(c.home, c.bin)).toBe("watching");
    expect(superviseTarget(oldBinary(c.bin))).toBe(c.bin);
  });

  test("healing, Windows names: a .new that doesn't hash to it restores the old copy and drops the record", () => {
    const c = cutBetweenRenames("something else", "new version");
    expect(healFromOld(c.home, c.bin, oldBinary(c.bin))).toEqual({ kind: "restored", from: oldBinary(c.bin) });
    expect(readFileSync(c.bin, "utf8")).toBe("old version");
    expect(existsSync(join(c.home, "update", "boot.json"))).toBe(false);
    expect(healFromOld(c.home, c.bin, oldBinary(c.bin))).toEqual({ kind: "not needed" });
  });
});
