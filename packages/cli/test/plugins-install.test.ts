// The bundled plugins on a server (src/plugins-install.ts), against a fake release served from memory with a throwaway
// key, on a temp home: the install of exactly the tree the core's manifest names, then left in place; a tarball that
// isn't that tree, a tampered tarball or update file, a tarball another version names, the wrong tag or channel, and a
// core with no manifest, each refused with the folder untouched; with 1.2.3's plugins in place, a 1.2.4 tarball with
// one file damaged, a bad signature, a path out of the folder or more bytes than it signs, each refused with 1.2.3's
// left whole and nothing staged or downloaded left beside it; a swap keeping `.old`; the start's local recovery from
// `.new` or `.old`; the back-off; one lock, and no swap once the gate committed. The tarball is served in small pieces,
// as a download streams it. Nothing reaches the network or a real home.
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { gzipSync } from "node:zlib";
import { formatBundledManifest, measureBundledTree } from "@waifucave/moss-core";
import { formatCoreFeed, generateFeedKey, packTarball, pluginsFeedFile, pluginsTarballFile, signFeed, signFeedDigest, type TarballFile } from "@waifucave/moss-update-feed";
import { ensureServerPlugins, fetchBackoffFile, httpOpen, manifestSha256, measureTree, PluginsLock, recoverServerPlugins, serverPluginsDir, stageServerPlugins, swapPluginsIn, treeManifestSha256, type Opener } from "../src/plugins-install";
import { runBundledManifest, type Fetcher } from "../src/self-update";

const enc = (s: string) => new TextEncoder().encode(s);
const TARGET = "linux-x64" as const;
const tagUrl = (version: string) => `https://api.github.com/repos/waifucave/moss/releases/tags/v${version}`;

const TREE: TarballFile[] = [
  { path: "moss/moss.json", bytes: enc(`{"id":"moss"}`), executable: false },
  { path: "moss/bin/run.sh", bytes: enc("#!/bin/sh\necho hi\n"), executable: true },
  { path: "alpha/moss.json", bytes: enc(`{"id":"alpha"}`), executable: false },
];

/** The SHA-256 of the manifest text a core built with `files` carries. */
function coreManifestSha(files: readonly TarballFile[]): string {
  const m: Record<string, { sha256: string; size: number }> = {};
  for (const f of files) m[f.path] = { sha256: createHash("sha256").update(f.bytes).digest("hex"), size: f.bytes.length };
  return createHash("sha256").update(formatBundledManifest({ files: m })).digest("hex");
}

interface Release {
  tag: string; version: string; tree?: TarballFile[];
  /** A gzipped tarball made by hand (one `packTarball` won't make), served, listed and signed as the release's. */
  raw?: Uint8Array;
  spoil?: "tarball" | "feed signature" | "tarball signature"; names?: string; prerelease?: boolean; tagName?: string;
}

function github(key: { privateKey: string }, releases: Release[]) {
  const files = new Map<string, Uint8Array>();
  const list = releases.map((r) => {
    const url = (name: string) => `https://github.com/waifucave/moss/releases/download/${r.tag}/${name}`;
    const tarName = pluginsTarballFile(r.version, TARGET);
    const signed = r.raw ?? packTarball(r.tree ?? TREE);
    const served = r.spoil === "tarball" ? (() => { const b = new Uint8Array(signed); b[b.length - 9]! ^= 1; return b; })() : signed;
    const feed = enc(formatCoreFeed({ version: r.version, file: r.names ?? tarName, sha512: createHash("sha512").update(signed).digest("base64"), size: signed.length }));
    const assets: Array<{ name: string; browser_download_url: string }> = [];
    const put = (name: string, bytes: Uint8Array) => { files.set(url(name), bytes); assets.push({ name, browser_download_url: url(name) }); };
    for (const ch of ["latest", "beta"] as const) {
      const name = pluginsFeedFile(ch, TARGET);
      put(name, feed);
      put(`${name}.sig`, enc(signFeed(name, r.spoil === "feed signature" ? enc("another file") : feed, key.privateKey)));
    }
    put(tarName, served);
    put(`${tarName}.sig`, enc(signFeed(tarName, r.spoil === "tarball signature" ? enc("another tarball") : signed, key.privateKey)));
    const release = { tag_name: r.tagName ?? r.tag, draft: false, prerelease: r.prerelease ?? false, assets };
    files.set(tagUrl(r.tag.slice(1)), enc(JSON.stringify(release)));
    return release;
  });
  void list;
  const asked: string[] = [];
  const fetch: Fetcher = async (u, opts) => {
    asked.push(u);
    const b = files.get(u);
    return b !== undefined && b.length <= opts.maxBytes ? b : undefined;
  };
  // The tarball as a download streams it: in small odd pieces, so every read crosses a block's edge somewhere.
  const open: Opener = async (u, opts) => {
    const b = await fetch(u, { maxBytes: Number.MAX_SAFE_INTEGER });
    if (b === undefined) return undefined;
    void opts;
    return (function* () { for (let i = 0; i < b.length; i += 7) yield b.subarray(i, i + 7); })();
  };
  return { fetch, open, asked };
}

function server(releases: Release[]) {
  const home = mkdtempSync(join(tmpdir(), "moss-plugins-install-"));
  const key = generateFeedKey();
  const gh = github(key, releases);
  const lines: string[] = [];
  const dir = serverPluginsDir(home);
  let committed = false;
  let now = 1_000_000;
  const deps = (version: string, sha: string | undefined) => ({
    dir, home, version, manifestSha256: sha, target: TARGET, channel: "latest" as const, publicKey: key.publicKey, fetch: gh.fetch, open: gh.open,
    committed: () => committed, now: () => now, log: (l: string) => lines.push(l),
  });
  return { home, dir, deps, gh, lines, commit: () => { committed = true; }, advance: (ms: number) => { now += ms; } };
}

describe("the bundled plugins on a server", () => {
  test("install: fetched, checked against the core's manifest and swapped in whole; then left in place", async () => {
    const s = server([{ tag: "v1.2.3", version: "1.2.3" }]);
    expect(s.dir).toBe(join(s.home, "bin", "plugins"));
    expect(await ensureServerPlugins(s.deps("1.2.3", coreManifestSha(TREE)))).toEqual({ kind: "installed", version: "1.2.3", files: 3 });
    expect(readFileSync(join(s.dir, "moss", "moss.json"), "utf8")).toBe(`{"id":"moss"}`);
    if (process.platform !== "win32") {
      expect(statSync(join(s.dir, "moss", "bin", "run.sh")).mode & 0o777).toBe(0o755);
      expect(statSync(join(s.dir, "alpha", "moss.json")).mode & 0o777).toBe(0o644);
    }
    expect(treeManifestSha256(s.dir)).toBe(coreManifestSha(TREE));
    expect(existsSync(`${s.dir}.new`)).toBe(false);
    const asked = s.gh.asked.length;
    expect(await ensureServerPlugins(s.deps("1.2.3", coreManifestSha(TREE)))).toEqual({ kind: "in place" });
    expect(s.gh.asked.length).toBe(asked);
  });

  test("a folder changed since (a file edited, one added) is fetched again", async () => {
    const s = server([{ tag: "v1.2.3", version: "1.2.3" }]);
    await ensureServerPlugins(s.deps("1.2.3", coreManifestSha(TREE)));
    writeFileSync(join(s.dir, "alpha", "extra.js"), "globalThis.x = 1;");
    expect((await ensureServerPlugins(s.deps("1.2.3", coreManifestSha(TREE)))).kind).toBe("installed");
    expect(existsSync(join(s.dir, "alpha", "extra.js"))).toBe(false);
    expect(existsSync(`${s.dir}.old`)).toBe(false);
  });

  test("a tarball that isn't the tree the core's manifest names is refused, and the folder stays as it was", async () => {
    const other = [...TREE.slice(0, 2), { path: "alpha/moss.json", bytes: enc(`{"id":"alphA"}`), executable: false }];
    const s = server([{ tag: "v1.2.3", version: "1.2.3", tree: other }]);
    mkdirSync(join(s.dir, "keep"), { recursive: true });
    writeFileSync(join(s.dir, "keep", "x"), "x");
    const r = await ensureServerPlugins(s.deps("1.2.3", coreManifestSha(TREE)));
    expect(r).toEqual({ kind: "refused", why: "moss-plugins-1.2.3-linux-x64.tar.gz isn't the tree this core's manifest names" });
    expect(readFileSync(join(s.dir, "keep", "x"), "utf8")).toBe("x");
    expect(existsSync(`${s.dir}.new`)).toBe(false);
  });

  test("a tampered tarball, a tampered update file, an update file naming another file, or no release: refused", async () => {
    const sha = coreManifestSha(TREE);
    const tampered = server([{ tag: "v1.2.3", version: "1.2.3", spoil: "tarball" }]);
    expect(await ensureServerPlugins(tampered.deps("1.2.3", sha))).toEqual({ kind: "refused", why: "moss-plugins-1.2.3-linux-x64.tar.gz: bad signature" });
    const feed = server([{ tag: "v1.2.3", version: "1.2.3", spoil: "feed signature" }]);
    expect(await ensureServerPlugins(feed.deps("1.2.3", sha))).toEqual({ kind: "refused", why: "latest-plugins-linux-x64.yml: bad signature" });
    expect(feed.gh.asked.some((u) => u.endsWith(".tar.gz"))).toBe(false);
    const names = server([{ tag: "v1.2.3", version: "1.2.3", names: "moss-plugins-1.2.2-linux-x64.tar.gz" }]);
    expect((await ensureServerPlugins(names.deps("1.2.3", sha))).kind).toBe("refused");
    const none = server([{ tag: "v1.2.2", version: "1.2.2" }]);
    expect(await ensureServerPlugins(none.deps("1.2.3", sha))).toEqual({ kind: "refused", why: "release v1.2.3 could not be read" });
    for (const s of [tampered, feed, names, none]) expect(existsSync(s.dir)).toBe(false);
  });

  test("a core with no manifest installs nothing", async () => {
    const s = server([{ tag: "v1.2.3", version: "1.2.3" }]);
    expect(await ensureServerPlugins(s.deps("1.2.3", undefined))).toEqual({ kind: "refused", why: "this core carries no bundled-plugins manifest" });
    expect(s.gh.asked).toEqual([]);
  });

  test("staged as .new, then swapped keeping .old (a self-update's swap); a rollback finds it", async () => {
    const s = server([{ tag: "v1.2.4", version: "1.2.4", tree: [...TREE, { path: "alpha/new.js", bytes: enc("1"), executable: false }] }, { tag: "v1.2.3", version: "1.2.3" }]);
    await ensureServerPlugins(s.deps("1.2.3", coreManifestSha(TREE)));
    const next = [...TREE, { path: "alpha/new.js", bytes: enc("1"), executable: false }];
    expect(await stageServerPlugins(s.deps("1.2.4", coreManifestSha(next)))).toEqual({ files: 4 });
    expect(treeManifestSha256(`${s.dir}.new`)).toBe(coreManifestSha(next));
    swapPluginsIn(s.dir, true);
    expect(treeManifestSha256(s.dir)).toBe(coreManifestSha(next));
    expect(treeManifestSha256(`${s.dir}.old`)).toBe(coreManifestSha(TREE));
    expect(existsSync(`${s.dir}.new`)).toBe(false);
  });

  test("manifestSha256 is the hash of the manifest's one text form", () => {
    const m = { files: { "a/b": { sha256: "0".repeat(64), size: 1 } } };
    expect(manifestSha256(m)).toBe(createHash("sha256").update(formatBundledManifest(m)).digest("hex"));
  });
});

describe("a bad tarball leaves the plugins in place, working, and says what was wrong", () => {
  const NEXT = [...TREE, { path: "alpha/new.js", bytes: enc("1"), executable: false }];
  /** A server with 1.2.3's plugins in place, offered 1.2.4 as `next` says. */
  async function installedThenOffered(next: Omit<Release, "tag" | "version">) {
    const s = server([{ tag: "v1.2.4", version: "1.2.4", ...next }, { tag: "v1.2.3", version: "1.2.3" }]);
    expect((await ensureServerPlugins(s.deps("1.2.3", coreManifestSha(TREE)))).kind).toBe("installed");
    return s;
  }
  /** The plugins in place are 1.2.3's, whole, and nothing of the try is left beside them. */
  const untouched = (s: ReturnType<typeof server>) => {
    expect(treeManifestSha256(s.dir)).toBe(coreManifestSha(TREE));
    expect(readFileSync(join(s.dir, "moss", "moss.json"), "utf8")).toBe(`{"id":"moss"}`);
    for (const left of [`${s.dir}.new`, `${s.dir}.new.download`]) expect(`${left} ${existsSync(left)}`).toBe(`${left} false`);
  };

  test("one file damaged (its hash isn't the manifest's), in a tarball signed as it is: refused", async () => {
    const damaged = NEXT.map((f) => (f.path === "moss/bin/run.sh" ? { ...f, bytes: enc("#!/bin/sh\necho HI\n") } : f));
    const s = await installedThenOffered({ tree: damaged });
    expect(await stageServerPlugins(s.deps("1.2.4", coreManifestSha(NEXT)))).toEqual({ why: "moss-plugins-1.2.4-linux-x64.tar.gz isn't the tree this core's manifest names", final: true });
    untouched(s);
  });

  test("a bad signature over the tarball, or its bytes changed on the way: refused before anything is unpacked", async () => {
    for (const spoil of ["tarball signature", "tarball"] as const) {
      const s = await installedThenOffered({ tree: NEXT, spoil });
      expect(await stageServerPlugins(s.deps("1.2.4", coreManifestSha(NEXT)))).toEqual({ why: "moss-plugins-1.2.4-linux-x64.tar.gz: bad signature", final: true });
      untouched(s);
    }
  });

  test("a path out of the folder, after files already written to the staging folder: refused, nothing written outside", async () => {
    // Two good files, then `../evil`: a tar packTarball won't write, signed and listed as the release's.
    const header = (name: string, size: number) => {
      const h = new Uint8Array(512);
      const put = (at: number, t: string) => h.set(enc(t), at);
      put(0, name); put(100, "0000644\0"); put(108, "0000000\0"); put(116, "0000000\0"); put(124, `${size.toString(8).padStart(11, "0")}\0`); put(136, "00000000000\0");
      put(148, "        "); put(156, "0"); put(257, "ustar\0"); put(263, "00");
      let sum = 0;
      for (const b of h) sum += b;
      put(148, `${sum.toString(8).padStart(6, "0")}\0 `);
      return h;
    };
    const body = (text: string) => { const b = Buffer.alloc(512); b.write(text); return b; };
    const raw = new Uint8Array(gzipSync(Buffer.concat([header("alpha/moss.json", 2), body("{}"), header("moss/moss.json", 2), body("{}"), header("../evil", 4), body("evil"), Buffer.alloc(1024)])));
    const s = await installedThenOffered({ raw });
    const r = await stageServerPlugins(s.deps("1.2.4", coreManifestSha(NEXT)));
    expect(r).toEqual({ why: `moss-plugins-1.2.4-linux-x64.tar.gz: "../evil" is not a plain relative path`, final: true });
    expect(existsSync(join(s.home, "bin", "evil"))).toBe(false);
    untouched(s);
  });

  test("a tarball longer than its signed size: the download stops there, refused", async () => {
    const s = server([{ tag: "v1.2.4", version: "1.2.4", tree: NEXT }, { tag: "v1.2.3", version: "1.2.3" }]);
    await ensureServerPlugins(s.deps("1.2.3", coreManifestSha(TREE)));
    // The listing's tarball served with a byte more than the update file signs.
    const open: Opener = async (u, opts) => {
      const it = await s.gh.open(u, opts);
      if (it === undefined || !u.endsWith(".tar.gz")) return it;
      return (async function* () { yield* it; yield new Uint8Array([0]); })();
    };
    expect(await stageServerPlugins({ ...s.deps("1.2.4", coreManifestSha(NEXT)), open })).toEqual({ why: "moss-plugins-1.2.4-linux-x64.tar.gz could not be read (or is over its " + (packTarball(NEXT).length) + " bytes)" });
    untouched(s);
  });

  test("the folder is measured a piece at a time, as core measures it: the same manifest, symlinks refused", async () => {
    const s = server([{ tag: "v1.2.3", version: "1.2.3" }]);
    await ensureServerPlugins(s.deps("1.2.3", coreManifestSha(TREE)));
    writeFileSync(join(s.dir, "alpha", "big.bin"), Buffer.alloc(3 * 1024 * 1024 + 5, 9));
    expect(manifestSha256(measureTree(s.dir))).toBe(manifestSha256(measureBundledTree(s.dir)));
    if (process.platform !== "win32") {
      symlinkSync(join(s.dir, "alpha", "big.bin"), join(s.dir, "alpha", "link"));
      expect(() => measureTree(s.dir)).toThrow("a symlink");
    }
  });
});

describe("the release is the core's own tag, on its channel", () => {
  test("only releases/tags/v<version> is asked, and a beta or a mislabelled tag is refused on latest", async () => {
    const sha = coreManifestSha(TREE);
    const ok = server([{ tag: "v1.2.3", version: "1.2.3" }]);
    expect((await ensureServerPlugins(ok.deps("1.2.3", sha))).kind).toBe("installed");
    expect(ok.gh.asked[0]).toBe(tagUrl("1.2.3"));
    expect(ok.gh.asked.some((u) => u.includes("per_page"))).toBe(false);
    const beta = server([{ tag: "v1.2.3", version: "1.2.3", prerelease: true }]);
    expect(await ensureServerPlugins(beta.deps("1.2.3", sha))).toEqual({ kind: "refused", why: "release v1.2.3 is a beta, and this server takes latest" });
    const other = server([{ tag: "v1.2.3", version: "1.2.3", tagName: "v1.2.4" }]);
    expect(await ensureServerPlugins(other.deps("1.2.3", sha))).toEqual({ kind: "refused", why: "release v1.2.3 is not a published release of that tag" });
  });
});

describe("the start: local copies first, a back-off, one lock", () => {
  /** A folder at `path` holding `files`. */
  const write = (path: string, files: readonly TarballFile[]) => {
    for (const f of files) { mkdirSync(join(path, f.path, ".."), { recursive: true }); writeFileSync(join(path, f.path), f.bytes); }
  };
  const OLD_TREE = [{ path: "moss/moss.json", bytes: enc(`{"id":"moss","old":true}`), executable: false }];

  test("a power cut mid-swap: .new (the update's) or .old (a rollback's) that measures to the manifest is taken back, no download", () => {
    const s = server([]);
    write(`${s.dir}.new`, TREE);
    expect(recoverServerPlugins({ dir: s.dir, manifestSha256: coreManifestSha(TREE), watching: true, log: () => {} })).toEqual({ kind: "recovered", from: ".new" });
    expect(treeManifestSha256(s.dir)).toBe(coreManifestSha(TREE));
    const r = server([]);
    write(r.dir, TREE);
    write(`${r.dir}.old`, OLD_TREE);
    expect(recoverServerPlugins({ dir: r.dir, manifestSha256: coreManifestSha(OLD_TREE), watching: false, log: () => {} })).toEqual({ kind: "recovered", from: ".old" });
    expect(treeManifestSha256(r.dir)).toBe(coreManifestSha(OLD_TREE));
    expect(r.gh.asked).toEqual([]);
  });

  test("while an update is watched, the folder .new replaces is kept as .old (the rollback's); an existing .old stays", () => {
    const s = server([]);
    write(s.dir, OLD_TREE);
    write(`${s.dir}.new`, TREE);
    expect(recoverServerPlugins({ dir: s.dir, manifestSha256: coreManifestSha(TREE), watching: true, log: () => {} })).toEqual({ kind: "recovered", from: ".new" });
    expect(treeManifestSha256(`${s.dir}.old`)).toBe(coreManifestSha(OLD_TREE));
    expect(existsSync(`${s.dir}.bad`)).toBe(false);
    const t = server([]);
    write(t.dir, OLD_TREE);
    write(`${t.dir}.new`, TREE);
    write(`${t.dir}.old`, OLD_TREE.map((f) => ({ ...f, bytes: enc("older") })));
    recoverServerPlugins({ dir: t.dir, manifestSha256: coreManifestSha(TREE), watching: true, log: () => {} });
    expect(readFileSync(join(`${t.dir}.old`, "moss", "moss.json"), "utf8")).toBe("older");
  });

  test("while an update is watched, .old (the rollback's copy) is never taken or removed; nothing matching: nothing done", () => {
    const s = server([]);
    write(s.dir, OLD_TREE);
    write(`${s.dir}.old`, TREE);
    expect(recoverServerPlugins({ dir: s.dir, manifestSha256: coreManifestSha(TREE), watching: true, log: () => {} })).toBeUndefined();
    expect(treeManifestSha256(`${s.dir}.old`)).toBe(coreManifestSha(TREE));
    expect(recoverServerPlugins({ dir: s.dir, manifestSha256: coreManifestSha([]), watching: false, log: () => {} })).toBeUndefined();
  });

  test("a failing refetch backs off (kept in a marker), doubling, and a success clears it", async () => {
    const s = server([{ tag: "v1.2.3", version: "1.2.3", spoil: "tarball" }]);
    const sha = coreManifestSha(TREE);
    expect((await ensureServerPlugins(s.deps("1.2.3", sha))).kind).toBe("refused");
    const first = JSON.parse(readFileSync(fetchBackoffFile(s.home), "utf8"));
    expect(first.failures).toBe(1);
    const asked = s.gh.asked.length;
    const waiting = await ensureServerPlugins(s.deps("1.2.3", sha));
    expect(waiting.kind === "refused" && waiting.why).toContain("tried again after");
    expect(s.gh.asked.length).toBe(asked);
    s.advance(first.until - 1_000_000 + 1);
    await ensureServerPlugins(s.deps("1.2.3", sha));
    expect(JSON.parse(readFileSync(fetchBackoffFile(s.home), "utf8")).failures).toBe(2);
    write(s.dir, TREE);
    expect(await ensureServerPlugins(s.deps("1.2.3", sha))).toEqual({ kind: "in place" });
    expect(existsSync(fetchBackoffFile(s.home))).toBe(false);
  });

  test("what a crash left of a refetch or a download is removed at the next start, the plugins in place or not; .new stays", async () => {
    const s = server([{ tag: "v1.2.3", version: "1.2.3" }]);
    const sha = coreManifestSha(TREE);
    const leave = () => {
      write(`${s.dir}.fetch`, OLD_TREE);
      for (const f of [`${s.dir}.fetch.download`, `${s.dir}.new.download`]) writeFileSync(f, "half a tarball");
      write(`${s.dir}.new`, TREE);
    };
    const gone = () => {
      for (const left of [`${s.dir}.fetch`, `${s.dir}.fetch.download`, `${s.dir}.new.download`]) expect(`${left} ${existsSync(left)}`).toBe(`${left} false`);
      expect(treeManifestSha256(`${s.dir}.new`)).toBe(sha);
    };
    leave();
    expect((await ensureServerPlugins(s.deps("1.2.3", sha))).kind).toBe("installed");
    gone();
    leave();
    expect(await ensureServerPlugins(s.deps("1.2.3", sha))).toEqual({ kind: "in place" });
    gone();
    // A self-update's staging removes its own download a crash left, even when it refuses at once.
    writeFileSync(`${s.dir}.new.download`, "half a tarball");
    expect(await stageServerPlugins(s.deps("1.2.3", undefined))).toEqual({ why: "this core carries no bundled-plugins manifest" });
    expect(existsSync(`${s.dir}.new.download`)).toBe(false);
  });

  test("the refetch stages in .fetch, never a self-update's .new, and never swaps once the gate committed", async () => {
    const s = server([{ tag: "v1.2.3", version: "1.2.3" }]);
    write(`${s.dir}.new`, OLD_TREE);
    s.commit();
    expect(await ensureServerPlugins(s.deps("1.2.3", coreManifestSha(TREE)))).toEqual({ kind: "refused", why: "an update's restart is under way; the folder is left to it" });
    expect(existsSync(s.dir)).toBe(false);
    expect(existsSync(`${s.dir}.fetch`)).toBe(false);
    expect(treeManifestSha256(`${s.dir}.new`)).toBe(coreManifestSha(OLD_TREE));
  });

  test("one lock: what runs in it runs one at a time, in order, and a failure doesn't stop the next", async () => {
    const lock = new PluginsLock();
    const seen: string[] = [];
    const a = lock.run(async () => { seen.push("a start"); await Bun.sleep(20); seen.push("a end"); });
    const b = lock.run(async () => { seen.push("b"); throw new Error("b failed"); });
    const c = lock.run(() => { seen.push("c"); return 3; });
    await a;
    await expect(b).rejects.toThrow("b failed");
    expect(await c).toBe(3);
    expect(seen).toEqual(["a start", "a end", "b", "c"]);
  });
});

// A real release's tarball, as the release build makes it (CI's packages job: the built moss-core and its
// moss-plugins tarball, named by MOSS_CAPPED_PLUGINS_CORE and MOSS_CAPPED_PLUGINS_TARBALL), installed the way a server
// installs it: over a local HTTP server, signed with a throwaway key, with an older plugin set in place first. CI runs
// it alone in a 1 GiB memory cgroup with no swap (MOSS_CAPPED_PLUGINS_MEMORY_MAX names the cap, which the row reads back
// from the cgroup before it starts). Skipped where none of them is set.
const CAPPED = { core: process.env.MOSS_CAPPED_PLUGINS_CORE, tarball: process.env.MOSS_CAPPED_PLUGINS_TARBALL, cap: process.env.MOSS_CAPPED_PLUGINS_MEMORY_MAX };
describe("a real release's tarball", () => {
  // Skipped only when none is set: CI's step sets all three, so a name lost on the way fails the row instead.
  test.skipIf(CAPPED.core === undefined && CAPPED.tarball === undefined && CAPPED.cap === undefined)("installs over an older set on a server held to its memory cap", async () => {
    expect(`core ${CAPPED.core !== undefined}, tarball ${CAPPED.tarball !== undefined}`).toBe("core true, tarball true");
    const core = CAPPED.core!, tarball = CAPPED.tarball!;
    // The cap is really there: this process's cgroup holds it, and no swap behind it.
    const group = () => readFileSync("/proc/self/cgroup", "utf8").trim().split("\n").find((l) => l.startsWith("0::"))!.slice(3);
    if (CAPPED.cap !== undefined) {
      const max = readFileSync(`/sys/fs/cgroup${group()}/memory.max`, "utf8").trim();
      const swap = readFileSync(`/sys/fs/cgroup${group()}/memory.swap.max`, "utf8").trim();
      console.log(`capped row: cgroup ${group()}: memory.max ${max}, memory.swap.max ${swap}`);
      expect(`${max} ${swap}`).toBe(`${CAPPED.cap} 0`);
    }
    const m = /^moss-plugins-(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)-(darwin-arm64|linux-x64|linux-arm64|windows-x64)\.tar\.gz$/.exec(basename(tarball));
    expect(m).not.toBeNull();
    const [, version, target] = m! as unknown as [string, string, "linux-x64"];
    const sha = await runBundledManifest(core);
    expect(sha).toMatch(/^[0-9a-f]{64}$/);
    // The tarball's SHA-512 and size, read a piece at a time, signed with a throwaway key as the release step signs.
    const h = createHash("sha512");
    let size = 0;
    const fd = openSync(tarball, "r");
    const buf = Buffer.allocUnsafe(1024 * 1024);
    for (let n = readSync(fd, buf, 0, buf.length, null); n > 0; n = readSync(fd, buf, 0, buf.length, null)) { h.update(buf.subarray(0, n)); size += n; }
    closeSync(fd);
    const digest = h.digest();
    const key = generateFeedKey();
    const tarName = basename(tarball), feedName = pluginsFeedFile("latest", target);
    const feed = enc(formatCoreFeed({ version, file: tarName, sha512: digest.toString("base64"), size }));
    const small = new Map<string, Uint8Array>([[feedName, feed], [`${feedName}.sig`, enc(signFeed(feedName, feed, key.privateKey))], [`${tarName}.sig`, enc(signFeedDigest(tarName, digest, key.privateKey))]]);
    // The tarball streams from disk (Bun.file), as a release's file server would send it.
    const http = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (req) => {
      const name = decodeURIComponent(new URL(req.url).pathname.slice(1));
      if (name === tarName) return new Response(Bun.file(tarball));
      const b = small.get(name);
      return b === undefined ? new Response("", { status: 404 }) : new Response(Buffer.from(b));
    } });
    try {
      const base = `http://127.0.0.1:${http.port}`;
      const release = { tag_name: `v${version}`, draft: false, prerelease: false, assets: [...small.keys(), tarName].map((name) => ({ name, browser_download_url: `${base}/${encodeURIComponent(name)}` })) };
      const fetch: Fetcher = async (u, opts) => {
        if (u.startsWith("https://api.github.com/")) return u.endsWith(`/releases/tags/v${version}`) ? enc(JSON.stringify(release)) : undefined;
        const b = small.get(decodeURIComponent(new URL(u).pathname.slice(1)));
        return b !== undefined && b.length <= opts.maxBytes ? b : undefined;
      };
      const home = mkdtempSync(join(tmpdir(), "moss-plugins-capped-"));
      const dir = serverPluginsDir(home);
      const OLD = [{ path: "moss/moss.json", bytes: enc(`{"id":"moss","old":true}`), executable: false }];
      for (const f of OLD) { mkdirSync(join(dir, "moss"), { recursive: true }); writeFileSync(join(dir, f.path), f.bytes); }
      const started = performance.now();
      const r = await ensureServerPlugins({ dir, home, version, manifestSha256: sha, target, channel: "latest", publicKey: key.publicKey, fetch, open: httpOpen, committed: () => false, log: () => {} });
      const seconds = ((performance.now() - started) / 1000).toFixed(1);
      const rssMiB = (process.resourceUsage().maxRSS / 1024).toFixed(0);
      let peak = "";
      try { peak = `, the cgroup's peak (page cache counted) ${(Number(readFileSync(`/sys/fs/cgroup${group()}/memory.peak`, "utf8")) / 1048576).toFixed(0)} MiB`; } catch { /* no cgroup v2 here */ }
      console.log(`capped row: ${tarName} (${(size / 1048576).toFixed(1)} MiB packed): ${JSON.stringify(r)} in ${seconds} s; this process's peak RSS ${rssMiB} MiB${peak}`);
      expect(r.kind).toBe("installed");
      expect(treeManifestSha256(dir)).toBe(sha!);
      for (const left of [`${dir}.fetch`, `${dir}.fetch.download`]) expect(`${left} ${existsSync(left)}`).toBe(`${left} false`);
    } finally {
      http.stop(true);
    }
  }, 20 * 60_000);
});
