// What MOSS asks of a Linux machine before it runs a bot's command: where bubblewrap is, when a failed check is
// made again, and where the session bus is. Pure (a stand-in for the check's run, a socket the test makes), so it runs on every OS.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BWRAP_FAILURE_MS, BWRAP_PATHS, BwrapCheck, findBwrap, sessionBusAddress } from "../../src/fence/linux-host-checks";
import { unixBusPath } from "../../src/fence/linux-secret-broker";
import { linuxSandboxReason, notAvailableHere } from "../../src/agents/sandbox/in-process";
import { USERNS_DOCS } from "../../src/fence/linux-userns-hint";

const temps: string[] = [];
afterAll(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });
// A short folder: a unix socket's path is limited to about 100 bytes.
const temp = (): string => { const d = realpathSync.native(mkdtempSync(join(tmpdir(), "mq-hc-"))); temps.push(d); return d; };

describe("where bubblewrap is looked for", () => {
  test("the three places of the mount launcher and the runtime, in their order, the first that exists", () => {
    expect(BWRAP_PATHS).toEqual(["/usr/bin/bwrap", "/bin/bwrap", "/usr/local/bin/bwrap"]);
    expect(findBwrap(BWRAP_PATHS, (p) => p === "/usr/local/bin/bwrap")).toBe("/usr/local/bin/bwrap");
    expect(findBwrap(BWRAP_PATHS, (p) => p !== "/usr/bin/bwrap")).toBe("/bin/bwrap");
    expect(findBwrap(BWRAP_PATHS, () => true)).toBe("/usr/bin/bwrap");
    expect(findBwrap(BWRAP_PATHS, () => false)).toBeNull();
  });
});

describe("when the check is made again", () => {
  const present = (dir: string): string => { const p = join(dir, "bwrap"); writeFileSync(p, "#!/bin/sh\n"); return p; };

  test("a bubblewrap that isn't there is looked for again at each use; once found and working it is kept", () => {
    const d = temp();
    const p = join(d, "bwrap");
    let runs = 0;
    const c = new BwrapCheck({ path: p, run: () => { runs++; return { status: 0 }; } });
    expect(c.state()).toEqual({ ok: false, missing: true });
    expect(c.state()).toEqual({ ok: false, missing: true });
    expect(runs).toBe(0);
    present(d);
    expect(c.state()).toEqual({ ok: true, path: p });
    expect(c.state()).toEqual({ ok: true, path: p });
    expect(runs).toBe(1);
  });

  test("a bubblewrap that ran and couldn't make its namespaces is asked again after 30 s, not at each use", () => {
    const d = temp();
    const p = present(d);
    let now = 5_000;
    let works = false;
    const said = "bwrap: loopback: RTM_NEWADDR: Operation not permitted";
    let runs = 0;
    const c = new BwrapCheck({ path: p, now: () => now, run: () => { runs++; return works ? { status: 0 } : { status: 1, stderr: said }; } });
    expect(c.state()).toEqual({ ok: false, missing: false, path: p, said });
    now += BWRAP_FAILURE_MS - 1;
    works = true;
    expect(c.state().ok).toBe(false);
    expect(runs).toBe(1);
    now += 1;
    expect(c.state()).toEqual({ ok: true, path: p });
    expect(runs).toBe(2);
  });

  test("a failure in one place is not held against another place that turns up", () => {
    const d = temp();
    const first = join(d, "first"), second = join(d, "second");
    mkdirSync(first);
    mkdirSync(second);
    present(first);
    const c = new BwrapCheck({ paths: [join(first, "bwrap"), join(second, "bwrap")], now: () => 1, run: (path) => (path.startsWith(first) ? { status: 1, stderr: "no" } : { status: 0 }) });
    expect(c.state().ok).toBe(false);
    rmSync(join(first, "bwrap"));
    present(second);
    expect(c.state()).toEqual({ ok: true, path: join(second, "bwrap") });
  });
});

// Unix sockets under a temp folder and `/`-rooted runtime folders: Linux and macOS.
describe.skipIf(process.platform === "win32")("the session bus", () => {
  test("DBUS_SESSION_BUS_ADDRESS when it is set; else the socket at $XDG_RUNTIME_DIR/bus when that is a socket; else none", async () => {
    const d = temp();
    expect(sessionBusAddress({ DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus", XDG_RUNTIME_DIR: d })).toBe("unix:path=/run/user/1000/bus");
    expect(sessionBusAddress({ XDG_RUNTIME_DIR: d })).toBeUndefined();
    expect(sessionBusAddress({ DBUS_SESSION_BUS_ADDRESS: "", XDG_RUNTIME_DIR: d })).toBeUndefined();
    // A plain file at that name is not a bus.
    writeFileSync(join(d, "bus"), "x");
    expect(sessionBusAddress({ XDG_RUNTIME_DIR: d })).toBeUndefined();
    rmSync(join(d, "bus"));
    const bus = Bun.listen({ unix: join(d, "bus"), socket: { data() {}, open() {}, close() {} } });
    try {
      const address = sessionBusAddress({ XDG_RUNTIME_DIR: d });
      expect(address).toBe(`unix:path=${join(d, "bus")}`);
      expect(unixBusPath(address)).toBe(join(d, "bus"));
      expect(sessionBusAddress({ XDG_RUNTIME_DIR: "relative/dir" })).toBeUndefined();
      expect(sessionBusAddress({})).toBeUndefined();
    } finally {
      bus.stop(true);
    }
  });

  test("a runtime folder with a character the address syntax separates on is given encoded, and read back whole", () => {
    const d = temp();
    const odd = join(d, "a,b=c;d");
    mkdirSync(odd);
    const bus = Bun.listen({ unix: join(odd, "bus"), socket: { data() {}, open() {}, close() {} } });
    try {
      const address = sessionBusAddress({ XDG_RUNTIME_DIR: odd })!;
      expect(address).not.toContain(",b");
      expect(unixBusPath(address)).toBe(join(odd, "bus"));
    } finally {
      bus.stop(true);
    }
  });
});

describe("what the in-process agents say on Linux when the sandbox can't run", () => {
  test("bubblewrap missing: to install it, and that MOSS looks again by itself", () => {
    const r = linuxSandboxReason("moss", { ok: false, missing: true });
    expect(r).toContain("moss");
    expect(r).toMatch(/install the bubblewrap package/);
    expect(r).toMatch(/apt install bubblewrap/);
    expect(r).not.toMatch(/macOS-only/);
  });

  test("bubblewrap blocked: MOSS's own hint's words (bubblewrap's, or Ubuntu's restriction and where to read about it)", () => {
    const r = linuxSandboxReason("moss-code", { ok: false, missing: false, path: "/usr/bin/bwrap", said: "bwrap: loopback: RTM_NEWADDR: Operation not permitted" });
    expect(r).toContain("moss-code runs its commands in a sandbox (bubblewrap) that can't start here");
    expect(r).toContain("RTM_NEWADDR: Operation not permitted");
    // Where Ubuntu's restriction is on and no profile attaches, the hint names the page; elsewhere bubblewrap's own words.
    expect(r.includes(USERNS_DOCS) || r.includes("bubblewrap can't make its namespaces here")).toBe(true);
  });

  test("notAvailableHere takes the check's answer on Linux and never says macOS-only there", () => {
    const d = notAvailableHere("moss", undefined, { ok: false, missing: true });
    expect(d.installed).toBe(false);
    if (process.platform === "linux") expect(d.reason).toMatch(/bubblewrap/);
    else expect(d.reason).toMatch(/macOS-only for now|isn't set up on this environment yet/);
  });
});
