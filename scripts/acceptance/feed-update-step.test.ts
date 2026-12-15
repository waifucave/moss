// The feed rows' verdicts (feed-update-step.ts) and the feed server: what counts as found, downloaded and checked, and installed.
// A loopback server on a free port and temp folders only; no app or updater runs.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FEED_SEAM_STRINGS } from "../test-build";
import { bundleCode, downloadVerdict, FEED_NOT_PROVEN, FEED_SEAM_MARKER, FEED_STEPS, foundVerdict, installVerdict, serveFeed, updateFailure } from "./feed-update-step";

const root = mkdtempSync(join(tmpdir(), "moss-feed-rows-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("the feed server", () => {
  test("serves the folder's files by name on 127.0.0.1, nothing else, and records each request", async () => {
    const dir = join(root, "feed");
    mkdirSync(join(dir, "sub"), { recursive: true });
    writeFileSync(join(dir, "latest-mac.yml"), "version: 1\n");
    writeFileSync(join(dir, "MOSS-Code-1-TEST-mac.zip"), "zipzip");
    writeFileSync(join(dir, "sub", "x"), "no");
    const feed = await serveFeed(dir);
    try {
      expect(feed.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
      expect(await (await fetch(`${feed.url}latest-mac.yml?noCache=1`)).text()).toBe("version: 1\n");
      expect((await fetch(`${feed.url}MOSS-Code-1-TEST-mac.zip`)).status).toBe(200);
      for (const bad of ["", "sub/x", "..%2Flatest-mac.yml", "nope.yml", ".hidden"]) expect([bad, (await fetch(`${feed.url}${bad}`)).status]).toEqual([bad, 404]);
      expect(feed.requests.find((r) => r.path === "/MOSS-Code-1-TEST-mac.zip")).toEqual({ path: "/MOSS-Code-1-TEST-mac.zip", status: 200, bytes: 6 });
    } finally {
      await feed.close();
    }
  });
});

describe("the feed rows' verdicts", () => {
  test("found: an update file and its signature both served", () => {
    expect(foundVerdict([{ path: "/latest-mac.yml", status: 200, bytes: 1 }]).ok).toBe(false);
    expect(foundVerdict([{ path: "/latest-mac.yml", status: 200, bytes: 1 }, { path: "/latest-mac.yml.sig", status: 200, bytes: 1 }])).toEqual({ ok: true, file: "latest-mac.yml" });
    expect(foundVerdict([{ path: "/beta-mac.yml", status: 200, bytes: 1 }, { path: "/beta-mac.yml.sig", status: 200, bytes: 1 }]).file).toBe("beta-mac.yml");
    expect(foundVerdict([{ path: "/latest-mac.yml", status: 404, bytes: 0 }, { path: "/latest-mac.yml.sig", status: 200, bytes: 1 }]).ok).toBe(false);
  });

  test("downloaded and checked: the zip sent whole and the app's own word; a refusal or a checksum mismatch fails it", () => {
    const zip = "Z.zip";
    const whole = [{ path: `/${zip}`, status: 200, bytes: 100 }];
    const said = `updater: ${FEED_SEAM_MARKER}: 1.2.4 downloaded and checked\n`;
    expect(FEED_SEAM_MARKER).toBe(FEED_SEAM_STRINGS[2]);
    expect(downloadVerdict(whole, zip, 100, said, FEED_SEAM_MARKER).ok).toBe(true);
    expect(downloadVerdict([{ path: `/${zip}`, status: 200, bytes: 50 }], zip, 100, said, FEED_SEAM_MARKER).ok).toBe(false);
    expect(downloadVerdict(whole, zip, 100, "", FEED_SEAM_MARKER).ok).toBe(false);
    for (const line of ["updater: the update file latest-mac.yml is refused: bad signature", "updater: sha512 checksum mismatch, expected abc", "updater: Could not get code signature for running application"]) {
      expect(updateFailure(line)).toBe(line);
      expect(downloadVerdict(whole, zip, 100, `${said}${line}\n`, FEED_SEAM_MARKER).ok).toBe(false);
    }
  });

  test("installed: the bundle's app.asar and moss-core are the new twin's bytes", () => {
    const app = (name: string, asar: string, core: string) => {
      const r = join(root, `${name}.app`, "Contents", "Resources");
      mkdirSync(join(r, "daemon"), { recursive: true });
      writeFileSync(join(r, "app.asar"), asar);
      writeFileSync(join(r, "daemon", "moss-core"), core);
      return join(root, `${name}.app`);
    };
    const oldC = bundleCode(app("old", "a1", "c1")), newC = bundleCode(app("new", "a2", "c2"));
    expect(installVerdict(oldC, newC, newC).ok).toBe(true);
    expect(installVerdict(oldC, oldC, newC).why).toBe("the bundle is still the old twin's");
    expect(installVerdict(oldC, bundleCode(app("mixed", "a2", "c1")), newC).ok).toBe(false);
    expect(installVerdict(oldC, {}, newC).ok).toBe(false);
  });

  test("three rows, and the line that says what they don't prove", () => {
    expect(FEED_STEPS).toHaveLength(3);
    expect(FEED_NOT_PROVEN).toContain("not proven: the app reopening by itself after an update");
  });
});
