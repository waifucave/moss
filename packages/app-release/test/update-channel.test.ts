// The update channel is the person's setting (`updates.channel` in <home>/settings.json), read before every check: never the
// channel the build was baked with. A throwaway home; nothing reaches the network or the engine.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyUpdateChannel, readUpdateChannel, type ChannelTarget } from "../src/updater";

const homes: string[] = [];
const home = (settings?: string): string => {
  const dir = mkdtempSync(join(tmpdir(), "moss-update-channel-"));
  homes.push(dir);
  if (settings !== undefined) writeFileSync(join(dir, "settings.json"), settings);
  return dir;
};
afterAll(() => { for (const d of homes) rmSync(d, { recursive: true, force: true }); });

/** electron-updater's channel setter turns downgrades on. */
const fakeUpdater = (): ChannelTarget => {
  let channel: string | null = null;
  return {
    get channel() { return channel; },
    set channel(v: string | null) { channel = v; this.allowDowngrade = true; },
    allowPrerelease: false,
    allowDowngrade: false,
  };
};

describe("the update channel is the person's setting", () => {
  test("beta in the settings is beta, a prerelease-taking channel, whatever the build was baked with", () => {
    const au = fakeUpdater();
    expect(applyUpdateChannel(au, home('{"updates":{"channel":"beta"}}'))).toBe("beta");
    expect(au.channel).toBe("beta");
    expect(au.allowPrerelease).toBe(true);
  });

  test("no setting, a stable one, or a file that doesn't read is latest", () => {
    for (const h of [home(), home("{}"), home('{"updates":{"channel":"stable"}}'), home('{"updates":{"channel":7}}'), home("not json"), home("null"), join(tmpdir(), "moss-no-such-home")]) {
      const au = fakeUpdater();
      expect(applyUpdateChannel(au, h)).toBe("latest");
      expect(au.channel).toBe("latest");
      expect(au.allowPrerelease).toBe(false);
    }
    expect(readUpdateChannel(home('{"updates":{"channel":"BETA"}}'))).toBe("latest");
  });

  test("each check re-reads the setting", () => {
    const h = home('{"updates":{"channel":"beta"}}');
    const au = fakeUpdater();
    applyUpdateChannel(au, h);
    expect(au.channel).toBe("beta");
    writeFileSync(join(h, "settings.json"), '{"updates":{"channel":"stable"}}');
    applyUpdateChannel(au, h);
    expect([au.channel, au.allowPrerelease]).toEqual(["latest", false]);
    writeFileSync(join(h, "settings.json"), '{"updates":{"channel":"beta"}}');
    applyUpdateChannel(au, h);
    expect([au.channel, au.allowPrerelease]).toEqual(["beta", true]);
  });

  test("downgrades stay off after every channel assignment", () => {
    const au = fakeUpdater();
    for (const s of ['{"updates":{"channel":"beta"}}', "{}", '{"updates":{"channel":"beta"}}']) {
      applyUpdateChannel(au, home(s));
      expect(au.allowDowngrade).toBe(false);
    }
  });
});
