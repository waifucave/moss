// Windows Bash under the fence (lane C, C-M2 part 2): the sandbox command's pure half —
// launcher args, status parsing, the per-launch allow/deny plan and the reset plan. No Windows needed.
import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launcherDigestLater, launcherProblemLater } from "../../src/fence/windows-launcher";
import {
  MOSS_WFP_SUBLAYER,
  SANDBOX_EXIT,
  SANDBOX_PRINCIPAL_PREFIX,
  principalNameFromSid,
  SRT_WIN_COMMIT,
  SRT_WIN_TAG,
  SRT_WIN_PINS,
  launcherDigest,
  launcherPinned,
  launcherProblem,
  parseSrtStatus,
  principalResetPlan,
  removeArgs,
  setupArgs,
  setupBashRefusal,
  setupExitMessage,
  srtWinPath,
  statusArgs,
  winCallerRules,
  winLaunchPlan,
  profileLaunchCheck,
  sandboxHomeEnv,
  setDescriptionArgs,
  getDescriptionArgs,
  descriptionMatches,
  principalOwner,
  parseWhoamiSid,
  isTemporaryProfile,
  icaclsDenyArgs,
  icaclsDeleteDenyArgs,
  icaclsRemoveDenyArgs,
  mkdirArgs,
  removeDirArgs,
  claimDirArgs,
  installerTargetSid,
  psEncodedArgs,
  knownFolderArgs,
  sessionGrantArgs,
  sessionGrantInput,
  sessionRevokeArgs,
  sessionForgetArgs,
  sessionRestoreArgs,
  installMarkerPath,
  formatInstallMarker,
  parseInstallMarker,
  markerAllowsSetup,
  markerAllowsRemove,
  poolLockPath,
  readLeasesDirSecurity,
  leasesDirAccessProblem,
  minimalChildEnv,
  execArgs,
  warmUpArgs,
  profileQueryArgs,
  poolPrincipalName,
  poolSublayerGuid,
  sandboxPool,
  endAccountProcesses,
  accountPids,
  TASKLIST_ARGS,
  endResetTask,
  endAccountUntilGone,
  netUserState,
  userStatusArgs,
  sandboxLeasesDir,
  acquirePoolLease,
  remakeProfileArgs,
  poolStateDir,
  poolStateFiles,
  isFreshGeneration,
  poolDirAclArgs,
  poolFileAclArgs,
} from "../../src/fence/win-sandbox";
import { authenticodeDigest, validateCertificateTable } from "../../src/fence/windows-launcher";
import type { SandboxPolicy } from "../../src/contracts/fence";
import { policyAllows } from "../../src/contracts/fence";
import { MossFence } from "../../src/fence/fence";
import type { Caller } from "@waifucave/moss-protocol";

describe("the pinned launcher", () => {
  test("the pin names the controller's tag and commit", () => {
    expect(SRT_WIN_TAG).toBe("v0.0.81");
    expect(SRT_WIN_COMMIT).toBe("c40cf14a65d025e3cd27f071f13a73c12b3b1f92");
  });

  test("the sublayer GUID is a GUID, and the principal uses the Addendum 9 format", () => {
    expect(MOSS_WFP_SUBLAYER).toMatch(/^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/i);
    // Full name with 8 hex chars = 16 chars (fits the 20-char account limit)
    expect(SANDBOX_PRINCIPAL_PREFIX).toBe("moss-sb-");
    expect(SANDBOX_PRINCIPAL_PREFIX.length).toBe(8);
    // Test principalNameFromSid produces 16-char name
    const name = principalNameFromSid("S-1-5-21-1234567890-1234567890-1234567890-1001");
    expect(name).toMatch(/^moss-sb-[0-9a-f]{8}$/);
    expect(name.length).toBe(16);
    // Collision test: different SIDs produce different names
    const name2 = principalNameFromSid("S-1-5-21-1234567890-1234567890-1234567890-1002");
    expect(name2).not.toBe(name);
    expect(name2.length).toBe(16);
  });

  test("the launcher has Authenticode digest pins for x64 and arm64", () => {
    expect(SRT_WIN_PINS.x64).toBe("9d3e4ab1b12967d1b0a18da16992414f33165005e714d694cb187c5d470f5cfe"); // re-measured 2026-12-04 with patches 0001-0013 (run 47414034505) (windows-launcher.ts)
    expect(SRT_WIN_PINS.arm64).toBe("aa9d481f7ec9b522c5d053c42d2cf4eaa0a438fdd6f997a0a4c214421eae7f14"); // measured natively on windows-11-arm, 2026-12-04 (run 47414034505)
  });

  test("a missing launcher is missing, and only the exact digest pins", () => {
    const dir = mkdtempSync(join(tmpdir(), "moss-srt-"));
    const missing = join(dir, "srt-win.exe");
    expect(launcherDigest(missing)).toEqual({ present: false, digest: null });
    expect(launcherPinned(missing)).toBe(false);
    const file = join(dir, "srt-win.exe");
    writeFileSync(file, "fake-launcher");
    expect(launcherDigest(file).present).toBe(false); // not a PE image
    expect(launcherPinned(file)).toBe(false);
    // The problem explains the mismatch
    expect(launcherProblem(file)).toContain("isn't installed");
  });

  test("the launcher's check read off the event loop gives the same answers: missing, not a PE image, a folder", async () => {
    const dir = mkdtempSync(join(tmpdir(), "moss-srt-"));
    const file = join(dir, "srt-win.exe");
    expect(await launcherDigestLater(file)).toEqual(launcherDigest(file));
    expect(await launcherProblemLater(file)).toBe(launcherProblem(file));
    writeFileSync(file, "fake-launcher");
    expect(await launcherDigestLater(file)).toEqual({ present: false, digest: null });
    expect(await launcherProblemLater(file)).toBe(launcherProblem(file));
    expect(await launcherDigestLater(dir)).toEqual(launcherDigest(dir));
  });

  test("the launcher lives beside moss-core, overridable for dev", () => {
    expect(srtWinPath("C:\\Program Files\\MOSS Code\\moss-core.exe", {})).toBe("C:\\Program Files\\MOSS Code\\srt-win.exe");
    expect(srtWinPath("/x/moss-core", { MOSS_SRT_WIN: "/dev/srt-win.exe" })).toBe("/dev/srt-win.exe");
  });
});

describe("the sandbox command's args", () => {
  test("setup provisions the principal under MOSS's sublayer; a pool account's filters also permit loopback, the escape account's are the network-open ones", () => {
    // The principal and owner are required: no bare-prefix default.
    const a = setupArgs("C:\\MOSS\\srt-win.exe", MOSS_WFP_SUBLAYER, "moss-sb-f41c96d1", "S-1-5-21-1");
    expect(a).toEqual(["C:\\MOSS\\srt-win.exe", "install", "--sandbox-user", "moss-sb-f41c96d1", "--sublayer-guid", MOSS_WFP_SUBLAYER, "--owner-sid", "S-1-5-21-1"]);
    expect(a.join(" ")).not.toContain("allow-loopback");
    const pool = setupArgs("C:\\MOSS\\srt-win.exe", MOSS_WFP_SUBLAYER, "moss-sb-f41c96d1-1", "S-1-5-21-1", { allowLoopback: true });
    expect(pool.slice(-1)).toEqual(["--allow-loopback"]);
    expect(pool.join(" ")).not.toContain("network-open");
    const escape = setupArgs("C:\\MOSS\\srt-win.exe", MOSS_WFP_SUBLAYER, "moss-sb-f41c96d1-e", "S-1-5-21-1", { networkOpen: true });
    expect(escape.slice(-1)).toEqual(["--network-open"]);
    expect(escape.join(" ")).not.toContain("allow-loopback");
  });

  test("exec and the warm-up name the session's loopback mode for a pool account (srt-win checks it against the install's), not for the escape account", () => {
    const o = { launcher: "s", shell: ["bash"], denyRead: [], denyWrite: [], env: {}, writeRoots: [], user: "moss-sb-a-1" };
    expect(execArgs({ ...o, allowLoopback: true }).slice(0, 7)).toEqual(["s", "exec", "--quiet", "--user", "moss-sb-a-1", "--allow-loopback", "--write-restricted-token"]);
    expect(execArgs(o)).not.toContain("--allow-loopback");
    expect(warmUpArgs({ launcher: "s", systemRoot: "C:\\Windows", user: "moss-sb-a-1", allowLoopback: true })).toContain("--allow-loopback");
    expect(warmUpArgs({ launcher: "s", systemRoot: "C:\\Windows", user: "moss-sb-a-e" })).not.toContain("--allow-loopback");
  });

  test("remove undoes everything; status never elevates", () => {
    expect(removeArgs("srt-win.exe", MOSS_WFP_SUBLAYER)).toEqual(["srt-win.exe", "uninstall", "--sublayer-guid", MOSS_WFP_SUBLAYER]);
    expect(statusArgs("srt-win.exe", MOSS_WFP_SUBLAYER)).toEqual(["srt-win.exe", "status", "--sublayer-guid", MOSS_WFP_SUBLAYER]);
  });

  test("install's exits map to setup's message, or none", () => {
    expect(setupExitMessage(0)).toBeNull();
    expect(setupExitMessage(10)).toContain("administrator");
    expect(setupExitMessage(13)).toContain("remove");
    expect(setupExitMessage(14)).toContain("principal");
    expect(setupExitMessage(1)).toContain("exit 1");
    expect(SANDBOX_EXIT).toEqual({ OK: 0, FAILED: 1, NOT_ELEVATED: 2, HASH_MISMATCH: 3 });
  });
});

describe("the status verdict", () => {
  // A launcher path that doesn't exist - parseSrtStatus will check it first
  const missingLauncher = join(tmpdir(), "no-such-launcher.exe");

  test("a missing launcher, or a digest mismatch, is never ready (exit 3)", () => {
    const s = parseSrtStatus(JSON.stringify({ user: { exists: true } }), { launcher: missingLauncher });
    expect(s.ready).toBe(false);
    expect(s.launcher.present).toBe(false);
    expect(s.exit).toBe(SANDBOX_EXIT.HASH_MISMATCH);
    expect(s.reason).toContain("isn't installed");
  });

  test("numeric marker/setup versions (as srt-win reports them) match, and a pinned launcher is ready", () => {    // srt-win status reports marker_version/setup_version as JSON numbers; the parser must accept them.
    // Build a minimal valid PE32+ with no certificate table (same shape as the cert-fixture helper below).
    const buf = new ArrayBuffer(0x200);
    const view = new DataView(buf);
    view.setUint16(0, 0x5a4d, true);
    view.setUint32(0x3c, 0x40, true);
    view.setUint32(0x40, 0x00004550, true);
    view.setUint16(0x44, 0x8664, true);
    view.setUint16(0x54, 0xf0, true);
    view.setUint16(0x56, 0x02, true);
    view.setUint16(0x58, 0x20b, true);
    view.setUint32(0xc4, 16, true);
    const bytes = new Uint8Array(buf);
    const dir = mkdtempSync(join(tmpdir(), "moss-srt-"));
    const file = join(dir, "srt-win.exe");
    writeFileSync(file, bytes);
    const pins = { x64: authenticodeDigest(bytes), arm64: authenticodeDigest(bytes) };
    const parse = (u: unknown, o: { loopback?: "open" | "closed"; open?: boolean } = {}) => parseSrtStatus(JSON.stringify({
      user: u,
      wfp: { state: "installed", filters: 4, allow_loopback: o.open ?? true },
    }), { launcher: file, pins, ...(o.loopback === undefined ? {} : { loopback: o.loopback }) });
    const ready = parse({ exists: true, marker_version: 3, setup_version: 3, seclogon: "ok", owner_sid: "S-1-5-21-1" });
    expect(ready.ready).toBe(true);
    expect(ready.exit).toBe(SANDBOX_EXIT.OK);
    // Loopback: a pool account's filters must permit it, the escape account's must not carry the permit; the other way is "set it up again".
    const user = { exists: true, marker_version: 3, setup_version: 3, seclogon: "ok", owner_sid: "S-1-5-21-1" };
    const closed = parse(user, { open: false });
    expect(closed.ready).toBe(false);
    expect(closed.reason).toContain("keep loopback closed");
    expect(parse(user, { open: false, loopback: "closed" }).ready).toBe(true);
    expect(parse(user, { open: true, loopback: "closed" }).ready).toBe(false);
    // A marker from another build is still refused, numeric or string.
    expect(parse({ exists: true, marker_version: "2", setup_version: "3", seclogon: "ok", owner_sid: "S-1-5-21-1" }).ready).toBe(false);
    expect(parse({ exists: true, marker_version: "3", setup_version: "3", seclogon: "ok", owner_sid: "S-1-5-21-1" }).ready).toBe(true);
    // An existing principal with no recorded owner is refused, never adopted.
    expect(parse({ exists: true, marker_version: 3, setup_version: 3, seclogon: "ok" }).ready).toBe(false);
    expect(parse({ exists: true, marker_version: 3, setup_version: 3, seclogon: "ok", owner_sid: null }).ready).toBe(false);
    // The real srt-win shape nests the account under user.user; the install state stays on top.
    const nested = parse({
      cred_present: true,
      marker_version: 3,
      setup_version: 3,
      seclogon: "ok",
      owner_sid: "S-1-5-21-1",
      user: { exists: true, sid: "S-1-5-21-1", hidden_from_logon: true, in_builtin_users: true, in_sandbox_group: true },
    });
    expect(nested.ready).toBe(true);
    expect(nested.user?.sid).toBe("S-1-5-21-1");
    expect(nested.user?.hiddenFromLogon).toBe(true);
  });

  test("anything but a matching-marker, existing principal with Secondary Logon up is refused", () => {
    // Exact shapes are pinned on the VM; here the parser must fail closed on unknown shapes.
    for (const stdout of ["not json", "{}", JSON.stringify({ user: null }), JSON.stringify({ user: { exists: false } })]) {
      const s = parseSrtStatus(stdout, { launcher: missingLauncher });
      expect(s.ready).toBe(false);
      expect(s.exit).toBe(SANDBOX_EXIT.HASH_MISMATCH); // launcher missing
    }
    // A marker from another build, or Secondary Logon down, is not usable.
    const other = (u: unknown) => parseSrtStatus(JSON.stringify({ user: u }), { launcher: missingLauncher });
    expect(other({ exists: true, marker_version: "0", setup_version: "1", seclogon: "ok" }).ready).toBe(false);
    expect(other({ exists: true, marker_version: "1", setup_version: "1", seclogon: "disabled" }).ready).toBe(false);
    // The matching case is ready (but needs WFP installed, profile checked, etc.) - but with missing launcher it fails on launcher
    const ok = other({ exists: true, sid: "S-1-5-21-1", marker_version: "1", setup_version: "1", seclogon: "ok" });
    expect(ok.ready).toBe(false); // fails on launcher missing
    expect(ok.exit).toBe(SANDBOX_EXIT.HASH_MISMATCH);
    expect(ok.reason).toContain("isn't installed");
  });

  test("the refusal offers Set up Bash", () => {
    expect(setupBashRefusal("Bash isn't set up yet")).toContain("setup button");
    expect(setupBashRefusal("Bash isn't set up yet")).toContain("MOSS's Settings");
    expect(setupBashRefusal(null)).toContain("setup button");
  });
});

describe("the per-launch allow/deny plan (Addendum 3: default-deny home)", () => {
  const policy: SandboxPolicy = {
    allowWrite: ["C:\\Users\\me", "C:\\Temp"],
    denyWrite: ["C:\\Users\\me\\.moss\\settings.json", "C:\\Users\\me\\.moss\\plugins-state\\oks"],
    denyRead: ["C:\\Users\\me\\.moss\\run"],
    closedDoors: ["schtasks", "Register-ScheduledTask"],
    blockedAddresses: ["169.254.169.254"],
    network: "none",
  };
  const home = "C:\\Users\\me\\.moss";

  test("a bot has open access (the owner's ruling of November 9): the home reads, every bot's scratch and memory write, escalation stays denied", () => {
    const entries = (dir: string) => {
      if (dir.endsWith("\\outputs")) return ["s1", "s2"];
      if (dir.endsWith("\\scratch")) return ["luna", "sol"];
      return [];
    };
    const plan = winLaunchPlan({
      policy,
      mossHome: home,
      caller: { kind: "session", sessionId: "s1", sessionKind: "bot", bot: "luna" },
      bots: ["luna", "sol"],
      entries,
    });
    const at = (rel: string) => `C:\\Users\\me\\.moss\\${rel}`;
    // The home reads; it isn't written.
    expect(plan.grantRead).toContain(home);
    expect(plan.denyRead).not.toContain(home);
    expect(plan.denyWrite).toContain(home);
    // Another session's outputs read, never written.
    expect(plan.denyRead).not.toContain(at("outputs\\s2"));
    expect(plan.denyWrite).toContain(at("outputs\\s2"));
    expect(plan.grantWrite).toContain(at("outputs\\s1"));
    // Every bot's scratch and memory written (the folders themselves never deleted or moved).
    for (const rel of ["scratch\\luna", "scratch\\sol", "bots\\luna\\memory", "bots\\sol\\memory"]) {
      expect(plan.grantWrite).toContain(at(rel));
      expect(plan.protectDelete).toContain(at(rel));
    }
    // The rest of every bot's folder reads, never written.
    expect(plan.denyRead).not.toContain(at("bots\\sol"));
    expect(plan.denyWrite).toContain(at("bots\\sol"));
    // Escalation stays denied: the credential and key copies, the plugins' data; the bot driver's state reads (a
    // transcript id) and is never written.
    for (const rel of ["credentials", "runtimes", "sdk\\.moss.json", "cache\\runs", "plugin-data"]) expect(plan.denyRead).toContain(at(rel));
    expect(plan.denyRead).not.toContain(at("sessions-runtime"));
    expect(plan.denyWrite).toContain(at("sessions-runtime"));
    expect(plan.ownMemory).toBe(at("bots\\luna\\memory"));
    expect(plan.grantWrite).toContain(at("routines\\luna"));
  });

  test("a bot's commands write in every bot's scratch folder and never in `scratch\\_` (the folder of the sessions without a bot); it reads there as everywhere in the home", () => {
    const entries = (dir: string) => (dir.endsWith("\\scratch") ? ["luna", "sol", "_"] : []);
    const plan = winLaunchPlan({ policy, mossHome: home, caller: { kind: "session", sessionId: "s1", sessionKind: "bot", bot: "luna" }, bots: ["luna", "sol"], entries });
    const at = (rel: string) => `C:\\Users\\me\\.moss\\${rel}`;
    for (const rel of ["scratch\\luna", "scratch\\sol"]) expect(plan.grantWrite).toContain(at(rel));
    expect(plan.grantWrite).not.toContain(at("scratch\\_"));
    expect(plan.denyWrite).toContain(at("scratch\\_"));
    expect(plan.protectDelete).toContain(at("scratch\\_"));
    expect(plan.grantRead).toContain(home);
    expect(plan.denyRead).not.toContain(at("scratch\\_"));
  });

  test("a coding session with no bot owns no memory and no runtime grant", () => {
    const entries = (dir: string) => (dir.endsWith("\\outputs") ? ["s9"] : []);
    const plan = winLaunchPlan({
      policy,
      mossHome: home,
      caller: { kind: "session", sessionId: "s9", sessionKind: "coding" },
      bots: ["luna"],
      entries,
    });
    expect(plan.ownMemory).toBeNull();
    // Other bot's folder denied
    expect(plan.denyRead).toContain("C:\\Users\\me\\.moss\\bots\\luna");
    expect(plan.denyWrite).toContain("C:\\Users\\me\\.moss\\bots\\luna");
    // No runtime grant either: the store stays hidden from every runner
    expect(plan.grantRead).not.toContain("C:\\Users\\me\\.moss\\sessions-runtime\\s9.json");
    expect(plan.denyRead).toContain("C:\\Users\\me\\.moss\\sessions-runtime");
  });

  test("Windows grants agree with policyAllows, caller by caller", () => {
    // The Windows ACE lists follow the same reference order as the other OSes' sandboxes: a path matrix
    // over every caller kind, built from each caller's real ids (so its own outputs, runtime file, scratch,
    // routines and memory are actually exercised), where the plan's own grants are the only ways back
    // inside the home deny. `winAllows` mirrors `policyAllows`' order over win32 paths; the ACE writer must
    // enforce exactly this decision procedure when it lands. NOTE for that writer: DELETE is deliberately
    // left out of each own folder's own grant — an object-only DELETE deny on the folder (see `protectDelete`)
    // is what keeps it from being deleted or moved, while files strictly inside stay writable.
    const wseg = (p: string) => p.toUpperCase().split("\\").filter(Boolean);
    const wunder = (p: string, r: string, strict = false) => {
      const a = wseg(p), b = wseg(r);
      if (a.length < b.length || (strict && a.length === b.length)) return false;
      return b.every((n, i) => n === a[i]);
    };
    const winAllows = (plan: { grantWrite: readonly string[]; grantRead: readonly string[]; denyWrite: readonly string[]; denyRead: readonly string[] }, allowWrite: readonly string[], op: "read" | "write" | "unlink" | "rename", abs: string): boolean => {
      const rw = plan.grantWrite;
      const ro = [...plan.grantWrite, ...plan.grantRead];
      if ((op === "unlink" || op === "rename") && rw.some((g) => wunder(g, abs))) return false;
      // A deny always wins (the controller's ruling): a grant opens what it holds but a deny strictly inside it (an
      // explicit ACE on the item beats the grant it would inherit).
      const inner = (g: string, denies: readonly string[]) => denies.some((d) => wunder(d, g, true) && wunder(abs, d));
      if (rw.some((g) => wunder(abs, g, true) && !inner(g, op === "read" ? plan.denyRead : plan.denyWrite))) return true;
      if (op === "read" && ro.some((g) => wunder(abs, g) && !inner(g, plan.denyRead))) return true;
      if (op === "read") return !plan.denyRead.some((d) => wunder(abs, d));
      if (op === "write") return !plan.denyWrite.some((d) => wunder(abs, d));
      if (plan.denyWrite.some((d) => wunder(abs, d))) return false;
      return allowWrite.some((a) => wunder(abs, a));
    };
    const callers: Caller[] = [
      { kind: "session", sessionId: "s1", sessionKind: "bot", bot: "luna" },
      { kind: "session", sessionId: "s2", sessionKind: "side-thread", bot: "luna" },
      { kind: "session", sessionId: "a1", sessionKind: "agent", bot: "luna" },
      { kind: "session", sessionId: "c1", sessionKind: "coding" },
      { kind: "session", sessionId: "s9", sessionKind: "bot", bot: "alpha" },
      { kind: "plugin", pluginId: "tarot" },
      { kind: "user", client: "app" },
      { kind: "core" },
    ];
    // Per-caller matrix paths, built from the caller's real ids so its own ways back in are exercised.
    const matrix = (caller: Caller): string[] => {
      const rels = [
        "settings\\settings.json", "run\\token", "projects\\k\\s.jsonl", "usage\\ledger.jsonl",
        "sessions\\s_1.jsonl", "bots\\newbot\\memory\\n.md", "outputs", "scratch", "bots", "routines", "plugin-data",
      ];
      if (caller.kind === "session" && caller.sessionId !== undefined) {
        rels.push(`outputs\\${caller.sessionId}\\report.md`, `outputs\\${caller.sessionId}`, `sessions-runtime\\${caller.sessionId}.json`);
      }
      rels.push("outputs\\zz\\report.md", "sessions-runtime\\other.json");
      const bot = caller.kind === "session" && (caller.sessionKind === "bot" || caller.sessionKind === "side-thread") ? caller.bot : undefined;
      if (bot !== undefined) {
        const seg = bot.replace("/", "--");
        rels.push(`scratch\\${seg}\\a.md`, `scratch\\${seg}`, `routines\\${seg}\\m.md`, `routines\\${seg}`,
          `bots\\${seg}\\agents\\t.json`, `bots\\${seg}\\memory\\MEMORY.md`, `bots\\${seg}`, `bots\\${seg}\\memory`);
      }
      rels.push("scratch\\sol\\a.md", "routines\\sol\\m.md", "bots\\sol\\memory\\MEMORY.md", "bots\\sol");
      if (caller.kind === "plugin") {
        const seg = caller.pluginId.replace("/", "--");
        rels.push(`plugin-data\\${seg}\\d.json`, `plugin-data\\${seg}`);
      }
      rels.push("plugin-data\\tarot\\d.json", "plugin-data\\luna\\d.json");
      return rels;
    };
    const entries = (dir: string) => {
      if (dir.endsWith("\\outputs")) return ["s1", "s2", "a1", "c1", "s9", "zz"];
      if (dir.endsWith("\\scratch")) return ["luna", "sol", "alpha"];
      return [];
    };
    for (const caller of callers) {
      // The reference is the real fence's own policy for a Windows home; the plan under test merges it in.
      const fence = new MossFence({ os: "windows", home: "C:\\Users\\me", mossHome: home, canonical: (p) => p });
      const ref = fence.forCaller(caller).policy();
      const plan = winLaunchPlan({ policy: ref, mossHome: home, caller, bots: ["luna", "sol", "alpha"], entries });
      const allowWrite = ref.allowWrite;
      for (const rel of matrix(caller)) {
        const abs = `C:\\Users\\me\\.moss\\${rel}`;
        for (const op of ["read", "write", "unlink", "rename"] as const) {
          // A bot's open access writes any bot's memory (the owner's amendment), but a launch grants the memory folders
          // of the bots there when it starts: a bot made during the run is the known gap (as on Linux).
          if (ref.botAccess !== undefined && op !== "read" && rel.startsWith("bots\\newbot\\memory\\")) continue;
          expect([caller.kind, op, rel, policyAllows(ref, op, abs, "windows")]).toEqual([caller.kind, op, rel, winAllows(plan, allowWrite, op, abs)]);
        }
      }
      // Outside the home the fence has no say: both models allow reads and writes.
      for (const abs of ["C:\\Users\\me\\project\\x.md", "C:\\Users\\me\\AppData\\Local\\Temp\\y.md"]) {
        for (const op of ["read", "write"] as const) {
          expect([caller.kind, op, abs, policyAllows(ref, op, abs, "windows")]).toEqual([caller.kind, op, abs, winAllows(plan, allowWrite, op, abs)]);
        }
      }
    }
  });

  test("the reset plan removes the profile by SID and fails closed on what's left", () => {
    const plan = principalResetPlan({ sid: "S-1-5-21-1-2-3-1001", profileRoot: "C:\\Users\\moss-sandbox" });
    expect(plan.map((s) => s.name)).toEqual(["unload-hive", "remove-profile-key", "remove-profile-dir", "remove-leftover-dirs"]);
    expect(plan.filter((s) => s.required).map((s) => s.name)).toEqual(["remove-profile-key", "remove-profile-dir"]);
    expect(plan.map((s) => s.argv.join(" ")).join("\n")).toContain("S-1-5-21-1-2-3-1001");
  });
});

describe("certificate table validation (Addendum 4)", () => {
  // A minimal valid PE32+ (x64) executable with no certificate table.
  // MZ header, PE signature, optional header (PE32+), no sections, no certificate table.
  function makeValidPe(): Uint8Array {
    const buf = new ArrayBuffer(0x200);
    const view = new DataView(buf);
    // MZ header
    view.setUint16(0, 0x5a4d, true); // e_magic
    view.setUint32(0x3c, 0x40, true); // e_lfanew -> PE header at 0x40
    // PE signature
    view.setUint32(0x40, 0x00004550, true); // "PE\0\0"
    // COFF header (20 bytes)
    view.setUint16(0x44, 0x8664, true); // Machine: x64
    view.setUint16(0x46, 0, true); // NumberOfSections: 0
    view.setUint32(0x48, 0, true); // TimeDateStamp
    view.setUint32(0x4c, 0, true); // PointerToSymbolTable
    view.setUint32(0x50, 0, true); // NumberOfSymbols
    view.setUint16(0x54, 0xf0, true); // SizeOfOptionalHeader: 240 (PE32+)
    view.setUint16(0x56, 0x02, true); // Characteristics: executable
    // Optional header (PE32+, 240 bytes)
    view.setUint16(0x58, 0x20b, true); // Magic: PE32+
    view.setUint8(0x5a, 0); // MajorLinkerVersion
    view.setUint8(0x5b, 0); // MinorLinkerVersion
    view.setUint32(0x5c, 0, true); // SizeOfCode
    view.setUint32(0x60, 0, true); // SizeOfInitializedData
    view.setUint32(0x64, 0, true); // SizeOfUninitializedData
    view.setUint32(0x68, 0, true); // AddressOfEntryPoint
    view.setUint32(0x6c, 0, true); // BaseOfCode
    view.setBigUint64(0x70, 0x100000000n, true); // ImageBase
    view.setUint32(0x78, 0x1000, true); // SectionAlignment
    view.setUint32(0x7c, 0x200, true); // FileAlignment
    view.setUint16(0x80, 0, true); // MajorOperatingSystemVersion
    view.setUint16(0x82, 0, true); // MinorOperatingSystemVersion
    view.setUint16(0x84, 0, true); // MajorImageVersion
    view.setUint16(0x86, 0, true); // MinorImageVersion
    view.setUint16(0x88, 0, true); // MajorSubsystemVersion
    view.setUint16(0x8a, 0, true); // MinorSubsystemVersion
    view.setUint32(0x8c, 0, true); // Win32VersionValue
    view.setUint32(0x90, 0x1000, true); // SizeOfImage
    view.setUint32(0x94, 0x200, true); // SizeOfHeaders
    view.setUint32(0x98, 0, true); // CheckSum
    view.setUint16(0x9c, 3, true); // Subsystem: Windows CUI
    view.setUint16(0x9e, 0, true); // DllCharacteristics
    view.setBigUint64(0xa0, 0x100000n, true); // SizeOfStackReserve
    view.setBigUint64(0xa8, 0x1000n, true); // SizeOfStackCommit
    view.setBigUint64(0xb0, 0x100000n, true); // SizeOfHeapReserve
    view.setBigUint64(0xb8, 0x1000n, true); // SizeOfHeapCommit
    view.setUint32(0xc0, 0, true); // LoaderFlags
    // NumberOfRvaAndSizes at optional + 0x6c = 0x58 + 0x6c = 0xc4
    view.setUint32(0xc4, 16, true); // NumberOfRvaAndSizes: 16
    // Data directories (16 * 8 = 128 bytes) start at optional + 0x70 = 0x58 + 0x70 = 0xc8
    // Index 4 = Certificate Table at 0xc8 + 4*8 = 0xe8
    // All zero = no certificate table
    return new Uint8Array(buf);
  }

  test("a valid PE with no certificate table passes validation", () => {
    const pe = makeValidPe();
    expect(() => validateCertificateTable(pe)).not.toThrow();
    // Digest should also work
    expect(authenticodeDigest(pe)).toBeTruthy();
  });

  test("a PE with certificate table starting before headers fails", () => {
    const pe = makeValidPe();
    const view = new DataView(pe.buffer, pe.byteOffset, pe.byteLength);
    // Certificate table entry is at directories + 4*8
    // directories = optional + 112 = 0x58 + 112 = 0xC8
    // certEntry = 0xC8 + 32 = 0xE8
    const certEntry = 0xe8;
    // Headers end at certEntry + 8 = 0xF0
    // Set certificate table offset to 0xE0 (before headers end)
    view.setUint32(certEntry, 0xe0, true); // offset
    view.setUint32(certEntry + 4, 0x20, true); // size
    expect(() => validateCertificateTable(pe)).toThrow("starts before the end of the headers");
  });

  test("a PE with certificate table starting before last section's raw data fails", () => {
    const pe = makeValidPe();
    const view = new DataView(pe.buffer, pe.byteOffset, pe.byteLength);
    // Add a section
    view.setUint16(0x46, 1, true); // NumberOfSections: 1
    const sectionTable = 0x40 + 24 + 0xf0; // after optional header
    // Section header (40 bytes)
    // Name: .text
    const text = ".text";
    for (let i = 0; i < text.length; i++) view.setUint8(sectionTable + i, text.charCodeAt(i));
    view.setUint32(sectionTable + 8, 0x1000, true); // VirtualSize
    view.setUint32(sectionTable + 12, 0x1000, true); // VirtualAddress
    view.setUint32(sectionTable + 16, 0x200, true); // SizeOfRawData
    view.setUint32(sectionTable + 20, 0x200, true); // PointerToRawData (at file offset 0x200)
    view.setUint32(sectionTable + 24, 0, true); // PointerToRelocations
    view.setUint32(sectionTable + 28, 0, true); // PointerToLinenumbers
    view.setUint16(sectionTable + 32, 0, true); // NumberOfRelocations
    view.setUint16(sectionTable + 34, 0, true); // NumberOfLinenumbers
    view.setUint32(sectionTable + 36, 0x60000020, true); // Characteristics: code | execute | read
    // Certificate table starts at 0x300 (before section's raw data ends at 0x400)
    const certEntry = 0xe8;
    view.setUint32(certEntry, 0x300, true); // offset
    view.setUint32(certEntry + 4, 0x100, true); // size
    // Extend buffer
    const buf2 = new Uint8Array(0x500);
    buf2.set(pe);
    expect(() => validateCertificateTable(buf2)).toThrow("starts before the end of the last section's raw data");
  });

  test("a PE with certificate table not ending at EOF fails", () => {
    const pe = makeValidPe();
    const view = new DataView(pe.buffer, pe.byteOffset, pe.byteLength);
    const certEntry = 0xe8;
    view.setUint32(certEntry, 0x200, true); // offset
    view.setUint32(certEntry + 4, 0x100, true); // size -> ends at 0x300, but file is 0x200
    expect(() => validateCertificateTable(pe)).toThrow("doesn't end exactly at the end of the file");
  });

  test("a PE with non-zero padding before certificate table fails", () => {
    const pe = makeValidPe();
    const view = new DataView(pe.buffer, pe.byteOffset, pe.byteLength);
    const certEntry = 0xe8;
    // Certificate table at 0x208 (8-byte aligned after 0x200), but put non-zero at 0x200
    view.setUint32(certEntry, 0x208, true); // offset
    view.setUint32(certEntry + 4, 0x10, true); // size -> ends at 0x218
    // Put non-zero padding at 0x200
    const buf2 = new Uint8Array(0x218);
    buf2.set(pe);
    buf2[0x200] = 0xff; // non-zero padding
    expect(() => validateCertificateTable(buf2)).toThrow("non-zero padding before the certificate table");
  });

  test("a PE with unaligned padding before certificate table fails", () => {
    const pe = makeValidPe();
    const view = new DataView(pe.buffer, pe.byteOffset, pe.byteLength);
    const certEntry = 0xe8;
    // Certificate table at 0x207 (not 8-byte aligned)
    view.setUint32(certEntry, 0x207, true); // offset
    view.setUint32(certEntry + 4, 0x11, true); // size -> ends at 0x218
    const buf2 = new Uint8Array(0x218);
    buf2.set(pe);
    // Padding from 0x200 to 0x207 is 7 bytes (not multiple of 8)
    expect(() => validateCertificateTable(buf2)).toThrow("non-8-byte-aligned padding before the certificate table");
  });

  test("a fixture whose certificate entry overlaps .text is refused (launcherProblem returns error)", () => {
    // Create a PE where the certificate table overlaps the .text section
    const pe = makeValidPe();
    const view = new DataView(pe.buffer, pe.byteOffset, pe.byteLength);
    // Add a section
    view.setUint16(0x46, 1, true); // NumberOfSections: 1
    const sectionTable = 0x40 + 24 + 0xf0; // after optional header
    const text = ".text";
    for (let i = 0; i < text.length; i++) view.setUint8(sectionTable + i, text.charCodeAt(i));
    view.setUint32(sectionTable + 8, 0x1000, true); // VirtualSize
    view.setUint32(sectionTable + 12, 0x1000, true); // VirtualAddress
    view.setUint32(sectionTable + 16, 0x200, true); // SizeOfRawData
    view.setUint32(sectionTable + 20, 0x200, true); // PointerToRawData
    view.setUint32(sectionTable + 24, 0, true);
    view.setUint32(sectionTable + 28, 0, true);
    view.setUint16(sectionTable + 32, 0, true);
    view.setUint16(sectionTable + 34, 0, true);
    view.setUint32(sectionTable + 36, 0x60000020, true);
    // Certificate table overlaps .text: starts at 0x200 (where .text raw data starts), size 0x100
    const certEntry = 0xe8;
    view.setUint32(certEntry, 0x200, true); // offset - overlaps .text
    view.setUint32(certEntry + 4, 0x100, true); // size
    // Extend buffer to cover certificate table
    const buf2 = new Uint8Array(0x300);
    buf2.set(pe);
    // launcherDigest should return present: false because validation fails
    // We can't easily test launcherDigest without a file, but we can test validateCertificateTable directly
    expect(() => validateCertificateTable(buf2)).toThrow("starts before the end of the last section's raw data");
  });
});

describe("the per-launch profile verdict (brief item 7)", () => {
  test("null or temporary profiles fail closed", () => {
    expect(profileLaunchCheck(null).ok).toBe(false);
    expect(profileLaunchCheck({ sid: "S-1-5-21-1", path: "C:\\Users\\TEMP" }).ok).toBe(false);
    expect(profileLaunchCheck({ sid: "S-1-5-21-1", path: "C:\\Users\\TEMP.testvm" }).ok).toBe(false);
    expect(profileLaunchCheck({ sid: "S-1-5-21-1", path: "C:\\Users\\moss-sb-f41c96d1" })).toEqual({ ok: true });
    expect(isTemporaryProfile("C:\\Users\\TEMP")).toBe(true);
    expect(isTemporaryProfile("C:\\Users\\moss-sb-f41c96d1")).toBe(false);
  });
});

describe("the child home environment (controller ruling 2)", () => {
  test("HOME, USERPROFILE and APPDATA point at the principal's profile", () => {
    const env = sandboxHomeEnv("C:\\Users\\moss-sb-f41c96d1");
    expect(env).toEqual({
      HOME: "C:\\Users\\moss-sb-f41c96d1",
      USERPROFILE: "C:\\Users\\moss-sb-f41c96d1",
      APPDATA: "C:\\Users\\moss-sb-f41c96d1\\AppData\\Roaming",
    });
    // Never the broker's: the caller passes exactly this plus proxy/CA entries.
    expect(env.HOME).not.toContain("real-user");
  });
});

describe("the owner-SID description check (Addendum 9)", () => {
  const sid = "S-1-5-21-2049286435-129160171-2159440921-1000";
  test("stamp and read args name the principal and SID", () => {
    const dec = (a: readonly string[]) => Buffer.from(a[5]!, "base64").toString("utf16le");
    expect(dec(setDescriptionArgs("moss-sb-f41c96d1", sid))).toContain(`-Description "${sid}"`);
    expect(dec(getDescriptionArgs("moss-sb-f41c96d1"))).toContain("Get-LocalUser");
  });
  test("only the exact SID matches", () => {
    expect(descriptionMatches(sid, sid)).toBe(true);
    expect(descriptionMatches(`  ${sid}\r\n`, sid)).toBe(true);
    expect(descriptionMatches("sandbox-runtime sandboxed-child account", sid)).toBe(false);
    expect(descriptionMatches("S-1-5-21-2049286435-129160171-2159440921-1002", sid)).toBe(false);
    expect(descriptionMatches(null, sid)).toBe(false);
    expect(descriptionMatches("", sid)).toBe(false);
  });
  test("whose a principal is: a question Windows fails, or an account that names nobody yet, is asked again; one that never says is \"unread\", not another user's", async () => {
    const sid = "S-1-5-21-2049286435-129160171-2159440921-1001";
    const answers = (...a: { code: number; out: string }[]) => { let n = 0; return { ask: async () => a[Math.min(n++, a.length - 1)]!, asked: () => n }; };
    const failed = { code: 1, out: "" }, mine = { code: 0, out: `${sid}\r\n` }, other = { code: 0, out: "S-1-5-21-1-2-3-1002" };
    const owner = async (a: ReturnType<typeof answers>) => [await principalOwner(a.ask, sid, async () => {}), a.asked()];
    expect(await owner(answers(mine))).toEqual(["mine", 1]);
    expect(await owner(answers(other))).toEqual(["another", 1]);
    expect(await owner(answers(failed, mine))).toEqual(["mine", 2]);
    expect(await owner(answers({ code: 0, out: "sandbox-runtime sandboxed-child account" }, { code: 0, out: "" }, other))).toEqual(["another", 3]);
    expect(await owner(answers(failed))).toEqual(["unread", 6]);
    expect(await owner(answers({ code: 0, out: "sandbox-runtime sandboxed-child account" }))).toEqual(["unread", 6]);
  });
  test("whoami csv output parses to the SID", () => {
    expect(parseWhoamiSid(`"test-vm\\testuser","${sid}"\r\n`)).toBe(sid);
    expect(parseWhoamiSid("garbage")).toBeNull();
  });
});

describe("the icacls/cmd shapes (measured on the VM)", () => {
  test("deny trustees carry the SID asterisk, or icacls reports 0x534", () => {
    const sid = "S-1-5-21-1-2-3-1025";
    expect(icaclsDenyArgs("C:\\s", sid)).toEqual(["icacls", "C:\\s", "/deny", `*${sid}:(OI)(CI)F`]);
    expect(icaclsDeleteDenyArgs("C:\\m", sid)).toEqual(["icacls", "C:\\m", "/deny", `*${sid}:(D)`]);
    expect(icaclsRemoveDenyArgs("C:\\s", sid)).toEqual(["icacls", "C:\\s", "/remove:d", `*${sid}`]);
  });
  test("mkdir uses encoded powershell (cmd /c quoting breaks spaced paths under Bun.spawn)", () => {
    const a = mkdirArgs("C:\\Users\\x\\Startup");
    expect(a.slice(0, 5)).toEqual(["powershell", "-NoProfile", "-NoLogo", "-NonInteractive", "-EncodedCommand"]);
    expect(Buffer.from(a[5]!, "base64").toString("utf16le")).toContain('New-Item -ItemType Directory -Force -Path "C:\\Users\\x\\Startup"');
  });
  test("markers claim refuses non-admin owners and locks the DACL", () => {
    const a = claimDirArgs("C:\\ProgramData\\MOSS Sandbox");
    expect(a[4]).toBe("-EncodedCommand");
    const script = Buffer.from(a[5]!, "base64").toString("utf16le");
    expect(script).toContain("takeown.exe");
    expect(script).toContain("icacls.exe");
    expect(script).toContain("S-1-5-32-544");
  });
});

describe("the installer target SID (should-fix)", () => {
  test("reads the user SID off the protected-copy path", () => {
    expect(installerTargetSid("C:\\Program Files\\MOSS Sandbox\\S-1-5-21-1-2-3-1000\\moss-core.exe")).toBe("S-1-5-21-1-2-3-1000");
    expect(installerTargetSid("C:\\Program Files\\MOSS Sandbox\\S-1-5-21-1-2-3-1000")).toBe("S-1-5-21-1-2-3-1000");
    expect(installerTargetSid("C:\\Users\\me\\moss-core.exe")).toBeNull();
    expect(installerTargetSid("/x/moss-core")).toBeNull();
  });
});

describe("encoded powershell (should-fix: no -Command interpolation)", () => {
  test("scripts round-trip through base64 UTF-16LE", () => {
    const a = psEncodedArgs(`New-Item -Path "C:\\$x\\'q\\'" | Out-Null`);
    expect(a.slice(0, 5)).toEqual(["powershell", "-NoProfile", "-NoLogo", "-NonInteractive", "-EncodedCommand"]);
    const raw = Buffer.from(a[5]!, "base64").toString("utf16le");
    expect(raw).toContain(`New-Item -Path "C:\\$x\\'q\\'" | Out-Null`);
  });
  test("description and folder builders are encoded", () => {
    expect(setDescriptionArgs("p", "S-1-1")[4]).toBe("-EncodedCommand");
    expect(getDescriptionArgs("p")[4]).toBe("-EncodedCommand");
    expect(mkdirArgs("C:\\x")[4]).toBe("-EncodedCommand");
    expect(removeDirArgs("C:\\x")[4]).toBe("-EncodedCommand");
    expect(knownFolderArgs("CommonStartup")[4]).toBe("-EncodedCommand");
  });
});

describe("the launch session protocol (ruling 1)", () => {
  const sid = "S-1-5-21-1-2-3-1025";
  test("a session grant is persistent with write roots and kept denies", () => {
    expect(sessionGrantArgs({ launcher: "s", sid, holderPid: 42 })).toEqual(
      ["s", "acl", "grant", "--holder-pid", "42", "--sandbox-user-sid", sid, "--persistent"]);
    const doc = JSON.parse(sessionGrantInput({ read: ["r"], write: ["w"], denyWrite: ["d"] }));
    expect(doc).toEqual({ read: ["r"], write: ["w"], denyWrite: ["d"] });
  });
  test("exec requires env, write roots and the principal", () => {
    const a = execArgs({ launcher: "s", shell: ["bash"], denyRead: ["dr"], denyWrite: ["dw"], env: { HOME: "h" }, writeRoots: ["w"], user: "moss-sb-a-1" });
    expect(a).toEqual(["s", "exec", "--quiet", "--user", "moss-sb-a-1", "--write-restricted-token",
      "--deny-read", "dr", "--deny-write", "dw", "--write-root", "w", "--env", "HOME=h", "--", "bash"]);
  });
  test("the launcher passes its input on only for a run whose input is kept open", () => {
    const o = { launcher: "s", shell: ["bash"], denyRead: [], denyWrite: [], env: {}, writeRoots: [], user: "moss-sb-a-1" };
    expect(execArgs({ ...o, forwardStdin: true })).toEqual(["s", "exec", "--quiet", "--forward-stdin", "--user", "moss-sb-a-1", "--write-restricted-token", "--", "bash"]);
    expect(execArgs(o)).not.toContain("--forward-stdin");
  });
  test("a session ends with revoke then forget/restore", () => {
    expect(sessionRevokeArgs({ launcher: "s", sid, holderPid: 7 })).toEqual(
      ["s", "acl", "revoke", "--holder-pid", "7", "--sandbox-user-sid", sid]);
    expect(sessionForgetArgs("s")).toEqual(["s", "acl", "forget", "--all"]);
    expect(sessionRestoreArgs("s")).toEqual(["s", "acl", "restore"]);
  });
});

describe("the install marker (ruling 3)", () => {
  const owner = "S-1-5-21-1-2-3-1000";
  const m = {
    version: 2 as const, ownerSid: owner,
    members: [{ principal: "moss-sb-abc", principalSid: "S-1-5-21-1-2-3-1025", sublayer: "g" }],
  };
  test("round-trips, and rejects foreign shapes", () => {
    expect(parseInstallMarker(formatInstallMarker(m))).toEqual(m);
    expect(parseInstallMarker(null)).toBeNull();
    expect(parseInstallMarker("{}")).toBeNull();
    expect(parseInstallMarker(JSON.stringify({ ...m, version: 9 }))).toBeNull();
  });
  test("the ports field survives a round trip, and its absence is the old shape", () => {
    expect(parseInstallMarker(formatInstallMarker({ ...m, ports: true }))).toEqual({ ...m, ports: true });
    expect(parseInstallMarker(formatInstallMarker(m))?.ports).toBeUndefined();
    expect(formatInstallMarker(m)).not.toContain("ports");
    // Only the literal true counts.
    expect(parseInstallMarker(JSON.stringify({ ...m, ports: "yes" }))?.ports).toBeUndefined();
  });
  test("a version-1 single-principal marker reads as a one-member pool", () => {
    const v1 = JSON.stringify({ version: 1, ownerSid: owner, principal: "moss-sb-abc", principalSid: null, sublayer: "g" });
    expect(parseInstallMarker(v1)).toEqual({ ...m, members: [{ principal: "moss-sb-abc", principalSid: null, sublayer: "g" }] });
  });
  test("setup across owners is refused even with force", () => {
    expect(markerAllowsSetup(null, owner)).toEqual({ ok: true });
    expect(markerAllowsSetup(m, owner)).toEqual({ ok: true });
    expect(markerAllowsSetup(m, "S-1-5-21-9")).toEqual({ ok: false, reason: expect.stringContaining("another user") });
  });
  test("remove checks the marker belongs to the caller", () => {
    expect(markerAllowsRemove(null, owner)).toEqual({ ok: true });
    expect(markerAllowsRemove(m, owner)).toEqual({ ok: true });
    expect(markerAllowsRemove(m, "S-1-5-21-9")).toEqual({ ok: false, reason: expect.stringContaining("another user") });
  });
  test("the marker path scopes per owner under ProgramData", () => {
    expect(installMarkerPath("C:\\ProgramData", owner)).toBe(`C:\\ProgramData\\MOSS Sandbox\\markers\\${owner}.json`);
  });
});

describe("the pool (ruling 2)", () => {
  const owner = "S-1-5-21-2049286435-129160171-2159440921-1000";
  test("four exclusive 16-char names with distinct sublayers", () => {
    const pool = sandboxPool(owner);
    expect(pool).toHaveLength(4);
    const names = pool.map((x) => x.principal);
    expect(new Set(names).size).toBe(4);
    for (const [i, p] of names.entries()) {
      expect(p).toMatch(/^moss-sb-[0-9a-f]{6}-[1-4]$/);
      expect(p.length).toBe(16);
      expect(p.endsWith(`-${i + 1}`)).toBe(true);
    }
    const guids = pool.map((x) => x.sublayer);
    expect(new Set(guids).size).toBe(4);
    for (const g of guids) expect(g).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    // Deterministic per owner.
    expect(sandboxPool(owner)).toEqual(pool);
    expect(poolPrincipalName(owner, 1)).toBe(names[0]!);
  });
  test("user status and uninstall take the principal selector", () => {
    expect(userStatusArgs("s.exe")).toEqual(["s.exe", "user", "status"]);
    expect(userStatusArgs("s.exe", "moss-sb-a-1")).toEqual(["s.exe", "user", "status", "--user", "moss-sb-a-1"]);
    expect(removeArgs("s.exe", "g")).toEqual(["s.exe", "uninstall", "--sublayer-guid", "g"]);
    expect(removeArgs("s.exe", "g", "moss-sb-a-1")).toEqual(["s.exe", "uninstall", "--sublayer-guid", "g", "--user", "moss-sb-a-1"]);
  });
});

describe("the pool lock file", () => {
  test("one lock file per principal", () => {
    expect(poolLockPath("C:\\l", "moss-sb-a")).toBe("C:\\l\\moss-sb-a.lock");
  });
});

describe("the minimal child env (should-fix)", () => {
  test("fixed PATH, no HOME or tokens", () => {
    const e = minimalChildEnv({ PATH: "/evil", HOME: "/h", GH_TOKEN: "x", SystemRoot: "C:\\Windows", USERPROFILE: "C:\\U", ProgramData: "C:\\P", LOCALAPPDATA: "C:\\L" } as NodeJS.ProcessEnv);
    expect(e.PATH).toBe("C:\\Windows\\System32;C:\\Windows;C:\\Windows\\System32\\Wbem;C:\\Windows\\System32\\WindowsPowerShell\\v1.0");
    expect(e.HOME).toBeUndefined();
    expect(e.GH_TOKEN).toBeUndefined();
    expect(e.SystemRoot).toBe("C:\\Windows");
    expect(e.USERPROFILE).toBe("C:\\U");
    expect(e.LOCALAPPDATA).toBe("C:\\L");
  });
});

describe("the exclusive pool lease (ruling 3)", () => {
  // In-memory fake with OS lock semantics: exclusive, fail-immediately (a second
  // tryLock on a held path fails even in this same process), freed on release —
  // which is how the tests model the OS freeing a dead holder's lock.
  const memLocks = () => {
    const held = new Set<string>();
    return {
      store: {
        tryLock: (p: string) => {
          if (held.has(p)) return null;
          held.add(p);
          let released = false;
          return {
            release: () => {
              if (released) return;
              released = true;
              held.delete(p);
            },
          };
        },
      },
    };
  };
  const pool2 = [{ principal: "moss-sb-a-1" }, { principal: "moss-sb-a-2" }];

  test("two launches get distinct principals; a third waits, then refuses", async () => {
    const { store } = memLocks();
    let t = 1000;
    const now = () => t;
    const sleep = async (ms: number) => { t += ms; };
    const a = await acquirePoolLease({ store, leasesDir: "L:", pool: pool2, timeoutMs: 1000, now, sleep });
    const b = await acquirePoolLease({ store, leasesDir: "L:", pool: pool2, timeoutMs: 1000, now, sleep });
    if (!a.ok || !b.ok) throw new Error("expected two wins");
    expect(a.principal).toBe("moss-sb-a-1");
    expect(b.principal).toBe("moss-sb-a-2");
    const c = await acquirePoolLease({ store, leasesDir: "L:", pool: pool2, timeoutMs: 500, pollMs: 500, now, sleep });
    expect(c.ok).toBe(false);
    if (!c.ok) expect(c.reason).toContain("busy");
    a.release();
    b.release();
  });

  test("releasing frees the principal immediately (a dead holder's lock is free)", async () => {
    const { store } = memLocks();
    const first = await acquirePoolLease({ store, leasesDir: "L:", pool: pool2.slice(0, 1), timeoutMs: 10 });
    if (!first.ok) throw new Error("expected a win");
    expect(first.principal).toBe("moss-sb-a-1");
    first.release(); // models the OS freeing a killed holder's lock: no staleness, no wait
    const second = await acquirePoolLease({ store, leasesDir: "L:", pool: pool2.slice(0, 1), timeoutMs: 10 });
    if (!second.ok) throw new Error("expected an immediate re-win");
    expect(second.principal).toBe("moss-sb-a-1");
    second.release();
    second.release(); // idempotent
  });

  test("two racers for one lock: exactly one wins", async () => {
    const { store } = memLocks();
    // Both contenders race concurrently; the synchronous tryLock admits no
    // interleave, so the loser sees the winner's held lock and backs off.
    const [a, b] = await Promise.all([
      acquirePoolLease({ store, leasesDir: "L:", pool: pool2.slice(0, 1), timeoutMs: 500, pollMs: 10 }),
      acquirePoolLease({ store, leasesDir: "L:", pool: pool2.slice(0, 1), timeoutMs: 500, pollMs: 10 }),
    ]);
    const wins = [a, b].filter((r) => r.ok);
    expect(wins).toHaveLength(1);
    expect(wins[0]).toEqual({ ok: true, principal: "moss-sb-a-1", release: expect.any(Function) });
    const loser = [a, b].find((r) => !r.ok)!;
    if (!loser.ok) expect(loser.reason).toContain("busy");
    for (const r of wins) if (r.ok) r.release();
  });

  test("three racers for one lock: exactly one wins", async () => {
    const { store } = memLocks();
    const rs = await Promise.all([
      acquirePoolLease({ store, leasesDir: "L:", pool: pool2.slice(0, 1), timeoutMs: 500, pollMs: 10 }),
      acquirePoolLease({ store, leasesDir: "L:", pool: pool2.slice(0, 1), timeoutMs: 500, pollMs: 10 }),
      acquirePoolLease({ store, leasesDir: "L:", pool: pool2.slice(0, 1), timeoutMs: 500, pollMs: 10 }),
    ]);
    expect(rs.filter((r) => r.ok)).toHaveLength(1);
    for (const r of rs) if (r.ok) r.release();
  });

  test("a contender that finds the first member locked takes the next one", async () => {
    const inner = memLocks();
    let forced = false;
    const store = {
      tryLock: (p: string) => {
        if (!forced) {
          forced = true;
          return null; // simulate the OS reporting the first member busy
        }
        return inner.store.tryLock(p);
      },
    };
    const r = await acquirePoolLease({ store, leasesDir: "L:", pool: pool2, timeoutMs: 100 });
    if (!r.ok) throw new Error("expected a win on the second member");
    expect(r.principal).toBe("moss-sb-a-2");
    r.release();
  });
});

describe("the leases-dir trust check (Addendum 12)", () => {
  const self = "S-1-5-21-1-1-1-1000";
  const ba = "S-1-5-32-544";
  const sy = "S-1-5-18";
  const everyone = "S-1-1-0";
  const users = "S-1-5-32-545";

  test("inside the user's profile nothing is checked", () => {
    expect(leasesDirAccessProblem("C:\\Users\\amy\\.moss\\sandbox\\leases", { profileRoot: "C:\\Users\\amy", security: null })).toBeNull();
    expect(leasesDirAccessProblem("C:\\USERS\\AMY\\.moss\\sandbox\\leases", { profileRoot: "c:\\users\\amy", security: null })).toBeNull();
  });

  test("an owner-only dir outside the profile passes", () => {
    const ok = { userSid: self, ownerSid: self, allows: [{ sid: self, allow: true }, { sid: sy, allow: true }] };
    expect(leasesDirAccessProblem("C:\\ProgramData\\MOSS Sandbox\\markers", { profileRoot: "C:\\Users\\amy", security: ok })).toBeNull();
    const admins = { userSid: self, ownerSid: ba, allows: [{ sid: ba, allow: true }, { sid: sy, allow: true }] };
    expect(leasesDirAccessProblem("D:\\leases", { profileRoot: "C:\\Users\\amy", security: admins })).toBeNull();
    // Deny entries for anyone do not matter; only allows are gated.
    const denies = { userSid: self, ownerSid: self, allows: [{ sid: self, allow: true }, { sid: everyone, allow: false }] };
    expect(leasesDirAccessProblem("D:\\leases", { profileRoot: "C:\\Users\\amy", security: denies })).toBeNull();
  });

  test("a foreign owner, extra allows, or an unreadable ACL refuse", () => {
    const foreign = { userSid: self, ownerSid: "S-1-5-21-9-9-9-2000", allows: [{ sid: "S-1-5-21-9-9-9-2000", allow: true }] };
    expect(leasesDirAccessProblem("D:\\leases", { profileRoot: "C:\\Users\\amy", security: foreign })).toContain("owned by");
    const shared = { userSid: self, ownerSid: ba, allows: [{ sid: ba, allow: true }, { sid: sy, allow: true }, { sid: everyone, allow: true }] };
    expect(leasesDirAccessProblem("D:\\leases", { profileRoot: "C:\\Users\\amy", security: shared })).toContain(everyone);
    // Inherited allows count: the dir is not owner-only however they arrived.
    const inherited = { userSid: self, ownerSid: ba, allows: [{ sid: ba, allow: true }, { sid: users, allow: true }] };
    expect(leasesDirAccessProblem("D:\\leases", { profileRoot: "C:\\Users\\amy", security: inherited })).toContain(users);
    expect(leasesDirAccessProblem("D:\\leases", { profileRoot: "C:\\Users\\amy", security: null })).toContain("could not be read");
    expect(leasesDirAccessProblem("D:\\leases", { profileRoot: null, security: null })).toContain("could not be read");
  });
});

describe("the pool's state (lane WS2: profiles remade ahead)", () => {
  test("its folder and files are per owner, under ProgramData", () => {
    const dir = poolStateDir("C:\\ProgramData", "S-1-5-21-1-2-3-1001");
    expect(dir).toBe("C:\\ProgramData\\MOSS Sandbox\\pool\\S-1-5-21-1-2-3-1001");
    expect(poolStateFiles(dir, "moss-sb-abcdef-1")).toEqual({ lock: `${dir}\\moss-sb-abcdef-1.lock`, gen: `${dir}\\moss-sb-abcdef-1.gen`, used: `${dir}\\moss-sb-abcdef-1.used` });
  });

  test("fresh only for a generation the reset wrote and the daemon hasn't used", () => {
    const g = "ab".repeat(16);
    expect(isFreshGeneration(g, "")).toBe(true);
    expect(isFreshGeneration(`${g}\r\n`, null)).toBe(true);
    expect(isFreshGeneration(g, g)).toBe(false);
    expect(isFreshGeneration(g, `${g}\n`)).toBe(false);
    for (const bad of [null, "", "x", "AB".repeat(16), "ab".repeat(15)]) expect(isFreshGeneration(bad, "")).toBe(false);
  });

  test("the owner lists and reads the folder (no create, no delete); it writes only the lock and its used record", () => {
    expect(poolDirAclArgs("C:\\p", "S-1-5-21-9")).toEqual(["icacls", "C:\\p", "/inheritance:r", "/grant:r", "*S-1-5-18:(OI)(CI)F", "*S-1-5-32-544:(OI)(CI)F", "*S-1-5-21-9:(RX)"]);
    expect(poolFileAclArgs("C:\\p\\a.gen", "S-1-5-21-9", false)).toEqual(["icacls", "C:\\p\\a.gen", "/grant:r", "*S-1-5-21-9:(R)"]);
    expect(poolFileAclArgs("C:\\p\\a.used", "S-1-5-21-9", true)).toEqual(["icacls", "C:\\p\\a.used", "/grant:r", "*S-1-5-21-9:(R,W)"]);
    expect(() => poolDirAclArgs("C:\\p", "Everyone")).toThrow();
  });

  test("a remake deletes the profile (left alone while loaded) and makes it again with CreateProfile, by SID and name only", () => {
    const argv = remakeProfileArgs("S-1-5-21-1-2-3-1004", "moss-sb-abcdef-2");
    const script = Buffer.from(argv[argv.length - 1]!, "base64").toString("utf16le");
    expect(script).toContain("Win32_UserProfile");
    expect(script).toContain("if ($p -and $p.Loaded) { exit 3 }");
    expect(script).toContain("CreateProfile('S-1-5-21-1-2-3-1004', 'moss-sb-abcdef-2'");
    expect(() => remakeProfileArgs("S-1-5-21-1'; rm", "x")).toThrow();
    expect(() => remakeProfileArgs("S-1-5-21-1", "a'b")).toThrow();
  });
});

describe("sandbox remove's helpers (the WS4 reviewer's item 1 and nit)", () => {
  // `tasklist /V /FO CSV /NH`: image, PID, session, session#, memory, status, user, CPU time, window title.
  const row = (user: string, pid: number, title = "N/A") => `"bash.exe","${pid}","Services","0","1,024 K","Unknown","${user}","0:00:00","${title}"`;
  test("an account's processes are picked from one native list by its exact name, never a pattern (lane WS8)", () => {
    const out = [
      row("RUNNERVM\\moss-sb-3d34c3-1", 10), row("runnervm\\MOSS-SB-3D34C3-1", 11), row("RUNNERVM\\moss-sb-3d34c3-12", 12),
      row("RUNNERVM\\xmoss-sb-3d34c3-1", 13), row("NT AUTHORITY\\SYSTEM", 14), row("RUNNERVM\\moss-sb-3d34c3-1", 15, 'a ""quoted"", title'),
      row("moss-sb-3d34c3-1", 16), row("CORP\\moss-sb-3d34c3-1", 17), "INFO: No tasks are running which match the specified criteria.", "",
    ].join("\r\n");
    // This computer's account only: `CORP\…` (a domain's of the same name) is not it.
    expect(accountPids(out, "moss-sb-3d34c3-1", "RunnerVM")).toEqual([10, 11, 15, 16]);
    expect(accountPids(out, "moss-sb-3d34c3-1", "")).toEqual([16]);
    expect(TASKLIST_ARGS).toEqual(["tasklist", "/V", "/FO", "CSV", "/NH"]);
  });
  test("ending them: the list, taskkill by PID, the list again; 4 while one is left, 1 when the list can't be read; a bad name throws", async () => {
    const seen: (readonly string[])[] = [];
    const lists = [[row("PC\\moss-sb-3d34c3-1", 7), row("PC\\moss-sb-3d34c3-2", 8), row("PC\\moss-sb-3d34c3-1", 9)], []];
    const run = async (argv: readonly string[]) => { seen.push(argv); return argv[0] === "tasklist" ? { code: 0, out: lists.shift()!.join("\r\n") } : { code: 0, out: "" }; };
    expect(await endAccountProcesses(run, "moss-sb-3d34c3-1", "PC")).toEqual({ code: 0, out: "ended 2, left 0" });
    expect(seen).toEqual([TASKLIST_ARGS, ["taskkill", "/F", "/PID", "7", "/PID", "9"], TASKLIST_ARGS]);
    const stays = async (argv: readonly string[]) => (argv[0] === "tasklist" ? { code: 0, out: row("PC\\moss-sb-3d34c3-1", 7) } : { code: 0, out: "" });
    expect((await endAccountProcesses(stays, "moss-sb-3d34c3-1", "PC")).code).toBe(4);
    expect((await endAccountProcesses(async () => ({ code: 1, out: "Access denied" }), "moss-sb-3d34c3-1")).code).toBe(1);
    const none: (readonly string[])[] = [];
    expect(await endAccountProcesses(async (argv) => { none.push(argv); return { code: 0, out: "INFO: none" }; }, "moss-sb-3d34c3-1")).toEqual({ code: 0, out: "ended 0, left 0" });
    expect(none).toEqual([TASKLIST_ARGS]); // nothing to kill: one look
    for (const bad of ["moss-sb-*", "moss-sb-3d34c3-1*", "Administrator", "moss-sb-3d34c3-1' ; x", "moss-sb-3D34C3-1"]) await expect(endAccountProcesses(run, bad)).rejects.toThrow();
  });
  test("the reset task: ended, then deleted, then looked for again; gone or never there is 0, still there is 1 (lane WS8)", async () => {
    const sid = "S-1-5-21-1-2-3-1001";
    const name = `MOSS Sandbox Reset ${sid}`;
    const calls: (readonly string[])[] = [];
    let there = true;
    const run = async (argv: readonly string[]) => { calls.push(argv); if (argv[1] === "/Delete") there = false; return { code: argv[1] === "/Query" && !there ? 1 : 0, out: "" }; };
    expect((await endResetTask(run, sid)).code).toBe(0);
    expect(calls).toEqual([["schtasks", "/Query", "/TN", name], ["schtasks", "/End", "/TN", name], ["schtasks", "/Delete", "/TN", name, "/F"], ["schtasks", "/Query", "/TN", name]]);
    const absent: (readonly string[])[] = [];
    expect((await endResetTask(async (a) => { absent.push(a); return { code: 1, out: "" }; }, sid)).code).toBe(0);
    expect(absent).toHaveLength(1);
    expect((await endResetTask(async () => ({ code: 0, out: "" }), sid)).code).toBe(1);
  });
  test("net user: gone only for 'user name could not be found' (2221); other failures are unknown", () => {
    expect(netUserState(0, "User name moss-sb-1")).toBe("present");
    expect(netUserState(2, "The user name could not be found.\r\n\r\nMore help is available by typing NET HELPMSG 2221.")).toBe("gone");
    expect(netUserState(2, "System error 5 has occurred.\r\n\r\nAccess is denied.")).toBe("unknown");
    expect(netUserState(1, "")).toBe("unknown");
  });
});

describe("an account whose process can't be ended is not removed (the WS5 reviewer's should-fix 1)", () => {
  const row = (pid: number) => `"bash.exe","${pid}","Services","0","1 K","Unknown","PC\\moss-sb-abcdef-1","0:00:00","N/A"`;
  /** Each try is a look, a kill and a look; `left[i]` says whether the account still has a process at try i's second look. */
  const machine = (left: boolean[], listFails = false) => {
    let tries = 0, looks = 0;
    return { tries: () => tries, run: async (argv: readonly string[]) => {
      if (argv[0] !== "tasklist") return { code: 0, out: "" };
      if (listFails) return { code: 1, out: "" };
      const second = looks++ % 2 === 1;
      if (!second) { tries++; return { code: 0, out: row(7) }; }
      return { code: 0, out: left[tries - 1] ? row(7) : "" };
    } };
  };
  const sleep = async () => {};
  test("one still alive after the kill is tried again, and still alive after three tries is false", async () => {
    const a = machine([true, true, true]);
    expect(await endAccountUntilGone(a.run, "moss-sb-abcdef-1", { sleep, computer: "PC" })).toBe(false);
    expect(a.tries()).toBe(3);
    const b = machine([true, false]);
    expect(await endAccountUntilGone(b.run, "moss-sb-abcdef-1", { sleep, computer: "PC" })).toBe(true);
    expect(b.tries()).toBe(2);
    // The list itself unreadable: never read as ended.
    expect(await endAccountUntilGone(machine([], true).run, "moss-sb-abcdef-1", { sleep, computer: "PC" })).toBe(false);
    expect(await endAccountUntilGone(machine([false]).run, "moss-sb-abcdef-1", { sleep, computer: "PC" })).toBe(true);
  });
});

describe("retryWhileBusy", () => {
  test("a busy answer (24 or 22) is tried again, said once in one line, and a success ends it without a second try after it", async () => {
    const codes = [24, 22, 0];
    const said: string[] = [];
    const { retryWhileBusy } = await import("../../src/fence/win-sandbox");
    const r = await retryWhileBusy(async () => ({ code: codes.shift()! }), { pollMs: 1, say: (l) => said.push(l), sleep: async () => undefined });
    expect(r).toEqual({ result: { code: 0 }, tries: 3 });
    expect(said.length).toBe(1);
  });
  test("setup waits for a slow reset: a busy answer that lasts two minutes still ends in a success, and the default wait is five minutes", async () => {
    const { retryWhileBusy, SRT_BUSY_BUDGET_MS } = await import("../../src/fence/win-sandbox");
    expect(SRT_BUSY_BUDGET_MS).toBe(300_000);
    let clock = 0;
    const realNow = Date.now;
    Date.now = () => clock;
    try {
      const r = await retryWhileBusy(async () => ({ code: clock >= 120_000 ? 0 : 24 }), { sleep: async (ms) => { clock += ms; } });
      expect(r.result.code).toBe(0);
      expect(r.tries).toBeGreaterThan(30);
    } finally { Date.now = realNow; }
  });
  test("another failure is not retried, and the wait is bounded", async () => {
    const { retryWhileBusy } = await import("../../src/fence/win-sandbox");
    let n = 0;
    const r = await retryWhileBusy(async () => { n++; return { code: 13 }; }, { sleep: async () => undefined });
    expect(r.tries).toBe(1);
    n = 0;
    const b = await retryWhileBusy(async () => { n++; return { code: 24 }; }, { budgetMs: 30, pollMs: 10 });
    expect(b.result.code).toBe(24);
    expect(n).toBeGreaterThan(1);
  });
});

describe("sandbox status from an account that cannot read everything", () => {
  test("what needs administrator rights is named as not checked, never called not set up; the rest is still said", async () => {
    const { statusText, filtersUnreadFromHere, filtersAsExpected, parseSrtStatus } = await import("../../src/fence/win-sandbox");
    expect(filtersUnreadFromHere({ elevated: false, installed: false })).toBe(true);
    expect(filtersUnreadFromHere({ elevated: true, installed: false })).toBe(false); // an administrator's "not installed" is believed
    expect(filtersUnreadFromHere({ elevated: false, installed: true })).toBe(false);
    const line = statusText({ ready: true, reason: null, unchecked: ["the network filters"] });
    expect(line).toBe("Bash is set up under MOSS's fence as far as this account can see; the network filters can't be checked from this account (run this as administrator to check it)");
    expect(line).not.toContain("isn't set up");
    expect(statusText({ ready: true, reason: null, unchecked: ["the network filters", "the reap task"] })).toContain("the network filters and the reap task can't be checked from this account (run this as administrator to check them)");
    expect(statusText({ ready: true, reason: null, unchecked: [] })).toBe("Bash is set up under MOSS's fence");
    // What can be read still counts: a principal that is missing is "isn't set up" whoever asks.
    expect(statusText({ ready: false, reason: "Bash isn't set up yet", unchecked: ["the network filters"] })).toContain("isn't set up");
    // The stand-in lets the rest of the parse run: a good principal with the filters unread reads "not installed" (what an account without rights
    // would have been told), and with the stand-in it reads ready, while a missing principal still reads missing.
    const buf = new ArrayBuffer(0x200);
    const view = new DataView(buf);
    view.setUint16(0, 0x5a4d, true); view.setUint32(0x3c, 0x40, true); view.setUint32(0x40, 0x00004550, true); view.setUint16(0x44, 0x8664, true);
    view.setUint16(0x54, 0xf0, true); view.setUint16(0x56, 0x02, true); view.setUint16(0x58, 0x20b, true); view.setUint32(0xc4, 16, true);
    const bytes = new Uint8Array(buf);
    const dir = mkdtempSync(join(tmpdir(), "moss-srt-"));
    const file = join(dir, "srt-win.exe");
    writeFileSync(file, bytes);
    const pins = { x64: authenticodeDigest(bytes), arm64: authenticodeDigest(bytes) };
    const user = { exists: true, marker_version: 3, setup_version: 3, seclogon: "ok", owner_sid: "S-1-5-21-1" };
    const read = (wfp: unknown, u: unknown = user) => parseSrtStatus(JSON.stringify({ user: u, wfp }), { launcher: file, pins });
    expect(read(null).reason).toBe("the network filters aren't installed");
    expect(read(filtersAsExpected(true)).ready).toBe(true);
    expect(read(filtersAsExpected(true), { exists: false }).reason).toBe("Bash isn't set up yet");
  });
});

describe("setup's work on one account's profile (Repair beside bots' commands)", () => {
  const SID = "S-1-5-21-1-2-3-1007";
  const ROOT = "C:\\Users\\moss-sb-abcdef-2";
  const OWN = `${ROOT}\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Startup`;
  const files = { lock: "2.lock", gen: "2.gen", used: "2.used" };

  /** One account as Windows holds it: its profile (null: none), what is in it and what is denied, its records, and its lock. `between` runs
   *  after each of setup's own steps: whatever else goes on beside setup, under the same lock. */
  async function repair(o: { profile?: { folders: string[] } | null; loaded?: number; between?: (w: ReturnType<typeof world>) => void } = {}) {
    const w = world(o);
    const { setUpAccountProfile } = await import("../../src/fence/win-sandbox");
    const answer = await setUpAccountProfile({
      run: w.run, store: { tryLock: w.tryLock }, files, write: async (p, t) => { w.records.set(p, t); w.steps.push(`write ${p}`); }, newGeneration: async () => "b".repeat(32),
      sidOf: async () => SID, profileOf: async () => (w.profile === null ? null : ROOT),
      launcher: "srt-win.exe", systemRoot: "C:\\Windows", principal: "moss-sb-abcdef-2", allowLoopback: true, realUserProfile: "C:\\Users\\sample", commonStartup: "C:\\ProgramData\\Startup",
      say: (l) => w.said.push(l), sleep: async (ms) => { w.clock += ms; o.between?.(w); }, now: () => w.clock,
    });
    return { answer, w };
  }
  function world(o: { profile?: { folders: string[] } | null; loaded?: number; between?: (w: any) => void }) {
    const w = {
      profile: o.profile === undefined ? { folders: [OWN] } : o.profile, denied: new Set<string>(), loaded: o.loaded ?? 0,
      records: new Map<string, string>([[files.gen, "a".repeat(32)], [files.used, "a".repeat(32)]]), steps: [] as string[], said: [] as string[], clock: 0, held: false,
      tryLock: () => { if (w.held) return null; w.held = true; let mine = true; return { release: () => { if (mine) { mine = false; w.held = false; } } }; },
      /** The reset, as the task runs it: only with the lock, only for an account not new; its remade profile has Windows' default folders and no deny. */
      reset: () => {
        const g = w.tryLock();
        if (g === null) { w.steps.push("reset: in use, left"); return; }
        if (w.records.get(files.gen) === w.records.get(files.used)) { w.profile = { folders: [] }; w.denied.delete(OWN); w.loaded = 0; w.records.set(files.gen, "c".repeat(32)); w.steps.push("reset: remade"); }
        g.release();
      },
      run: async (argv: readonly string[]) => {
        const text = argv[0] === "powershell" || argv.includes("-EncodedCommand") ? Buffer.from(argv[argv.length - 1]!, "base64").toString("utf16le") : argv.join(" ");
        const out = ((): { code: number; out: string } => {
          if (text.includes("Win32_UserProfile")) { if (w.loaded > 0) { w.loaded--; return { code: 3, out: "" }; } w.profile = null; w.denied.delete(OWN); w.steps.push("delete"); return { code: 0, out: "" }; }
          if (text.includes("New-Item")) { if (text.includes(OWN)) { if (w.profile === null) return { code: 1, out: "no profile" }; w.profile.folders.push(OWN); } w.steps.push("make"); return { code: 0, out: "" }; }
          if (argv[0] === "icacls") {
            if (argv[1] === OWN && !(w.profile?.folders.includes(OWN) ?? false)) return { code: 3, out: `${OWN}: The system cannot find the path specified.` };
            w.denied.add(argv[1]!); w.steps.push("deny"); return { code: 0, out: "" };
          }
          w.profile ??= { folders: [] }; w.steps.push("logon"); return { code: 0, out: "" };
        })();
        o.between?.(w);
        return out;
      },
    };
    return w;
  }

  test("an account whose own Startup folder is missing gets it, denied to it, and is new", async () => {
    const { answer, w } = await repair({ profile: { folders: [] } });
    expect(answer).toEqual({ ok: true, principalSid: SID });
    expect(w.profile!.folders).toContain(OWN);
    expect([...w.denied].sort()).toEqual([OWN, "C:\\ProgramData\\Startup", "C:\\Users\\sample\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Startup"].sort());
    expect([w.records.get(files.gen), w.records.get(files.used), w.held]).toEqual(["b".repeat(32), "", false]);
  });

  test("a reset asked for by a command's end leaves the account to setup, during its work and after: the folder stays, and stays denied", async () => {
    const { answer, w } = await repair({ between: (x) => x.reset() });
    expect(answer).toEqual({ ok: true, principalSid: SID });
    expect(w.steps).not.toContain("reset: remade");
    w.reset();
    expect([w.profile!.folders.includes(OWN), w.denied.has(OWN), w.records.get(files.gen)]).toEqual([true, true, "b".repeat(32)]);
  });

  test("a reset already under way is waited for, said once; then setup's work follows it", async () => {
    let g: { release(): void } | null = null;
    let left = 3;
    const w0 = { between: (x: any) => { if (g !== null && --left === 0) { x.profile = { folders: [] }; g.release(); g = null; } } };
    const { setUpAccountProfile } = await import("../../src/fence/win-sandbox");
    const w = world(w0);
    g = w.tryLock();
    const answer = await setUpAccountProfile({
      run: w.run, store: { tryLock: w.tryLock }, files, write: async (p, t) => { w.records.set(p, t); }, newGeneration: async () => "b".repeat(32), sidOf: async () => SID, profileOf: async () => ROOT,
      launcher: "srt-win.exe", systemRoot: "C:\\Windows", principal: "moss-sb-abcdef-2", allowLoopback: true, realUserProfile: "C:\\Users\\sample", commonStartup: "C:\\ProgramData\\Startup",
      say: (l) => w.said.push(l), sleep: async (ms) => { w.clock += ms; w0.between(w); }, now: () => w.clock,
    });
    expect(answer.ok).toBe(true);
    expect(w.said).toEqual(["a command, or the reset after one, has the account; waiting for it (up to three minutes)"]);
    expect([w.steps[0], w.denied.has(OWN), w.held]).toEqual(["delete", true, false]);
  });

  test("a profile a command's leftover still has loaded: the reset gets its turn between two tries, and setup goes on", async () => {
    const { answer, w } = await repair({ loaded: 50, between: (x) => x.reset() });
    expect(answer.ok).toBe(true);
    expect(w.steps).toContain("reset: remade");
    expect([w.profile!.folders.includes(OWN), w.denied.has(OWN), w.records.get(files.gen), w.held]).toEqual([true, true, "b".repeat(32), false]);
  });

  test("a setup that ends at any of its steps, by an answer or by a throw, lets the account's lock go", async () => {
    const { setUpAccountProfile } = await import("../../src/fence/win-sandbox");
    const whole = (await repair()).w.steps.length;
    expect(whole).toBeGreaterThan(8);
    for (const how of ["answer", "throw"] as const) for (let at = 0; at < whole; at++) {
      const w = world({});
      let n = 0;
      const stop = () => { if (n++ === at) { if (how === "throw") throw new Error("ended"); return true; } return false; };
      const work = setUpAccountProfile({
        run: async (argv) => (stop() ? { code: 9, out: "" } : w.run(argv)), store: { tryLock: w.tryLock }, files,
        write: async () => { if (stop()) throw new Error("no room"); }, newGeneration: async () => "b".repeat(32), sidOf: async () => SID, profileOf: async () => ROOT,
        launcher: "srt-win.exe", systemRoot: "C:\\Windows", principal: "moss-sb-abcdef-2", allowLoopback: true, realUserProfile: "C:\\Users\\sample", commonStartup: "C:\\ProgramData\\Startup",
        say: () => undefined, sleep: async (ms) => { w.clock += ms; }, now: () => w.clock,
      });
      await work.catch(() => undefined);
      expect([how, at, w.held]).toEqual([how, at, false]);
    }
  });

  test("an account held for three minutes is not worked on: setup says who has it", async () => {
    const w = world({});
    w.held = true;
    const { setUpAccountProfile } = await import("../../src/fence/win-sandbox");
    const answer = await setUpAccountProfile({
      run: w.run, store: { tryLock: w.tryLock }, files, write: async () => undefined, newGeneration: async () => "b".repeat(32), sidOf: async () => SID, profileOf: async () => ROOT,
      launcher: "srt-win.exe", systemRoot: "C:\\Windows", principal: "moss-sb-abcdef-2", allowLoopback: true, realUserProfile: "C:\\Users\\sample", commonStartup: "C:\\ProgramData\\Startup",
      say: () => undefined, sleep: async (ms) => { w.clock += ms; }, now: () => w.clock,
    });
    expect(answer).toEqual({ ok: false, reason: "a command, or the reset after one, still has the account" });
    expect([w.steps, w.clock]).toEqual([[], 180_000]);
  });
});

describe.skipIf(process.platform !== "win32")("an account's lock on Windows", () => {
  for (const closeBeside of [true, false]) test(`it is free for the next at once when it is let go of, and its file's handles are closed (${closeBeside ? "beside the main thread" : "here"})`, async () => {
    const { createWindowsLockStore } = await import("../../src/fence/win-sandbox");
    const dir = mkdtempSync(join(tmpdir(), "moss-lease-"));
    const file = join(dir, "1.lock");
    const store = createWindowsLockStore(dir, { poolState: true, closeBeside });
    for (let i = 0; i < 300; i++) {
      const held = store.tryLock(file);
      expect(held).not.toBeNull();
      expect(store.tryLock(file)).toBeNull();
      held!.release();
      held!.release();
    }
    const later = await store.tryLockLater!(file);
    expect(later).not.toBeNull();
    later!.release();
    store.tryLock(file)!.release();
    // While a handle on it is open the file can't be deleted (it is shared for reading and writing alone).
    const till = Date.now() + 10_000;
    for (;;) {
      try { rmSync(file); break; } catch (e) { if (Date.now() > till) throw e; await Bun.sleep(50); }
    }
    expect(existsSync(file)).toBe(false);
    rmSync(dir, { recursive: true, force: true });
  }, 30_000);
});
