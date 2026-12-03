// The engine's records of scratch entries cover LIVE WORK first and recent work after it (`mount/entry-records.ts`, `botlessIds`): a
// session resumed long after it started has a Worker again, so it is in the records at once, and its `home/` is write-denied in the very
// next command's answer of another bot, however many sessions were started after it. One that is neither live nor among the most
// recently active is left out, and the cost stays bounded.
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeClock } from "../../src/contracts/fakes/clock";
import { FakeSessionDriver } from "../../src/contracts/fakes/session-host";
import { setMountSwitchForTest } from "../../src/mount/engine-mounts";
import { recordedHomeLiterals, recordedNames, setEntryRecords } from "../../src/mount/entry-records";
import { mountWiring } from "../../src/mount/engine-wiring";
import { DurableSessionHost } from "../../src/sessions/durable-host";
import { sessionScratchDir } from "../../src/bots/paths";

const temps: string[] = [];
afterEach(() => { setEntryRecords(undefined); setMountSwitchForTest(undefined); for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });

const MAX = 50; // the provider's bound for the rows (the engine's is `RECORDED_ENTRIES_MAX`)

test("a session started early and resumed after a restart is held in the very next command of another bot; one that is neither live nor recent is not, and the draw stays bounded", async () => {
  setMountSwitchForTest({ linux: true });
  const home = realpathSync(mkdtempSync(join(tmpdir(), "records-live-")));
  temps.push(home);
  const clock = new FakeClock();
  const first = new DurableSessionHost({ home, clock });
  const ids: string[] = [];
  for (let i = 0; i < 120; i++) {
    clock.advance(10);
    const id = `c_${String(i).padStart(12, "0")}`;
    first.open({ id, kind: "coding", computer: "Studio" }, new FakeSessionDriver());
    ids.push(id);
  }
  // A restart: every session comes back dormant, with no Worker.
  const host = new DurableSessionHost({ home, clock });
  expect(host.botlessIds(MAX).length).toBe(MAX);
  const old = ids[10]!; // one of the first started, outside the most recently active
  const veryOld = ids[3]!;
  expect(host.botlessIds(MAX)).not.toContain(old);
  for (const id of [old, veryOld]) { mkdirSync(join(sessionScratchDir(home, { id }), "home"), { recursive: true }); }
  setEntryRecords({ bots: () => [], sessions: () => host.botlessIds(MAX) }, { draw: true });
  const own = join(home, "scratch", "xbot");
  mkdirSync(own, { recursive: true });
  const w = mountWiring({
    os: "linux", mossHome: home,
    manager: { folders: () => [], sessionsOf: () => [], prepare: async () => [], attach: () => {}, commandFailed: () => {}, tell: () => {} },
    tree: { mountReach: () => { throw new Error("unused"); } }, callerOf: () => undefined,
    pair: () => ({ mossMount: "/usr/lib/moss/moss-mount", bwrap: "/usr/bin/bwrap" }), runtime: "0.0.103",
    fds: () => ({ socketpair: () => [0, 0], pipeHolding: () => 0, close: () => {} }),
  });
  const hook = w.commandSandbox({ id: "b_xbot", scratch: own }, () => ({ enabled: true, filesystem: { allowWrite: [own], denyWrite: [] as string[], denyRead: [] as string[] } }));
  const denyOf = async (n: string) => ((await hook!.sandboxFor({ command: "true", cwd: own, background: false, attempt: 0, toolUseId: n })).filesystem as { denyWrite: string[] }).denyWrite;
  const before = await denyOf("t1");
  expect(before).not.toContain(join(sessionScratchDir(home, { id: old }), "home"));
  // The old session is resumed: it has a Worker again.
  host.open({ id: old, kind: "coding", computer: "Studio" }, new FakeSessionDriver());
  const after = await denyOf("t2");
  console.log(`records-live-work: an early session resumed: its home/ held before ${before.includes(join(sessionScratchDir(home, { id: old }), "home"))}, in the next command ${after.includes(join(sessionScratchDir(home, { id: old }), "home"))}; read ${recordedNames().sessions.length} of 120; ${recordedHomeLiterals(home).length} literal(s)`);
  expect(after).toContain(join(sessionScratchDir(home, { id: old }), "home"));
  expect(after).not.toContain(join(sessionScratchDir(home, { id: veryOld }), "home")); // neither live nor recent
  expect(recordedNames().sessions.length).toBe(MAX + 1);
}, 60_000);
