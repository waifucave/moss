// A test run that STARTS with HOME already pointing at a throwaway folder (the way lanes and Beta run) is a run whose start home was
// redirected by somebody: only the account's own home (the password database's) is guarded, never that folder. Each row runs a child
// that loads ./throwaway-home.ts with HOME preset to a fresh folder.
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { accountHomeFolders } from "../src/fence/real-home-guard";

const here = import.meta.dir;

test.skipIf(process.platform === "win32")("started with HOME already a throwaway: that folder is looked into as any folder is, os.homedir() is a different fresh folder, and the account's home is still guarded", () => {
  const preset = realpathSync(mkdtempSync(join(tmpdir(), "moss-preset-home-")));
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), "moss-preset-tmp-")));
  mkdirSync(join(preset, ".moss"));
  const accounts = accountHomeFolders();
  const code = `
    const fs = require("node:fs");
    const os = require("node:os");
    const th = await import(${JSON.stringify(join(here, "throwaway-home.ts"))});
    const g = await import(${JSON.stringify(join(here, "real-home-fs-guard.ts"))});
    const preset = ${JSON.stringify(preset)};
    const look = (p) => { try { fs.lstatSync(p); return "entry"; } catch (e) { return e.code === "MOSS_TEST_REAL_HOME" ? "refused" : e.code; } };
    const acct = ${JSON.stringify(accounts[0] ?? "")};
    console.log("RESULT " + JSON.stringify({
      started: th.realHomeAtStart, home: os.homedir(), envHome: process.env.HOME,
      claude: look(preset + "/.claude"), moss: look(preset + "/.moss"),
      account: acct === "" ? "unknown" : g.refusedClass(acct + "/.moss/x"),
      guardsPreset: g.guardedHomes().includes(preset.toLowerCase()) || g.guardedHomes().includes(preset),
    }));`;
  const r = Bun.spawnSync([process.execPath, "-e", code], {
    env: { PATH: process.env.PATH ?? "", HOME: preset, TMPDIR: scratch, NODE_ENV: "test", MOSS_BUN_CACHE: process.env.MOSS_BUN_CACHE ?? "" },
    cwd: join(here, ".."),
  });
  const out = `${r.stdout}${r.stderr}`;
  const line = out.split("\n").find((l) => l.startsWith("RESULT "));
  expect([line !== undefined, line === undefined ? out.slice(0, 600) : ""]).toEqual([true, ""]);
  const res = JSON.parse(line!.slice(7)) as Record<string, unknown>;
  expect(res.started).toBe(preset);
  expect(res.home).not.toBe(preset);
  expect(res.envHome).toBe(res.home);
  if (accounts.length > 0) {
    // The account's home is known: the preset home is not guarded, the account's still is (the guard answers before the disk is asked).
    expect(res.guardsPreset).toBe(false);
    expect(res.claude).toBe("ENOENT");
    expect(res.moss).toBe("entry");
    expect(res.account).toBe(".moss");
  } else {
    // Unknown account home: the start home is all there is to guard.
    expect(res.guardsPreset).toBe(true);
    expect(res.moss).toBe("refused");
  }
});
