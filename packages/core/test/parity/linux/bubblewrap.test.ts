// Linux parity rows: how MOSS finds and re-checks bubblewrap, and finds the session bus. Each row is an ordinary
// "X works" with one evidence line (PARITY ...). A stand-in executable at an injected path plays bubblewrap where
// the row is about WHERE it is looked for and WHEN it is looked for again; the parity · linux job has Ubuntu's
// user-namespace restriction on, so a real bubblewrap would not make its namespaces there anyway.
import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MossFence } from "../../../src/fence/fence";
import { fencedSpawner, type FencedProcessOptions } from "../../../src/fence/fenced-process";

const linux = process.platform === "linux";
const temps: string[] = [];
afterAll(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });

function world() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-parity-bwrap-")));
  temps.push(root);
  const home = join(root, "home"), moss = join(home, ".moss"), temp = join(root, "tmp");
  for (const d of [join(moss, "run"), join(home, "project"), temp]) mkdirSync(d, { recursive: true });
  const fence = new MossFence({ os: "linux", home, mossHome: moss, temp });
  const run = (spawner: ReturnType<typeof fencedSpawner>, credentials?: NonNullable<Parameters<ReturnType<typeof fencedSpawner>["run"]>[0]["credentials"]>) =>
    spawner.run({ command: "echo parity", cwd: join(home, "project"), env: { PATH: "/usr/bin:/bin", HOME: home }, timeoutMs: 20_000, who: { caller: { kind: "session", sessionId: "c1", sessionKind: "bot", bot: "luna" } }, ...(credentials === undefined ? {} : { credentials }) });
  return { root, fence, run };
}
/** Options the fix adds, passed without the types that don't know them yet. */
const opts = (o: Record<string, unknown>): FencedProcessOptions => o as unknown as FencedProcessOptions;
const script = (path: string, body: string): void => { writeFileSync(path, `#!/bin/sh\n${body}\n`); chmodSync(path, 0o755); };

describe.skipIf(!linux)("linux parity: bubblewrap", () => {
  test("a bot's command runs after bubblewrap is installed, without restarting MOSS", async () => {
    const w = world();
    const bwrap = join(w.root, "bwrap");
    const spawner = fencedSpawner({ fence: w.fence, bwrap });
    const missing = await w.run(spawner);
    expect(missing.kind).toBe("refused");
    script(bwrap, "exit 0");
    const available = spawner.available;
    const after = await w.run(spawner);
    const still = after.kind === "refused" && /isn't installed|can't make its namespaces/.test(after.reason);
    console.log(`PARITY bubblewrap-installed-later: before=refused(${missing.kind === "refused" ? missing.reason.slice(0, 60) : "?"}) availableAfterInstall=${available} runStillRefusedForBubblewrap=${still}`);
    expect(available).toBe(true);
    expect(still).toBe(false);
  }, 60_000);

  test("a bubblewrap that couldn't make its namespaces is checked again within a minute", async () => {
    const w = world();
    const bwrap = join(w.root, "bwrap");
    const probes = join(w.root, "probes");
    script(bwrap, `echo x >> '${probes}'\necho 'bwrap: loopback: RTM_NEWADDR: Operation not permitted' >&2\nexit 1`);
    let now = 1_000_000;
    const spawner = fencedSpawner(opts({ fence: w.fence, bwrap, now: () => now }));
    expect(spawner.available).toBe(false);
    expect(spawner.available).toBe(false);
    const inside = readFileSync(probes, "utf8").split("\n").filter(Boolean).length;
    script(bwrap, "exit 0");
    now += 31_000;
    const later = spawner.available;
    console.log(`PARITY bubblewrap-failure-expires: probesWithin30s=${inside} availableAfter31s=${later}`);
    expect(inside).toBe(1);
    expect(later).toBe(true);
  }, 60_000);

  test("bubblewrap at /usr/local/bin is found", async () => {
    const w = world();
    const modulePath = "../../../src/fence/linux-host-checks";
    const mod = (await import(modulePath).catch(() => null)) as { BWRAP_PATHS?: readonly string[] } | null;
    const wanted = ["/usr/bin/bwrap", "/bin/bwrap", "/usr/local/bin/bwrap"];
    const listed = mod?.BWRAP_PATHS ?? null;
    // Only the third place holds a bubblewrap: it is the one that runs.
    const dirs = ["usr-bin", "bin", "usr-local-bin"].map((d) => join(w.root, d));
    for (const d of dirs) mkdirSync(d);
    const marker = join(w.root, "ran-third");
    script(join(dirs[2]!, "bwrap"), `echo ran > '${marker}'\nexit 0`);
    const spawner = fencedSpawner(opts({ fence: w.fence, bwrapPaths: dirs.map((d) => join(d, "bwrap")) }));
    const available = spawner.available;
    console.log(`PARITY bubblewrap-usr-local-bin: list=${JSON.stringify(listed)} availableWithOnlyTheThirdPlace=${available} thirdRan=${existsSync(marker)}`);
    expect(listed).toEqual(wanted);
    expect(available).toBe(true);
    expect(existsSync(marker)).toBe(true);
  }, 60_000);
});

describe.skipIf(!linux)("linux parity: the session bus", () => {
  test("a run with granted credentials finds the session bus at $XDG_RUNTIME_DIR/bus when DBUS_SESSION_BUS_ADDRESS is unset", async () => {
    const w = world();
    const bwrap = join(w.root, "bwrap");
    script(bwrap, "exit 0");
    const xdg = join(w.root, "xdg");
    mkdirSync(xdg, { mode: 0o700 });
    const connections: number[] = [];
    const bus = Bun.listen({ unix: join(xdg, "bus"), socket: { open() { connections.push(1); }, data() {}, close() {} } });
    const saved = { dbus: process.env.DBUS_SESSION_BUS_ADDRESS, xdg: process.env.XDG_RUNTIME_DIR };
    delete process.env.DBUS_SESSION_BUS_ADDRESS;
    process.env.XDG_RUNTIME_DIR = xdg;
    try {
      const r = await w.run(fencedSpawner({ fence: w.fence, bwrap }), { grants: [{ label: "dummy login", attributes: { service: "parity-dummy" } }] });
      const noBus = r.kind === "refused" && /no session bus/.test(r.reason);
      console.log(`PARITY session-bus-fallback: dbusAddressSet=false socketAt=$XDG_RUNTIME_DIR/bus result=${r.kind}${r.kind === "refused" ? ` (${r.reason.slice(0, 90)})` : ""} refusedForNoBus=${noBus}`);
      expect(noBus).toBe(false);
    } finally {
      bus.stop(true);
      if (saved.dbus === undefined) delete process.env.DBUS_SESSION_BUS_ADDRESS; else process.env.DBUS_SESSION_BUS_ADDRESS = saved.dbus;
      if (saved.xdg === undefined) delete process.env.XDG_RUNTIME_DIR; else process.env.XDG_RUNTIME_DIR = saved.xdg;
    }
  }, 60_000);
});
