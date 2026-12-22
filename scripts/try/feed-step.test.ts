// The try's feed step, the parts that run before any app: the per-try key (test-feed-key.ts), the feed it signs (feed-make.ts),
// the updater's names for the twin and the check before an install (ship-it.ts), the kept folder's check for the private
// half (kept-twin.ts), and run.sh's cleanup by literal name. Temp folders only; no app, updater or launchd job is touched.
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { UPDATE_FEED_PUBLIC_KEY } from "../../packages/update-feed/src/key";
import { verifyFeed } from "../../packages/update-feed/src/index";
import { parseUpdateInfo } from "../release/lib";
import { FEED_SEAM_STRINGS, TEST_TWIN_IDENTIFIERS } from "../test-build";
import { compareVersions, FEED_FILES, feedVersion, makeFeed } from "./feed-make";
import { keptTwinDecision, privateKeyFiles } from "./kept-twin";
import { carriesRealId, feedReadiness, shipItNames, shipItRefusal, TWIN_SHIPIT_FOLDER, TWIN_SHIPIT_LABEL } from "./ship-it";
import { fingerprint, makeKey, PRIVATE_FILE, publicKeyIn, removeKey, signFile } from "./test-feed-key";

const root = mkdtempSync(join(tmpdir(), "moss-feed-step-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const SCRIPT = join(import.meta.dir, "test-feed-key.ts");

describe("the per-try feed key", () => {
  test("make: a new 0700 folder and a 0600 private file; stdout holds the public half and its fingerprint, never the private half", () => {
    const dir = join(root, "key-cli");
    const r = spawnSync(process.execPath, [SCRIPT, "make", dir], { encoding: "utf8" });
    expect(r.status).toBe(0);
    const lines = r.stdout.trim().split("\n");
    expect(lines).toHaveLength(2);
    const pub = /^public: (\S+)$/.exec(lines[0]!)?.[1];
    expect(pub).toBe(publicKeyIn(dir));
    expect(lines[1]).toBe(`fingerprint: ${fingerprint(pub!)}`);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(statSync(join(dir, PRIVATE_FILE)).mode & 0o777).toBe(0o600);
    const secret = readFileSync(join(dir, PRIVATE_FILE));
    for (const out of [r.stdout, r.stderr]) {
      expect(out.includes(secret.toString("base64"))).toBe(false);
      expect(out.includes(secret.subarray(16).toString("base64"))).toBe(false);
      expect(out.includes(secret.toString("hex"))).toBe(false);
    }
    // A second make into the same folder is refused: the folder is made new.
    expect(spawnSync(process.execPath, [SCRIPT, "make", dir], { encoding: "utf8" }).status).toBe(1);
    // remove: the folder and the private half are gone.
    const rm = spawnSync(process.execPath, [SCRIPT, "remove", dir], { encoding: "utf8" });
    expect(rm.status).toBe(0);
    expect(existsSync(dir)).toBe(false);
  });

  test("not the release's key, and what it signs verifies under it alone", () => {
    const dir = join(root, "key-sign");
    const { publicKey } = makeKey(dir);
    expect(publicKey).not.toBe(UPDATE_FEED_PUBLIC_KEY);
    const f = join(root, "latest-mac.yml");
    writeFileSync(f, "version: 1.0.0\n");
    const sig = readFileSync(signFile(dir, f), "utf8");
    expect(verifyFeed("latest-mac.yml", new Uint8Array(readFileSync(f)), sig, publicKey).ok).toBe(true);
    expect(verifyFeed("latest-mac.yml", new Uint8Array(readFileSync(f)), sig).ok).toBe(false);
    expect(verifyFeed("beta-mac.yml", new Uint8Array(readFileSync(f)), sig, publicKey).ok).toBe(false);
    removeKey(dir);
    expect(existsSync(dir)).toBe(false);
  });

  test("the script neither calls, wraps nor imports the release's key command", () => {
    const text = readFileSync(SCRIPT, "utf8");
    expect(/from ["'][^"']*release\/feed-key/.test(text)).toBe(false);
    expect(/feed-key\.ts["'`]/.test(text.split("\n").filter((l) => !l.trimStart().startsWith("//")).join("\n"))).toBe(false);
  });
});

describe("the try's feed", () => {
  test("the version it names: the new twin's when newer, else one patch above the old twin's", () => {
    expect(feedVersion("1.2.3", "1.2.4")).toBe("1.2.4");
    expect(feedVersion("1.2.3", "1.2.3")).toBe("1.2.4");
    expect(feedVersion("1.2.3", "1.2.2")).toBe("1.2.4");
    expect(feedVersion("1.2.3-beta.1", "1.2.3-beta.2")).toBe("1.2.3-beta.2");
    expect(feedVersion("1.2.3-beta.2", "1.2.3-beta.2")).toBe("1.2.4");
    expect(compareVersions("1.2.3", "1.2.3-beta.9")).toBeGreaterThan(0);
    expect(compareVersions("1.10.0", "1.9.9")).toBeGreaterThan(0);
  });

  test("the zip, both channel files and their signatures, under the try's key; the update file names the zip's SHA-512 and size", () => {
    const keyDir = join(root, "key-feed");
    const { publicKey } = makeKey(keyDir);
    const zip = join(root, "MOSS-Code-1.2.3-TEST-mac.zip");
    writeFileSync(zip, "zip bytes");
    const out = join(root, "feed");
    const r = makeFeed(keyDir, zip, out, "1.2.3", "1.2.3");
    expect(r.version).toBe("1.2.4");
    expect(r.files.sort()).toEqual(["MOSS-Code-1.2.3-TEST-mac.zip", ...FEED_FILES.flatMap((n) => [n, `${n}.sig`])].sort());
    for (const name of FEED_FILES) {
      const bytes = new Uint8Array(readFileSync(join(out, name)));
      expect(verifyFeed(name, bytes, readFileSync(join(out, `${name}.sig`), "utf8"), publicKey).ok).toBe(true);
      const info = parseUpdateInfo(new TextDecoder().decode(bytes));
      expect(info.version).toBe("1.2.4");
      expect(info.path).toBe("MOSS-Code-1.2.3-TEST-mac.zip");
      expect(info.files[0]!.size).toBe(9);
    }
    // No private half in the feed folder: it is served.
    expect(privateKeyFiles(out)).toEqual([]);
    removeKey(keyDir);
  });
});

describe("the updater's job and folder for the twin", () => {
  test("named after the twin's id, which carries no real MOSS id; the literal names match", () => {
    expect(shipItNames(TEST_TWIN_IDENTIFIERS.code)).toEqual({ label: TWIN_SHIPIT_LABEL, folder: TWIN_SHIPIT_FOLDER });
    expect(TWIN_SHIPIT_LABEL).toBe(`${TEST_TWIN_IDENTIFIERS.code}.ShipIt`);
    expect(carriesRealId(TWIN_SHIPIT_LABEL)).toBe(false);
    expect(carriesRealId(TEST_TWIN_IDENTIFIERS.moss)).toBe(false);
    expect(shipItRefusal(TEST_TWIN_IDENTIFIERS.code)).toBeUndefined();
  });

  test("the check before an install stops on a real MOSS id, another id, or none", () => {
    for (const id of ["com.waifucave.moss.code", "com.waifucave.moss", "com.waifucave.moss.code.dev", "com.waifucave.moss.host"]) {
      expect(carriesRealId(`${id}.ShipIt`)).toBe(true);
      expect(shipItRefusal(id)).toContain("real MOSS id");
    }
    expect(shipItRefusal("com.example.other")).toContain("not the test twin's");
    expect(shipItRefusal(TEST_TWIN_IDENTIFIERS.moss)).toContain("not the test twin's");
    expect(shipItRefusal(undefined)).toContain("can't be read");
  });

  test("readiness: an old twin without the seam is not run; with the seam and the twin's id, ready; with the seam and a real id, not run", () => {
    const app = (name: string, id: string, seam: boolean) => {
      const a = join(root, `${name}.app`);
      mkdirSync(join(a, "Contents", "Resources"), { recursive: true });
      writeFileSync(join(a, "Contents", "Info.plist"), `<plist><dict><key>CFBundleIdentifier</key><string>${id}</string></dict></plist>`);
      writeFileSync(join(a, "Contents", "Resources", "app.asar"), seam ? `x ${FEED_SEAM_STRINGS[0]} y` : "x");
      return a;
    };
    expect(feedReadiness(app("pre", "com.waifucave.moss.code", false))).toEqual({ ready: false, why: "the old twin has no feed seam" });
    expect(feedReadiness(app("twin", TEST_TWIN_IDENTIFIERS.code, true)).ready).toBe(true);
    expect(feedReadiness(app("real", "com.waifucave.moss.code", true)).why).toContain("real MOSS id");
  });

  test("run.sh removes exactly those two by their literal names, at its end (cleanup) and after the feed run", () => {
    const sh = readFileSync(join(import.meta.dir, "run.sh"), "utf8");
    expect(sh).toContain(`launchctl remove ${TWIN_SHIPIT_LABEL} `);
    expect(sh).toContain(`rm -rf "$ACCOUNT_HOME/Library/Caches/${TWIN_SHIPIT_FOLDER}"`);
    const cleanup = /\ncleanup\(\) \{\n([\s\S]*?)\n\}/.exec(sh)?.[1] ?? "";
    expect(cleanup).toContain("shipit_cleanup");
    expect(cleanup).toContain('rm -rf "$FEEDKEY"');
    expect(sh).toContain("trap cleanup EXIT");
    // The report says what isn't proven, each time.
    expect(sh).toContain("NOT proven: the app reopening by itself after an update");
  });
});

describe("the kept folder never holds the private half", () => {
  test("a key file by name, or a private key's bytes beside the apps, refuses the kept twin", () => {
    const kept = join(root, "kept");
    mkdirSync(join(kept, "MOSS Code.app"), { recursive: true });
    writeFileSync(join(kept, "BUILD-COMMIT"), "abc\n");
    expect(privateKeyFiles(kept)).toEqual([]);
    const keyDir = join(root, "key-kept");
    makeKey(keyDir);
    writeFileSync(join(kept, "stray"), readFileSync(join(keyDir, PRIVATE_FILE)));
    writeFileSync(join(kept, "stray.txt"), readFileSync(join(keyDir, PRIVATE_FILE)).toString("base64"));
    mkdirSync(join(kept, "MOSS Code.app", "deep"), { recursive: true });
    writeFileSync(join(kept, "MOSS Code.app", "deep", PRIVATE_FILE), "x");
    expect(privateKeyFiles(kept)).toEqual(["MOSS Code.app/deep/feed-key.pkcs8", "stray", "stray.txt"]);
    const d = keptTwinDecision("abc", "AB12CD34EF", { buildCommit: "abc\n", teams: { "MOSS Code.app": "AB12CD34EF", "MOSS.app": "AB12CD34EF" }, privateKeys: privateKeyFiles(kept) });
    expect(d.take).toBe(false);
    expect(d.why).toContain("private feed key");
    removeKey(keyDir);
  });
});
