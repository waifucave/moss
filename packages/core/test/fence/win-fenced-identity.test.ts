// win-fenced.ts's `identityChecked` (lane PW): around a Windows peer folder's root, rule 4 stamps exactly what its caller
// recorded by identity, and rule 7's path-based belts (git keys, hooks, missing fenced paths, new pattern matches) leave
// that root to the caller's after-walk (`checkedRootSplit`). The real stamps are the Windows e2e's.
import { describe, expect, test } from "bun:test";
import { checkedRootSplit, existingDeniesOf } from "../../src/fence/win-fenced";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Caller } from "@waifucave/moss-protocol";
import { MossFence } from "../../src/fence/fence";
import { winFencedSpawner, type WinFencedDeps } from "../../src/fence/win-fenced";
import { formatInstallMarker, type LeaseStore } from "../../src/fence/win-sandbox";
import type { FencedRun } from "../../src/fence/spawn";

const FOLDER = "C:\\Users\\me\\proj";
const TEMP = "C:\\Users\\me\\AppData\\Local\\Temp\\moss-peer-x\\peer-1";
const DENY = [`${FOLDER}\\**\\.[eE][nN][vV][rR][cC]`, `${FOLDER}\\**\\*.[gG][iI][tT]`, "C:\\Users\\me\\**\\.[hH][uU][sS][kK][yY]", "C:\\Users\\me\\.moss", `${TEMP}\\**\\.[vV][sS][cC][oO][dD][eE]`];

describe("checkedRootSplit", () => {
  test("without a checked root: everything as before", () => {
    const s = checkedRootSplit(DENY, [TEMP, FOLDER]);
    expect(s.walk).toEqual(DENY);
    expect(s.beltRoots).toEqual([TEMP, FOLDER]);
    expect(s.stamped).toEqual([]);
    expect(s.keep(`${FOLDER}\\.envrc`)).toBe(true);
  });

  test("with one: the folder's own patterns aren't walked, nothing the walk finds in it is kept, the record is stamped, rule 7 skips it", () => {
    const stamped = [`${FOLDER}\\.envrc`, `${FOLDER}\\repo\\.git`];
    const s = checkedRootSplit(DENY, [TEMP, FOLDER], { root: FOLDER, stamped });
    expect(s.walk).toEqual(["C:\\Users\\me\\**\\.[hH][uU][sS][kK][yY]", "C:\\Users\\me\\.moss", `${TEMP}\\**\\.[vV][sS][cC][oO][dD][eE]`]);
    // A pattern from above the folder still walks, but its matches inside the folder are the caller's (its record has them).
    expect(s.keep(`${FOLDER}\\x\\.husky`)).toBe(false);
    expect(s.keep("C:\\Users\\me\\other\\.husky")).toBe(true);
    expect(s.keep(`${TEMP}\\.vscode`)).toBe(true);
    expect(s.stamped).toEqual(stamped);
    expect(s.beltRoots).toEqual([TEMP]);
    // Another spelling of the same root is the same root.
    expect(checkedRootSplit(DENY, [TEMP, "c:/users/ME/proj"], { root: FOLDER, stamped }).beltRoots).toEqual([TEMP]);
  });

  test("what rule 4 then stamps in the folder, end to end over a listing: only the record", () => {
    const tree: Record<string, string[]> = { [FOLDER]: [".envrc", "repo", "x"], [`${FOLDER}\\repo`]: [".git"], [`${FOLDER}\\x`]: [".husky"], [`${FOLDER}\\repo\\.git`]: [] };
    const dirs = new Set([FOLDER, `${FOLDER}\\repo`, `${FOLDER}\\x`, `${FOLDER}\\repo\\.git`, `${FOLDER}\\x\\.husky`, "C:\\Users\\me"]);
    const o = { list: (d: string) => (d === "C:\\Users\\me" ? ["proj"] : tree[d] ?? []), isDir: (p: string) => dirs.has(p), exists: () => false };
    const s = checkedRootSplit(DENY.slice(0, 3), [FOLDER], { root: FOLDER, stamped: [`${FOLDER}\\.envrc`] });
    const walked = existingDeniesOf(s.walk, o).paths;
    expect(walked).toContain(`${FOLDER}\\x\\.husky`);
    expect([...walked.filter(s.keep), ...s.stamped]).toEqual([`${FOLDER}\\.envrc`]);
  });
});

// The order around the launch (the Windows reviewer's race): the held places stamped for the command's account, then the
// caller's verify, then the launch; a verify that finds a change refuses the command, and the stamp is let go either way.

function machine() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "pw-order-")));
  const home = join(root, "home");
  mkdirSync(join(home, ".moss"), { recursive: true });
  const held = new Set<string>();
  const leases: LeaseStore = { tryLock: (p) => (held.has(p) ? null : (held.add(p), { release: () => { held.delete(p); } })) };
  const files: Record<string, string> = { "moss-sb-aaaaaa-1.gen": "1".repeat(32), "moss-sb-aaaaaa-1.used": "" };
  const marker = formatInstallMarker({ version: 2, ownerSid: "S-1-5-21-1", members: [{ principal: "moss-sb-aaaaaa-1", principalSid: "S-1-5-21-1001", sublayer: "x" }] });
  const launched = join(root, "launched");
  const launcher = join(root, "fake-srt.sh");
  writeFileSync(launcher, `#!/bin/sh\n/usr/bin/touch '${launched}'\nexit 0\n`);
  chmodSync(launcher, 0o755);
  const calls: string[] = [];
  const deps: WinFencedDeps = {
    launcher, launcherProblem: () => null, ownerSid: "S-1-5-21-1", programData: "C:\\ProgramData", systemRoot: "C:\\Windows",
    shells: { bash: "C:\\Program Files\\Git\\bin\\bash.exe", powershell: null }, leases: () => leases, leasesDir: `C:\\pool-${root.split(/[\\/]/).pop()}`,
    async exec(argv, x) {
      if (argv[1] === "acl" && (argv[2] === "stamp" || argv[2] === "restore")) calls.push(`${argv[2]} ${argv.at(-1)} ${x?.stdin ?? ""}`);
      if (argv[0] === "reg") return { code: 0, stdout: "    SandboxUserSid    REG_SZ    S-1-5-21-1002\r\n", stderr: "" };
      if (argv[1] === "user" && argv[2] === "status") return { code: 0, stdout: JSON.stringify({ persistent_grants: { roots: [], pending: [] } }), stderr: "" };
      return { code: 0, stdout: "", stderr: "" };
    },
    readFile: (p) => (p.endsWith("S-1-5-21-1.json") ? marker : files[p.split(/[\\/]/).pop()!] ?? null),
    writeFile: async (p, text) => { const k = p.split(/[\\/]/).pop()!; if (!(k in files)) return false; files[k] = text; return true; },
    leaseTimeoutMs: 0,
    comProblem: async () => null,
    startReapMs: 0,
  };
  return { home, deps, calls, launched: () => existsSync(launched), fence: new MossFence({ home, mossHome: join(home, ".moss"), os: "windows" }) };
}
const BOT = { kind: "session", sessionId: "s1", sessionKind: "bot", bot: "b" } as unknown as Caller;

describe.skipIf(process.platform === "win32")("identityChecked.verify: stamp, then verify, then launch", () => {
  for (const changed of [undefined, "C:\\f\\repo\\.git changed before the command started"]) {
    test(changed === undefined ? "unchanged: stamped for the account, launched, the stamp kept" : "changed: stamped, refused before any launch, the stamp kept", async () => {
      const m = machine();
      const order: string[] = [];
      const s = winFencedSpawner({ fence: m.fence, deps: m.deps, grantAhead: false, identityChecked: { root: "C:\\f", stamped: ["C:\\f\\.envrc"], verify: () => { order.push(`verify after ${m.calls.length} acl call(s)`); return changed; } } });
      const r = await s.run({ command: "x", cwd: m.home, env: {}, timeoutMs: 10_000, who: { caller: BOT } } as FencedRun);
      expect(m.calls[0]).toBe(`stamp S-1-5-21-1001 ${JSON.stringify({ denyRead: [], denyWrite: ["C:\\f\\.envrc"] })}`);
      expect(order).toEqual(["verify after 1 acl call(s)"]);
      expect(m.calls.filter((c) => c.startsWith("restore S-1-5-21-1001"))).toHaveLength(0); // the stamps stay until the account's reset has ended every process of it
      if (changed === undefined) { expect(r.kind).not.toBe("refused"); expect(m.launched()).toBe(true); }
      else { expect(r).toEqual({ kind: "refused", reason: expect.stringContaining("changed before the command started, so it didn't run") }); expect(m.launched()).toBe(false); }
    });
  }
});
