// This computer's live-folder mount as the Settings row reads it: each state the tracker can be driven to, and when WinFsp is asked for
// (only a CHANGE of the stored mode to by-folder, on Windows, with WinFsp absent: one prompt; never at a restart or for a default).
import { describe, expect, test } from "bun:test";
import { MountStatusTracker, type MountStatus, type MountStatusDeps } from "../../src/mount/mount-status";
import { installWinFspWithPrompt, winfspPromptArgv, winfspPromptScript, type WinFspSetup } from "../../src/mount/winfsp-setup";

/** The tracker's own deps but `mode`: here `mode` is the stored value to start from (the deps' is a function reading it live), and `sessions` the by-folder sessions. */
type Made = Omit<Partial<MountStatusDeps>, "mode" | "others"> & { mode?: string | undefined; sessions?: number; /** The other computers paired at the start (default one). */ peers?: number };

function make(o: Made = {}) {
  const emitted: MountStatus[] = [];
  const state = { mode: o.mode, sessions: o.sessions ?? 0, installed: false, others: o.peers ?? 1 };
  const { mode: _mode, sessions: _sessions, peers: _peers, ...deps } = o;
  const t = new MountStatusTracker({
    os: "macos", mode: () => state.mode, byFolderSessions: () => state.sessions, others: () => state.others,
    // Windows: a live folder can be had once WinFsp is there.
    support: () => (o.os === "windows" && !state.installed ? { none: "WinFsp isn't installed" } : { scope: "session" }),
    winfspInstalled: () => state.installed, emit: (s) => emitted.push(s), ...deps,
  });
  return { t, state, emitted };
}

describe("computers.mountStatus", () => {
  test("off: the mode is attached and no by-folder session needs it", () => {
    const { t } = make({ mode: "attached" });
    expect(t.get().status).toBe("off");
    // The sentence says nothing is mounted (the word), and names no live folder: attached sessions have none.
    expect(t.get().detail).not.toMatch(/live folder/i);
  });

  test("no stored mode is the default, attached: off, and on Windows nothing is asked at the start or when another environment is paired", async () => {
    expect(make({ mode: undefined }).t.get().status).toBe("off");
    const asked: string[] = [];
    const { t } = make({ os: "windows", mode: undefined, peers: 1, installWinFsp: async () => { asked.push("asked"); return { kind: "declined" }; } });
    await t.start();
    t.computersChanged();
    await Bun.sleep(5);
    expect(asked).toEqual([]);
    expect(t.get().status).toBe("off");
  });

  test("ready: by-folder (stored) where the front end can run; an attached pick with a by-folder session still using it is ready", () => {
    expect(make({ mode: "by-folder" }).t.get().status).toBe("ready");
    expect(make({ mode: "by-folder" }).t.get().status).toBe("ready");
    expect(make({ mode: "attached", sessions: 1 }).t.get().status).toBe("ready");
  });

  test("unsupported: the front end can't run (no FUSE on Linux), with the plain reason", () => {
    const { t } = make({ mode: "by-folder", os: "linux", support: () => ({ none: "this environment has no FUSE" }) });
    expect(t.get()).toEqual({ status: "unsupported", detail: "this environment has no FUSE" });
  });

  test("refresh tells the listener once per change, never twice for one state", () => {
    const { t, state, emitted } = make({ mode: "by-folder" });
    t.refresh();
    t.refresh();
    state.mode = "attached";
    t.refresh();
    expect(emitted.map((s) => s.status)).toEqual(["ready", "off"]);
  });
});

describe("Windows: WinFsp is asked for when by-folder is picked", () => {
  const win = (install: MountStatusDeps["installWinFsp"], extra: Made = {}) => make({ os: "windows", mode: "attached", ...(install === undefined ? {} : { installWinFsp: install }), ...extra });

  test("waiting-for-approval while the prompt is up, installing once it was answered yes, ready when installed", async () => {
    const seen: string[] = [];
    let approve!: () => void;
    let finish!: (r: WinFspSetup) => void;
    const { t, state, emitted } = win((ok) => new Promise<WinFspSetup>((res) => { approve = ok; finish = res; }));
    state.mode = "by-folder";
    t.settingsChanged();
    await Bun.sleep(5); // WinFsp's presence is read first (async, off the main thread), then the prompt
    seen.push(t.get().status);
    approve();
    seen.push(t.get().status);
    state.installed = true;
    finish({ kind: "installed", version: "2.0", restart: false });
    await Bun.sleep(5);
    seen.push(t.get().status);
    expect(seen).toEqual(["waiting-for-approval", "installing", "ready"]);
    expect(emitted.map((s) => s.status)).toContain("waiting-for-approval");
    expect(emitted.map((s) => s.status)).toContain("installing");
  });

  test("ready once installed (support follows it)", async () => {
    const { t, state } = win(async () => { return { kind: "installed", version: "2.0", restart: false }; });
    state.mode = "by-folder";
    state.installed = true;
    t.settingsChanged();
    await Bun.sleep(5);
    expect(t.get().status).toBe("ready");
  });

  test("declined: the person said no; by-folder still works by routing, and the sentence says so", async () => {
    const { t, state } = win(async () => ({ kind: "declined" }));
    state.mode = "by-folder";
    t.settingsChanged();
    await Bun.sleep(5);
    expect(t.get().status).toBe("declined");
    expect(t.get().detail).toContain("by-folder still works");
  });

  test("failed: the installer stopped, with the reason in plain words", async () => {
    const { t, state } = win(async () => ({ kind: "not-installed", why: "the installer exited 1603" }));
    state.mode = "by-folder";
    t.settingsChanged();
    await Bun.sleep(5);
    expect(t.get().status).toBe("failed");
    expect(t.get().detail).toContain("1603");
  });

  test("only a change to by-folder asks: not a restart with it already stored, not another setting, not a WinFsp that is already there", async () => {
    let asked = 0;
    const install = async (): Promise<WinFspSetup> => { asked++; return { kind: "declined" }; };
    const stored = win(install, { mode: "by-folder" });
    stored.t.settingsChanged(); // some other setting changed; the mode is still by-folder
    await Bun.sleep(5);
    expect(asked).toBe(0);
    const there = win(install, { mode: "attached" });
    there.state.installed = true;
    there.state.mode = "by-folder";
    there.t.settingsChanged();
    await Bun.sleep(5);
    expect(asked).toBe(0);
    const pick = win(install, { mode: "attached" });
    pick.state.mode = "by-folder";
    pick.t.settingsChanged();
    await Bun.sleep(5);
    expect(asked).toBe(1);
  });
});

describe("Windows: an attached session, with by-folder never chosen, shows no WinFsp prompt", () => {
  test("not at setup (the tracker is built and read), not at a session's start or end, not when other settings change, not when the stored default is by-folder", async () => {
    let asked = 0;
    for (const mode of ["by-folder", "attached"]) {
      const { t, state, emitted } = make({ os: "windows", mode, installWinFsp: async () => { asked++; return { kind: "declined" }; } });
      expect(t.get().status).toBe(mode === "attached" ? "off" : "unsupported");
      // A session starting and ending (the manager refreshes the row), and a setting other than the mode being written.
      state.sessions = 1;
      t.refresh();
      state.sessions = 0;
      t.refresh();
      t.settingsChanged();
      t.settingsChanged();
      await Bun.sleep(5);
      expect(emitted.map((s) => s.status)).not.toContain("waiting-for-approval");
      expect(t.get().status).not.toBe("waiting-for-approval");
    }
    expect(asked).toBe(0);
  });

  test("only the explicit pick of by-folder asks, once, and an attached pick afterwards asks nothing more", async () => {
    let asked = 0;
    const { t, state } = make({ os: "windows", mode: "attached", installWinFsp: async () => { asked++; return { kind: "declined" }; } });
    state.mode = "by-folder";
    t.settingsChanged();
    await Bun.sleep(5);
    state.mode = "attached";
    t.settingsChanged();
    await Bun.sleep(5);
    expect(asked).toBe(1);
  });
});

describe("installWinFspWithPrompt", () => {
  const pin = { version: "2.0.1", file: "winfsp.msi", sha256: new Bun.CryptoHasher("sha256").update("msi").digest("hex") };
  // The script the runner is handed: `-EncodedCommand` is its UTF-16LE base64.
  const decoded = (argv: readonly string[]): string => {
    const i = argv.indexOf("-EncodedCommand");
    expect(i).toBeGreaterThan(0);
    return Buffer.from(argv[i + 1]!, "base64").toString("utf16le");
  };
  const base = { pin, dir: "C:\\moss", exists: () => true, readFile: () => new TextEncoder().encode("msi"), installed: () => false };

  test("approved then installed: onApproved is told when the prompt was answered yes, and the pinned installer ran elevated", async () => {
    let installed = false;
    let told = 0;
    const r = await installWinFspWithPrompt({ ...base, installed: () => installed, runLines: async (argv, onLine) => {
      expect(decoded(argv)).toContain("-Verb RunAs");
      expect(decoded(argv)).toContain("winfsp.msi");
      onLine("STARTED");
      installed = true;
      onLine("EXIT:0");
      return { code: 0, out: "STARTED\nEXIT:0\n" };
    } }, () => { told++; });
    expect(r).toEqual({ kind: "installed", version: "2.0.1", restart: false });
    expect(told).toBe(1);
  });

  // What msiexec is handed: the single-quoted `-ArgumentList` literal of the script, as PowerShell reads it (`''` is one `'`).
  const msiexecLine = (script: string): string => {
    const m = /-ArgumentList '((?:[^']|'')*)' -Verb RunAs/.exec(script);
    expect(m).not.toBeNull();
    return m![1]!.replace(/''/g, "'");
  };

  test("the installer's path reaches msiexec as ONE quoted argument: a folder with a space", () => {
    const msi = "C:\\Users\\Jane Doe\\AppData\\Local\\Programs\\MOSS\\resources\\daemon\\winfsp-2.2.26323.msi";
    const script = winfspPromptScript(msi);
    expect(script).toContain(`-ArgumentList '/i "${msi}" /qn /norestart' -Verb RunAs`);
    expect(msiexecLine(script)).toBe(`/i "${msi}" /qn /norestart`);
    expect(decoded(winfspPromptArgv(msi))).toBe(script);
  });

  test("the installer's path reaches msiexec as ONE quoted argument: a folder with an apostrophe", () => {
    const msi = "C:\\Users\\Jane O'Neil\\AppData\\Local\\Programs\\MOSS\\resources\\daemon\\winfsp-2.2.26323.msi";
    const script = winfspPromptScript(msi);
    expect(script).toContain(`-ArgumentList '/i "C:\\Users\\Jane O''Neil\\AppData\\Local\\Programs\\MOSS\\resources\\daemon\\winfsp-2.2.26323.msi" /qn /norestart' -Verb RunAs`);
    expect(msiexecLine(script)).toBe(`/i "${msi}" /qn /norestart`);
  });

  test("the one door runs it: the path the engine hands the runner is that script, whatever the folder's name", async () => {
    let seen = "";
    await installWinFspWithPrompt({ ...base, dir: "C:\\Users\\Jane O'Neil\\moss core", runLines: async (argv) => { seen = decoded(argv); return { code: 0, out: "DECLINED\n" }; } }, () => {});
    expect(msiexecLine(seen)).toBe(`/i "C:\\Users\\Jane O'Neil\\moss core\\winfsp.msi" /qn /norestart`);
  });

  test("declined at the prompt", async () => {
    const r = await installWinFspWithPrompt({ ...base, runLines: async (_a, onLine) => { onLine("DECLINED"); return { code: 5, out: "DECLINED\n" }; } }, () => { throw new Error("never approved"); });
    expect(r).toEqual({ kind: "declined" });
  });

  test("a WinFsp already installed is left alone: nothing is run", async () => {
    const r = await installWinFspWithPrompt({ ...base, installed: () => true, runLines: async () => { throw new Error("must not run"); } }, () => {});
    expect(r.kind).toBe("kept");
  });

  test("an installer that isn't the pinned one, or isn't there, is not run", async () => {
    expect((await installWinFspWithPrompt({ ...base, readFile: () => new TextEncoder().encode("other"), runLines: async () => { throw new Error("must not run"); } }, () => {})).kind).toBe("not-installed");
    expect((await installWinFspWithPrompt({ ...base, exists: () => false, runLines: async () => { throw new Error("must not run"); } }, () => {})).kind).toBe("not-installed");
  });

  test("the installer exits with an error: failed with the code", async () => {
    const r = await installWinFspWithPrompt({ ...base, runLines: async (_a, onLine) => { onLine("STARTED"); return { code: 0, out: "STARTED\nEXIT:1603\n" }; } }, () => {});
    expect(r).toEqual({ kind: "not-installed", why: "the installer exited 1603" });
  });
});

describe("Windows: by-folder in effect when the engine starts asks once", () => {
  const install = (log: string[], kind: "declined" | "installed" = "declined") => async (): Promise<WinFspSetup> => { log.push("asked"); return kind === "declined" ? { kind: "declined" } : { kind: "installed", version: "2.0", restart: false }; };

  test("an install with by-folder stored is asked once at the start; after a no it is not asked again in the engine's life", async () => {
    const asked: string[] = [];
    const first = make({ os: "windows", mode: "by-folder", installWinFsp: install(asked) });
    await first.t.start();
    expect(asked).toEqual(["asked"]);
    expect(first.t.get().status).toBe("declined");
    await first.t.start(); // asked again for nothing
    first.t.refresh();
    expect(asked).toEqual(["asked"]);
  });

  test("a no kept from an earlier run (the seam: `declinedBefore` and `rememberDecline`, not given by the daemon yet) is honoured at the start and kept at a no", async () => {
    const asked: string[] = [];
    const kept = { declined: false };
    const deps = { declinedBefore: () => kept.declined, rememberDecline: (d: boolean) => { kept.declined = d; } };
    const first = make({ os: "windows", mode: "by-folder", installWinFsp: install(asked), ...deps });
    await first.t.start();
    expect(kept.declined).toBe(true);
    const next = make({ os: "windows", mode: "by-folder", installWinFsp: install(asked), ...deps }); // the next start of the engine
    await next.t.start();
    expect(asked).toEqual(["asked"]);
  });

  test("a stored by-folder asks the same; WinFsp already there asks nothing; attached never asks, at the start or after", async () => {
    const asked: string[] = [];
    const stored = make({ os: "windows", mode: "by-folder", installWinFsp: install(asked) });
    await stored.t.start();
    expect(asked).toEqual(["asked"]);
    const there = make({ os: "windows", mode: "by-folder", installWinFsp: install(asked) });
    there.state.installed = true;
    await there.t.start();
    expect(asked).toEqual(["asked"]);
    const attached = make({ os: "windows", mode: "attached", installWinFsp: install(asked) });
    await attached.t.start();
    attached.t.refresh();
    attached.t.settingsChanged();
    await Bun.sleep(5);
    expect(asked).toEqual(["asked"]);
    expect(attached.t.get().status).toBe("off");
  });

  test("the person's own pick of by-folder asks again after an earlier no, and clears the kept no", async () => {
    const asked: string[] = [];
    const kept = { declined: true };
    const { t, state } = make({ os: "windows", mode: "attached", installWinFsp: install(asked), declinedBefore: () => kept.declined, rememberDecline: (d: boolean) => { kept.declined = d; } });
    await t.start();
    expect(asked).toEqual([]);
    state.mode = "by-folder";
    t.settingsChanged();
    await Bun.sleep(5);
    expect(asked).toEqual(["asked"]);
    expect(kept.declined).toBe(true); // asked, said no again: kept again
  });

  test("a lone Windows environment with by-folder in effect is never asked; pairing the first other environment asks once, a second pairing doesn't ask again", async () => {
    const asked: string[] = [];
    const { t, state } = make({ os: "windows", mode: "by-folder", peers: 0, installWinFsp: install(asked, "installed") });
    await t.start();
    t.computersChanged();
    await Bun.sleep(5);
    expect(asked).toEqual([]);
    expect(t.get().status).not.toBe("waiting-for-approval");
    state.others = 1; // the first computer is paired while the engine runs
    t.computersChanged();
    await Bun.sleep(5);
    expect(asked).toEqual(["asked"]);
    state.others = 2; // a second one
    t.computersChanged();
    await Bun.sleep(5);
    expect(asked).toEqual(["asked"]);
  });

  test("with another environment paired the start asks once; after a no nothing asks (not the start, not a pairing) until the person picks by-folder", async () => {
    const asked: string[] = [];
    const { t, state } = make({ os: "windows", mode: "by-folder", peers: 1, installWinFsp: install(asked) });
    await t.start();
    expect(asked).toEqual(["asked"]);
    expect(t.get().status).toBe("declined");
    state.others = 0;
    t.computersChanged();
    state.others = 1; // paired again after a no
    t.computersChanged();
    await t.start();
    await Bun.sleep(5);
    expect(asked).toEqual(["asked"]);
    state.mode = "attached";
    t.settingsChanged();
    state.mode = "by-folder"; // the person's own pick
    t.settingsChanged();
    await Bun.sleep(5);
    expect(asked).toEqual(["asked", "asked"]);
  });

  test("macOS and Linux are never asked", async () => {
    const asked: string[] = [];
    for (const os of ["macos", "linux"] as const) await make({ os, mode: "by-folder", installWinFsp: install(asked) }).t.start();
    expect(asked).toEqual([]);
  });
});

describe("Windows: the row follows the mode", () => {
  test("a no (or a failure) after a pick of by-folder is gone from the row once the mode is attached again", async () => {
    for (const result of [{ kind: "declined" } as WinFspSetup, { kind: "not-installed", why: "the installer exited 1603" } as WinFspSetup]) {
      const { t, state } = make({ os: "windows", mode: "attached", installWinFsp: async () => result });
      state.mode = "by-folder";
      t.settingsChanged();
      await Bun.sleep(5);
      expect(["declined", "failed"]).toContain(t.get().status);
      state.mode = "attached";
      t.settingsChanged();
      expect(t.get().status).toBe("off");
    }
  });
});

describe("Windows: picking by-folder doesn't block the engine", () => {
  test("the pick returns at once with WinFsp's presence still being read (a promise, not a wait), and the engine's loop keeps turning while it is", async () => {
    let release!: (v: boolean) => void;
    const reading = new Promise<boolean>((res) => { release = res; });
    let asked = 0;
    const { t, state } = make({ os: "windows", mode: "attached", winfspInstalled: () => reading, installWinFsp: async () => { asked++; return { kind: "declined" }; } });
    let ticks = 0;
    const timer = setInterval(() => { ticks++; }, 1);
    state.mode = "by-folder";
    const before = performance.now();
    t.settingsChanged();
    expect(performance.now() - before).toBeLessThan(50); // returned without waiting for the read
    await Bun.sleep(30);
    expect(ticks).toBeGreaterThan(3); // the loop ran while the read was pending
    expect(asked).toBe(0);
    release(false);
    await Bun.sleep(10);
    clearInterval(timer);
    expect(asked).toBe(1);
  });
});
