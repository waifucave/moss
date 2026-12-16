// The test twin's feed seam (src/test-feed.ts): the try's feed address and key are taken only when both are well formed, and
// the feed is read only through the verifying executor under the try's key: a feed signed by the try's key is taken, one
// signed by any other key (the release's included) is refused, and the release's own check refuses a feed signed by the
// try's key. Fixtures only: a fake executor stands in for the server, with throwaway keys; nothing reaches the network.
// (That a real build carries none of the seam is apps/desktop/test/main-markers.test.ts's row.)
import { describe, expect, test } from "bun:test";
import type { RequestOptions } from "node:http";
import { generateFeedKey, signFeed, verifyFeed } from "@waifucave/moss-update-feed";
import { feedKey, FEED_SEAM_MARKER, loopbackFeedUrl, testFeedFromEnv } from "../src/test-feed";
import { verifyingExecutor } from "../src/updater";

const yml = "version: 9.9.9\nfiles:\n  - url: MOSS-Code-9.9.9-TEST-mac.zip\n    sha512: abc\n    size: 10\npath: MOSS-Code-9.9.9-TEST-mac.zip\nsha512: abc\nreleaseDate: '2026-12-15T00:00:00.000Z'\n";
const enc = (t: string) => new TextEncoder().encode(t);

function fakeExecutor(files: Record<string, string>) {
  const asked: string[] = [];
  return {
    asked,
    async request(options: RequestOptions, _token?: unknown): Promise<string> {
      const path = (options.path ?? "").split("?")[0]!;
      asked.push(path);
      if (!(path in files)) throw Object.assign(new Error(`404 ${path}`), { statusCode: 404 });
      return files[path]!;
    },
  };
}

/** The seam's provider over a fake server holding `files`, as electron-updater builds it for `{ provider: "custom" }`. */
function provider(files: Record<string, string>, key: string) {
  const seam = testFeedFromEnv({ MOSS_TEST_UPDATE_FEED_URL: "http://127.0.0.1:43123/", MOSS_TEST_UPDATE_FEED_KEY: key })!;
  const ex = fakeExecutor(files);
  const Cls = seam.provider as unknown as new (...args: unknown[]) => { getLatestVersion(): Promise<{ version: string; path: string }> };
  const p = new Cls(
    { provider: "generic", url: seam.url } as never,
    { channel: null, allowPrerelease: false, currentVersion: "1.0.0", fullChangelog: false, isAddNoCacheQuery: false } as never,
    { executor: ex, platform: "darwin", isUseMultipleRangeRequest: false } as never,
  );
  return { ex, p };
}

const signed = (key: string) => ({ "/latest-mac.yml": yml, "/latest-mac.yml.sig": signFeed("latest-mac.yml", enc(yml), key) });

describe("the feed seam's switches", () => {
  test("the address: plain http on 127.0.0.1 with a port, nothing else", () => {
    expect(loopbackFeedUrl("http://127.0.0.1:43123/")).toBe("http://127.0.0.1:43123/");
    expect(loopbackFeedUrl("http://127.0.0.1:43123/feed")).toBe("http://127.0.0.1:43123/feed/");
    for (const bad of [undefined, "", "https://127.0.0.1:43123/", "http://localhost:43123/", "http://[::1]:43123/", "http://10.0.0.2:43123/", "http://127.0.0.1/", "http://127.0.0.1:80/", "http://u:p@127.0.0.1:43123/", "http://127.0.0.1:43123/?x=1", "http://127.0.0.1:43123/#x", "https://github.com/waifucave/moss", "not a url"]) {
      expect([bad, loopbackFeedUrl(bad)]).toEqual([bad, undefined]);
    }
  });

  test("the key: an Ed25519 public key's 32 bytes in canonical base64, nothing else", () => {
    const k = generateFeedKey();
    expect(feedKey(k.publicKey)).toBe(k.publicKey);
    for (const bad of [undefined, "", "abc", k.privateKey, `${k.publicKey}x`, Buffer.alloc(31).toString("base64")]) expect(feedKey(bad)).toBeUndefined();
  });

  test("taken only with both well formed; one alone or a bad one leaves the updater off and says why, never naming the key", () => {
    const k = generateFeedKey();
    expect(testFeedFromEnv({})).toBeUndefined();
    const lines: string[] = [];
    expect(testFeedFromEnv({ MOSS_TEST_UPDATE_FEED_URL: "http://127.0.0.1:43123/" }, (l) => lines.push(l))).toBeUndefined();
    expect(testFeedFromEnv({ MOSS_TEST_UPDATE_FEED_KEY: k.publicKey }, (l) => lines.push(l))).toBeUndefined();
    expect(testFeedFromEnv({ MOSS_TEST_UPDATE_FEED_URL: "https://example.com/", MOSS_TEST_UPDATE_FEED_KEY: k.publicKey }, (l) => lines.push(l))).toBeUndefined();
    expect(lines).toHaveLength(3);
    for (const l of lines) { expect(l).toContain(FEED_SEAM_MARKER); expect(l).not.toContain(k.publicKey); }
    const seam = testFeedFromEnv({ MOSS_TEST_UPDATE_FEED_URL: "http://127.0.0.1:43123/", MOSS_TEST_UPDATE_FEED_KEY: k.publicKey })!;
    expect(seam.url).toBe("http://127.0.0.1:43123/");
    expect(seam.publicKey).toBe(k.publicKey);
    expect(seam.line).toContain(FEED_SEAM_MARKER);
    expect(seam.line).not.toContain(k.publicKey);
  });
});

describe("the feed seam's provider reads only what the try's key signed", () => {
  test("a feed signed by the try's key: read, from the try's address", async () => {
    const k = generateFeedKey();
    const { ex, p } = provider(signed(k.privateKey), k.publicKey);
    const info = await p.getLatestVersion();
    expect(info.version).toBe("9.9.9");
    expect(info.path).toBe("MOSS-Code-9.9.9-TEST-mac.zip");
    expect(ex.asked).toEqual(["/latest-mac.yml", "/latest-mac.yml.sig"]);
  });

  test("a feed signed by another key (as the release's would be), unsigned, or changed after signing: refused", async () => {
    const tryKey = generateFeedKey(), other = generateFeedKey();
    await expect(provider(signed(other.privateKey), tryKey.publicKey).p.getLatestVersion()).rejects.toThrow(/refused: bad signature/);
    await expect(provider({ "/latest-mac.yml": yml }, tryKey.publicKey).p.getLatestVersion()).rejects.toThrow(/is refused/);
    const changed = signed(tryKey.privateKey);
    changed["/latest-mac.yml"] = yml.replace("9.9.9", "9.9.10");
    await expect(provider(changed, tryKey.publicKey).p.getLatestVersion()).rejects.toThrow(/refused: bad signature/);
  });

  test("the reverse: the release's own check (no key given: the production key) refuses a feed the try's key signed", async () => {
    const k = generateFeedKey();
    expect(verifyFeed("latest-mac.yml", enc(yml), signed(k.privateKey)["/latest-mac.yml.sig"]).ok).toBe(false);
    const ex = fakeExecutor(signed(k.privateKey));
    await expect(verifyingExecutor(ex).request({ path: "/latest-mac.yml" }, undefined)).rejects.toThrow(/is refused/);
  });
});
