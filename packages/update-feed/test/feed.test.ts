// The update feed's signature with a throwaway key: a good file under its own name passes, and anything else is
// refused, without a throw.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { coreBinaryFile, coreFeedFile, CORE_TARGETS, FEED_NAME, MOSS_APP_FEED_PREFIX, formatCoreFeed, generateFeedKey, parseCoreFeed, publicKeyFromRaw, publicKeyOf, rawPublicKey, signedMessage, signedMessageOfDigest, signFeed, signFeedDigest, UPDATE_FEED_PUBLIC_KEY, verifyFeed, verifyFeedDigest } from "../src/index";

const feed = new TextEncoder().encode("version: 1.2.3\nfiles:\n  - url: MOSS-Code-1.2.3-mac.zip\n    sha512: abc\n");

describe("the update feed's signature", () => {
  test("signs and checks an update file under its name", () => {
    const key = generateFeedKey();
    expect(publicKeyOf(key.privateKey)).toBe(key.publicKey);
    expect(rawPublicKey(publicKeyFromRaw(key.publicKey))).toBe(key.publicKey);
    const sig = signFeed("latest-mac.yml", feed, key.privateKey);
    expect(verifyFeed("latest-mac.yml", feed, sig, key.publicKey)).toEqual({ ok: true });
    expect(verifyFeed("latest-mac.yml", feed, `${sig}\n`, key.publicKey)).toEqual({ ok: true });
    expect(signedMessage("beta.yml", feed).toString("utf8")).toMatch(/^clover-update-feed-v1\0beta\.yml\0[0-9a-f]{128}\0$/);
  });

  test("a file signed under one name is refused under another: a beta file as latest, one OS's as another's", () => {
    const key = generateFeedKey();
    const sig = signFeed("beta-mac.yml", feed, key.privateKey);
    expect(verifyFeed("latest-mac.yml", feed, sig, key.publicKey)).toEqual({ ok: false, reason: "bad signature" });
    expect(verifyFeed("beta-linux.yml", feed, sig, key.publicKey)).toEqual({ ok: false, reason: "bad signature" });
    expect(verifyFeed("beta-mac.yml", feed, sig, key.publicKey)).toEqual({ ok: true });
    expect(verifyFeed("../beta-mac.yml", feed, sig, key.publicKey)).toEqual({ ok: false, reason: "bad name" });
    expect(() => signFeed("notes.txt", feed, key.privateKey)).toThrow(/not an update file's name/);
  });

  test("refuses a changed file, another key's signature, a missing or malformed one, a bad key, and any file without a key", () => {
    const key = generateFeedKey();
    const other = generateFeedKey();
    const sig = signFeed("latest.yml", feed, key.privateKey);
    const changed = new Uint8Array(feed);
    changed[changed.length - 2] = changed[changed.length - 2]! ^ 1;
    expect(verifyFeed("latest.yml", changed, sig, key.publicKey)).toEqual({ ok: false, reason: "bad signature" });
    expect(verifyFeed("latest.yml", feed, signFeed("latest.yml", feed, other.privateKey), key.publicKey)).toEqual({ ok: false, reason: "bad signature" });
    expect(verifyFeed("latest.yml", feed, undefined, key.publicKey)).toEqual({ ok: false, reason: "no signature" });
    expect(verifyFeed("latest.yml", feed, "not base64!", key.publicKey)).toEqual({ ok: false, reason: "malformed signature" });
    expect(verifyFeed("latest.yml", feed, sig, null)).toEqual({ ok: false, reason: "no key" });
    expect(verifyFeed("latest.yml", feed, sig, "AAAA")).toEqual({ ok: false, reason: "bad key" });
    expect(() => publicKeyFromRaw("AAAA")).toThrow(/32 bytes/);
  });

  test("the embedded key is a public key or none, and the package holds no private key", () => {
    if (UPDATE_FEED_PUBLIC_KEY !== null) expect(() => publicKeyFromRaw(UPDATE_FEED_PUBLIC_KEY!)).not.toThrow();
    const src = readFileSync(join(import.meta.dir, "..", "src", "key.ts"), "utf8");
    expect(src).not.toMatch(/PRIVATE KEY|MC4CAQAwBQYDK2Vw/);
  });

  test("MOSS's own update files (lane PK): a name of their own, and a signature for one app's file never passes for the other's", () => {
    for (const ok of ["moss-latest-mac.yml", "moss-beta-mac.yml", "moss-latest.yml", "moss-beta-linux.yml", "moss-latest-linux-arm64.yml"]) expect(`${ok} ${FEED_NAME.test(ok)}`).toBe(`${ok} true`);
    for (const bad of ["moss-latest-core-darwin-arm64.yml", "moss-moss-latest-mac.yml", "moss-latest-mac.yml.sig", "moss-nightly-mac.yml", "mosslatest-mac.yml"]) expect(`${bad} ${FEED_NAME.test(bad)}`).toBe(`${bad} false`);
    expect(MOSS_APP_FEED_PREFIX).toBe("moss-");
    const key = generateFeedKey();
    const feed = new TextEncoder().encode("version: 1.2.3\npath: MOSS-1.2.3-mac.zip\n");
    const forCode = signFeed("latest-mac.yml", feed, key.privateKey);
    const forMoss = signFeed("moss-latest-mac.yml", feed, key.privateKey);
    expect(verifyFeed("moss-latest-mac.yml", feed, forMoss, key.publicKey)).toEqual({ ok: true });
    // MOSS Code's signed file served under MOSS's name, or MOSS's under MOSS Code's, is refused.
    expect(verifyFeed("moss-latest-mac.yml", feed, forCode, key.publicKey)).toEqual({ ok: false, reason: "bad signature" });
    expect(verifyFeed("latest-mac.yml", feed, forMoss, key.publicKey)).toEqual({ ok: false, reason: "bad signature" });
  });

  test("the names a signature covers: the app's update files, the daemon's, and the daemon's binaries", () => {
    for (const ok of ["latest.yml", "beta-mac.yml", "latest-linux-arm64.yml", ...CORE_TARGETS.flatMap((t) => [coreFeedFile("latest", t), coreFeedFile("beta", t), coreBinaryFile("1.2.3", t), coreBinaryFile("1.3.0-beta.2", t)])]) {
      expect(`${ok} ${FEED_NAME.test(ok)}`).toBe(`${ok} true`);
    }
    expect(coreBinaryFile("1.2.3", "windows-x64")).toBe("moss-core-1.2.3-windows-x64.exe");
    expect(coreBinaryFile("1.2.3", "linux-x64")).toBe("moss-core-1.2.3-linux-x64");
    for (const bad of ["latest-core-freebsd-x64.yml", "moss-core-1.2.3-linux-x64.exe", "moss-core-1.2.3-windows-x64", "moss-core-latest-linux-x64", "../moss-core-1.2.3-linux-x64", "moss-core-1.2.3-linux-x64.sig", "latest-core.yml"]) {
      expect(`${bad} ${FEED_NAME.test(bad)}`).toBe(`${bad} false`);
    }
    // A binary's signature holds for that binary under that name only.
    const key = generateFeedKey();
    const bin = new TextEncoder().encode("\x7fELF…");
    const sig = signFeed("moss-core-1.2.3-linux-x64", bin, key.privateKey);
    expect(verifyFeed("moss-core-1.2.3-linux-x64", bin, sig, key.publicKey)).toEqual({ ok: true });
    expect(verifyFeed("moss-core-1.2.3-linux-arm64", bin, sig, key.publicKey)).toEqual({ ok: false, reason: "bad signature" });
    expect(verifyFeed("moss-core-1.2.4-linux-x64", bin, sig, key.publicKey)).toEqual({ ok: false, reason: "bad signature" });
  });

  test("the daemon's update file: written and read back, and anything else refused", () => {
    const sha512 = createHash("sha512").update("x").digest("base64");
    const feed = { version: "1.2.3", file: "moss-core-1.2.3-linux-x64", sha512, size: 1234 };
    expect(parseCoreFeed(formatCoreFeed(feed))).toEqual(feed);
    const text = formatCoreFeed(feed);
    expect(() => parseCoreFeed(`${text}url: https://elsewhere\n`)).toThrow();
    expect(() => parseCoreFeed(text.replace("1.2.3\n", "latest\n"))).toThrow(/version/);
    expect(() => parseCoreFeed(text.replace("moss-core-1.2.3-linux-x64", "../x"))).toThrow(/binary/);
    expect(() => parseCoreFeed(text.replace("moss-core-1.2.3-linux-x64", "latest.yml"))).toThrow(/binary/);
    expect(() => parseCoreFeed(text.replace(sha512, "abc"))).toThrow(/sha512/);
    expect(() => parseCoreFeed(text.replace("1234", "-1"))).toThrow(/size/);
    expect(() => parseCoreFeed(`${text}version: 9.9.9\n`)).toThrow();
  });
});

test("plain Bun for plugins has its own signed update file and binary, named by its Bun version", async () => {
  const { pluginBunFeedFile, pluginBunBinaryFile, parsePluginBunFeed, parseCoreFeed, FEED_NAME } = await import("../src/index");
  expect(pluginBunFeedFile("latest", "linux-x64")).toBe("latest-plugin-bun-linux-x64.yml");
  expect(pluginBunBinaryFile("1.4.4", "windows-x64")).toBe("moss-plugin-bun-1.4.4-windows-x64.exe");
  expect(pluginBunBinaryFile("1.4.4", "darwin-arm64")).toBe("moss-plugin-bun-1.4.4-darwin-arm64");
  for (const n of ["beta-plugin-bun-darwin-arm64.yml", "moss-plugin-bun-1.4.4-linux-arm64", "moss-plugin-bun-1.4.4-windows-x64.exe"]) expect(FEED_NAME.test(n)).toBe(true);
  for (const n of ["moss-plugin-bun-1.4.4-windows-x64", "latest-plugin-bun.yml", "moss-plugin-bun-x-linux-x64"]) expect(FEED_NAME.test(n)).toBe(false);
  const sha512 = Buffer.alloc(64, 1).toString("base64");
  const feed = `version: 1.4.4\nfile: moss-plugin-bun-1.4.4-linux-x64\nsha512: ${sha512}\nsize: 100\n`;
  expect(parsePluginBunFeed(feed)).toEqual({ version: "1.4.4", file: "moss-plugin-bun-1.4.4-linux-x64", sha512, size: 100 });
  // Neither file passes for the other: a plugin Bun feed never names a daemon, nor the other way round.
  expect(() => parseCoreFeed(feed)).toThrow("names a moss-core binary");
  expect(() => parsePluginBunFeed(feed.replace(/moss-plugin-bun/, "moss-core"))).toThrow("names a moss-plugin-bun binary");
});

test("the bundled plugins' names: a per-target tarball and its update file, which a signature may cover", async () => {
  const { pluginsFeedFile, pluginsTarballFile, parsePluginsFeed, FEED_NAME } = await import("../src/index");
  expect(pluginsFeedFile("beta", "darwin-arm64")).toBe("beta-plugins-darwin-arm64.yml");
  expect(pluginsTarballFile("1.2.3", "windows-x64")).toBe("moss-plugins-1.2.3-windows-x64.tar.gz");
  for (const n of ["latest-plugins-linux-x64.yml", "moss-plugins-1.2.3-linux-arm64.tar.gz", "moss-plugins-1.3.0-beta.1-darwin-arm64.tar.gz"]) expect(FEED_NAME.test(n)).toBe(true);
  for (const n of ["moss-plugins-1.2.3.tar.gz", "moss-plugins-1.2.3-linux-x64.tar", "latest-plugins.yml", "moss-plugins-x-linux-x64.tar.gz"]) expect(FEED_NAME.test(n)).toBe(false);
  const sha512 = Buffer.alloc(64, 1).toString("base64");
  expect(parsePluginsFeed(`version: 1.2.3\nfile: moss-plugins-1.2.3-linux-x64.tar.gz\nsha512: ${sha512}\nsize: 10\n`).file).toBe("moss-plugins-1.2.3-linux-x64.tar.gz");
  expect(() => parsePluginsFeed(`version: 1.2.3\nfile: moss-core-1.2.3-linux-x64\nsha512: ${sha512}\nsize: 10\n`)).toThrow("bundled plugins");
});

test("the tarball: packed the same way every time, read back strictly", async () => {
  const { packTarball, tarballFiles } = await import("../src/index");
  const { gzipSync } = await import("node:zlib");
  const enc = (s: string) => new TextEncoder().encode(s);
  const long = `a/${"x".repeat(120)}/b.js`;
  const files = [{ path: "z/moss.json", bytes: enc("{}"), executable: false }, { path: long, bytes: new Uint8Array(1000).fill(7), executable: true }];
  const gz = packTarball(files);
  expect(Buffer.from(packTarball([...files].reverse())).equals(Buffer.from(gz))).toBe(true);
  expect((await tarballFiles(gz)).map((f) => [f.path, f.bytes.length, f.executable])).toEqual([[long, 1000, true], ["z/moss.json", 2, false]]);
  for (const bad of ["../x", "/etc/passwd", "a//b", "a\\b"]) expect(() => packTarball([{ path: bad, bytes: enc(""), executable: false }])).toThrow("plain relative path");
  expect(() => packTarball([files[0]!, files[0]!])).toThrow("twice");
  // A hand-made archive: a symlink entry, a traversal path, a bad checksum, a truncated body: each refused.
  const header = (name: string, type: string, size: number, fix = true) => {
    const h = new Uint8Array(512);
    const put = (at: number, t: string) => h.set(enc(t), at);
    put(0, name); put(100, "0000644\0"); put(108, "0000000\0"); put(116, "0000000\0"); put(124, `${size.toString(8).padStart(11, "0")}\0`); put(136, "00000000000\0");
    put(148, "        "); put(156, type); put(257, "ustar\0"); put(263, "00");
    let sum = 0;
    for (const b of h) sum += b;
    put(148, `${(fix ? sum : sum + 1).toString(8).padStart(6, "0")}\0 `);
    return h;
  };
  const tar = (...parts: Uint8Array[]) => new Uint8Array(gzipSync(Buffer.concat([...parts.map((p) => Buffer.from(p)), Buffer.alloc(1024)])));
  await expect(tarballFiles(tar(header("a/link", "2", 0)))).rejects.toThrow("only regular files");
  await expect(tarballFiles(tar(header("../evil", "0", 0)))).rejects.toThrow("plain relative path");
  await expect(tarballFiles(tar(header("a/x", "0", 0, false)))).rejects.toThrow("checksum");
  await expect(tarballFiles(new Uint8Array(gzipSync(Buffer.concat([Buffer.from(header("a/x", "0", 4096)), Buffer.alloc(512)]))))).rejects.toThrow("a/x runs past the end of the tarball");
  await expect(tarballFiles(new Uint8Array(gzipSync(Buffer.from(header("a/x", "0", 0)))))).rejects.toThrow("ends without its end blocks");
  await expect(tarballFiles(tar(header("a/x", "0", 0), header("a/x", "0", 0)))).rejects.toThrow("a/x is in the tarball twice");
  await expect(tarballFiles(enc("not gzip"))).rejects.toThrow("not a gzip stream");
  // A damaged byte in the gzip stream is the gzip's own check failing, not a quiet short read.
  const spoiled = new Uint8Array(gz);
  spoiled[spoiled.length - 6]! ^= 1;
  await expect(tarballFiles(spoiled)).rejects.toThrow("not a gzip stream");
});

test("the tarball streams: any piece sizes give the same files, each in order, and nothing is held whole", async () => {
  const { packTarball, readTarball } = await import("../src/index");
  // Sizes on each side of a block, an empty file and a path that needs the ustar prefix.
  const files = [0, 1, 511, 512, 513, 70_000].map((n, i) => ({ path: `p/${i}-${n}.bin`, bytes: new Uint8Array(n).map((_, j) => (j * 31 + i) & 0xff), executable: i % 2 === 0 }));
  files.push({ path: `deep/${"d".repeat(90)}/${"e".repeat(90)}/f.js`, bytes: new TextEncoder().encode("x"), executable: false });
  const gz = packTarball(files);
  const want = [...files].sort((a, b) => (a.path < b.path ? -1 : 1)).map((f) => [f.path, createHash("sha256").update(f.bytes).digest("hex"), f.executable]);
  for (const piece of [1, 7, 513, gz.length]) {
    async function* pieces() { for (let i = 0; i < gz.length; i += piece) yield gz.subarray(i, i + piece); }
    const got: Array<[string, string, boolean]> = [];
    let open: { path: string; executable: boolean; size: number } | undefined;
    let hash = createHash("sha256"), size = 0;
    const r = await readTarball(pieces(), {
      file: (e) => { expect(open).toBeUndefined(); open = e; hash = createHash("sha256"); size = 0; },
      data: (b) => { hash.update(b); size += b.length; },
      end: () => { expect(size).toBe(open!.size); got.push([open!.path, hash.digest("hex"), open!.executable]); open = undefined; },
    });
    expect(`${piece}: ${JSON.stringify(got)}`).toBe(`${piece}: ${JSON.stringify(want)}`);
    expect(r.files).toBe(files.length);
  }
});

test("a refused entry is reached in order: the files before it are handed on first, then the read throws", async () => {
  const { readTarball } = await import("../src/index");
  const { gzipSync } = await import("node:zlib");
  const enc = (s: string) => new TextEncoder().encode(s);
  const header = (name: string, size: number) => {
    const h = new Uint8Array(512);
    const put = (at: number, t: string) => h.set(enc(t), at);
    put(0, name); put(100, "0000644\0"); put(108, "0000000\0"); put(116, "0000000\0"); put(124, `${size.toString(8).padStart(11, "0")}\0`); put(136, "00000000000\0");
    put(148, "        "); put(156, "0"); put(257, "ustar\0"); put(263, "00");
    let sum = 0;
    for (const b of h) sum += b;
    put(148, `${sum.toString(8).padStart(6, "0")}\0 `);
    return Buffer.from(h);
  };
  const body = (t: string) => { const b = Buffer.alloc(512); b.write(t); return b; };
  // One small gzip stream: all three headers arrive in the same piece.
  const gz = gzipSync(Buffer.concat([header("a/one", 2), body("{}"), header("a/two", 2), body("{}"), header("../evil", 4), body("evil"), Buffer.alloc(1024)]));
  const ended: string[] = [];
  let open = "";
  await expect(readTarball([gz], { file: (e) => { open = e.path; }, data: () => {}, end: () => { ended.push(open); } })).rejects.toThrow(`"../evil" is not a plain relative path`);
  expect(ended).toEqual(["a/one", "a/two"]);
});

test("a sink's own error stops the read and is the one thrown", async () => {
  const { packTarball, readTarball } = await import("../src/index");
  const gz = packTarball([{ path: "a/b", bytes: new Uint8Array(10), executable: false }, { path: "a/c", bytes: new Uint8Array(10), executable: false }]);
  let files = 0;
  await expect(readTarball([gz], { file: () => { if (++files === 2) throw new Error("the disk is full"); }, data: () => {}, end: () => {} })).rejects.toThrow("the disk is full");
});

test("the tarball's bound is a disk sanity bound of 8 GiB: nothing is held in memory", async () => {
  const { MAX_TARBALL_BYTES } = await import("../src/index");
  expect(MAX_TARBALL_BYTES).toBe(8 * 1024 * 1024 * 1024);
});

test("a signature checks from the file's SHA-512 as it streamed past, the same as from its bytes", () => {
  const key = generateFeedKey();
  const name = "moss-plugins-1.2.3-linux-x64.tar.gz";
  const bytes = new TextEncoder().encode("a tarball's bytes");
  const digest = createHash("sha512").update(bytes).digest();
  const sig = signFeed(name, bytes, key.privateKey);
  expect(signFeedDigest(name, digest, key.privateKey)).toBe(sig);
  expect(verifyFeedDigest(name, digest, sig, key.publicKey)).toEqual({ ok: true });
  expect(verifyFeedDigest(name, createHash("sha512").update("other").digest(), sig, key.publicKey)).toEqual({ ok: false, reason: "bad signature" });
  expect(verifyFeedDigest("moss-plugins-1.2.4-linux-x64.tar.gz", digest, sig, key.publicKey)).toEqual({ ok: false, reason: "bad signature" });
  expect(signedMessageOfDigest(name, digest).equals(signedMessage(name, bytes))).toBe(true);
});

test("a tarball path every OS can hold: no Windows device name, no trailing dot or space", async () => {
  const { plainRelativePath, packTarball } = await import("../src/index");
  for (const p of ["a/CON", "a/nul.txt", "COM1/x", "a/lpt9.js", "a/x.", "a/x ", "a/com¹"]) expect(plainRelativePath(p)).toBe(false);
  for (const p of ["a/console.js", "a/null.js", "a/com10", "a/.env.example", "moss/moss.json"]) expect(plainRelativePath(p)).toBe(true);
  expect(() => packTarball([{ path: "a/AUX.json", bytes: new Uint8Array(), executable: false }])).toThrow("plain relative path");
});
