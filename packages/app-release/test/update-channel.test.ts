// The update channel is the person's setting (`updates.channel` in <home>/settings.json), read before every check: never the
// channel the build was baked with. A throwaway home; nothing reaches the network or the engine.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

const kept = (h: string): string => readFileSync(join(h, "update-channel"), "utf8").trim();

describe("the update channel: the setting, else the sticky file, else the bake once", () => {
  test("no setting, no file, a beta bake: beta, and the file says beta; a latest-baked build with that file stays beta", () => {
    const h = home();
    const au = fakeUpdater();
    expect(applyUpdateChannel(au, h, "beta")).toBe("beta");
    expect([au.channel, au.allowPrerelease, kept(h)]).toEqual(["beta", true, "beta"]);
    expect(applyUpdateChannel(au, h, "latest")).toBe("beta");
    expect(au.channel).toBe("beta");
  });

  test("a latest bake seeds latest and stays latest under a beta-baked build", () => {
    const h = home();
    expect(readUpdateChannel(h, "latest")).toBe("latest");
    expect(kept(h)).toBe("latest");
    expect(readUpdateChannel(h, "beta")).toBe("latest");
    expect(readUpdateChannel(home(), undefined)).toBe("latest");
  });

  test("the setting wins over the file: stable over a beta file is latest, beta over a latest file is beta", () => {
    const a = home('{"updates":{"channel":"stable"}}');
    writeFileSync(join(a, "update-channel"), "beta\n");
    expect(readUpdateChannel(a, "beta")).toBe("latest");
    const b = home('{"updates":{"channel":"beta"}}');
    writeFileSync(join(b, "update-channel"), "latest\n");
    expect(readUpdateChannel(b, "latest")).toBe("beta");
    // The file is left as it was; settings.json is never written.
    expect(kept(a)).toBe("beta");
    expect(readFileSync(join(a, "settings.json"), "utf8")).toBe('{"updates":{"channel":"stable"}}');
  });

  test("an unreadable file, or settings that don't read, reseeds from the bake", () => {
    const h = home("not json");
    writeFileSync(join(h, "update-channel"), "garbage");
    expect(readUpdateChannel(h, "beta")).toBe("beta");
    expect(kept(h)).toBe("beta");
    expect(readUpdateChannel(home('{"updates":{"channel":7}}'), "beta")).toBe("beta");
    expect(readUpdateChannel(join(tmpdir(), "moss-no-such-home-xyz"), "latest")).toBe("latest");
    rmSync(join(tmpdir(), "moss-no-such-home-xyz"), { recursive: true, force: true });
  });

  test("each check re-reads the setting", () => {
    const h = home('{"updates":{"channel":"beta"}}');
    const au = fakeUpdater();
    applyUpdateChannel(au, h, "latest");
    expect(au.channel).toBe("beta");
    writeFileSync(join(h, "settings.json"), '{"updates":{"channel":"stable"}}');
    applyUpdateChannel(au, h, "latest");
    expect([au.channel, au.allowPrerelease]).toEqual(["latest", false]);
  });

  test("downgrades stay off after every channel assignment", () => {
    const au = fakeUpdater();
    for (const s of ['{"updates":{"channel":"beta"}}', "{}", '{"updates":{"channel":"stable"}}']) {
      applyUpdateChannel(au, home(s), "beta");
      expect(au.allowDowngrade).toBe(false);
    }
  });
});
