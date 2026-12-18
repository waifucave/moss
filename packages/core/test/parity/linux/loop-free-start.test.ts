// Lead L13's loop rows (parity.yml, "parity · linux (loop …)"): the engine started from source on a fresh throwaway HOME and MOSS_HOME
// answers a hello within 2 s unless it is busy computing (its JS thread runs), and within 5 s always, from the moment its socket appears until 10 s after its plugin registry is up, while the app's first
// connection makes its first calls, on each kind of secret store a Linux login can have: no session bus, a bus where nothing owns
// org.freedesktop.secrets, a keyring unlocked with a password (with a display, as the acceptance chain runs), a locked keyring, and a second
// start on the unlocked keyring's home. From the engine's start its main thread is read from /proc: a wait of 2 s or more outside the event
// loop's own is printed with what it waits on, as is the engine's state when a hello has no answer after 2 s.
//
// Three legs, one job each (MOSS_LOOP_ROWS): `chain`, the acceptance run's own engine from source with its markers and the dev bundled
// plugins built into the home first (the acceptance chain's setup); `login`, `moss daemon run` with nothing of a test in its environment
// (the path a login's engine takes, which builds the dev bundled plugins itself); `wrapped`, the acceptance run's engine inside the chain's own
// wrapper (`xvfb-run -a scripts/with-private-secret-service.sh`: its bus, its unlocked keyring, its display). Everything else skips them.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Subprocess } from "bun";
import { USAGE_INERT_ENV } from "../../../src/usage/wiring";
import { appFirstConnection, busyComputing, heldByItsOwnWork, pollHellos, slowHelloKind, unnamedPartOf, watchMainThread, type Hold, type HelloTry } from "./loop-probe";
import { KEYRING_ROWS, Session, buildBundledTemplate, sleep, waitUntil } from "./session";

const FLAVOUR = process.env.MOSS_LOOP_ROWS;
const CHAIN = KEYRING_ROWS && FLAVOUR === "chain";
const LOGIN = KEYRING_ROWS && FLAVOUR === "login";
const WRAPPED = KEYRING_ROWS && FLAVOUR === "wrapped";
/** A row's own limit: a start, its registry, 10 s after it, and room for a long hold to end and be measured. */
const ROW_MS = 480_000;
const REGISTRY_UP = /the plugin registry is up/;

interface Outcome { tries: HelloTry[]; late: string[][]; holds: Hold[]; loopLines: string[]; registryMs: number; exit: number | null }

/** One start of the engine on `s`, watched from its first moment until 10 s after its plugin registry is up; then it is stopped. */
async function watchedStart(s: Session, label: string, start: () => Subprocess): Promise<Outcome> {
  const say = (line: string) => console.log(`[parity] loop ${label}: ${line}`);
  const began = Date.now();
  const engine = start();
  const watch = watchMainThread(engine.pid, say);
  let poll: ReturnType<typeof pollHellos> | undefined;
  let app: Awaited<ReturnType<typeof appFirstConnection>> | undefined;
  const tokenFile = join(s.mossHome, "run", "app.token");
  const token = () => { try { return readFileSync(tokenFile, "utf8").trim(); } catch { return ""; } };
  const alive = () => { if (engine.exitCode !== null) throw new Error(`the engine ended (exit ${engine.exitCode})\n--- its output (tail) ---\n${s.tail(s.outFile)}`); };
  try {
    const sockMs = await waitUntil("the engine's socket", 180_000, () => { alive(); return existsSync(s.socket); }, 50);
    say(`the socket appeared ${sockMs} ms after the start`);
    poll = pollHellos({ socket: s.socket, token, pid: engine.pid, say });
    await waitUntil("the app token", 30_000, () => { alive(); return token() !== ""; }, 50);
    app = await appFirstConnection({ socket: s.socket, token: token(), say });
    await waitUntil("the plugin registry", 360_000, () => { alive(); return REGISTRY_UP.test(readFileSync(s.outFile, "utf8")); }, 250).catch((e: unknown) => {
      throw new Error(`${(e as Error).message}\n--- its output (tail) ---\n${s.tail(s.outFile)}`);
    });
    const registryMs = Date.now() - began;
    say(`the plugin registry is up ${registryMs} ms after the start`);
    await sleep(10_000);
    await poll.stop();
    watch.stop();
    app.close();
    const said = readFileSync(s.outFile, "utf8").split("\n");
    const loopLines = said.filter((l) => l.includes("[loop] ") || l.includes("acceptance daemon: its loop ran"));
    // The engine's own lines about its stores and its registry, for setting this start beside another.
    for (const l of said.filter((x) => /^\[(keychain|secrets)\]|^credentials: |\[plugins\] .*asks again|\[parts\] the plugin registry/.test(x))) say(`engine: ${l.slice(0, 240)}`);
    // What the engine said just before and after each of its loop lines: where a stretch of the event loop went.
    said.forEach((l, i) => {
      if (!l.includes("[loop] the event loop was blocked")) return;
      say(`around "${l.slice(0, 120)}": ${said.slice(Math.max(0, i - 3), i).concat(["<here>"], said.slice(i + 1, i + 3)).map((x) => x.slice(0, 160)).join(" || ")}`);
    });
    await s.stopEngine(engine);
    say(`the engine stopped (exit ${engine.exitCode})`);
    return { tries: poll.tries, late: poll.late, holds: watch.holds, loopLines, registryMs, exit: engine.exitCode };
  } finally {
    watch.stop();
    app?.close();
    if (poll !== undefined) void poll.stop();
    if (engine.exitCode === null) await s.stopEngine(engine);
  }
}

/** The row's checks, with one plain summary line first. A hello is late when it took over 2 s while the engine's main thread waited (it
 *  slept in a call), or over 5 s for any reason; one that took 2 to 5 s while the engine was busy computing (its JS thread ran) is printed,
 *  with the engine's loop lines, and is not late. Busy computing: the main thread read state R each time (it runs), or its CPU time was 20 %
 *  of the hello's or more; otherwise a wait (S or D: it sleeps in a call). A wait of
 *  the main thread of 2 s or more outside the event loop's own is late, and so is a loop line of the engine's over 5 s. */
/** A second start on the same home: the row's checks, and its engine never holds its loop 1 s or more by its own work
 *  that no named step accounts for (a named one is printed: the loop watch says what it was, and its own lane slices it). */
function expectStartNotHeld(label: string, o: Outcome): void {
  expectLoopFree(label, o);
  const held = heldByItsOwnWork(o.loopLines);
  const said = (l: string) => l.replace(/^\S+Z /, "").slice(0, 400);
  console.log(`[parity] loop ${label}: blocks of 1 s or more with 1 s or more of the engine's own CPU: ${held.length === 0 ? "none" : held.map(said).join(" | ")}`);
  const unnamed = held.filter((l) => (unnamedPartOf(l) ?? 0) >= 1);
  if (held.length > unnamed.length) console.log(`[parity] loop ${label}: of them, named for all but under 1 s: ${held.filter((l) => !unnamed.includes(l)).map(said).join(" | ")}`);
  expect(unnamed).toEqual([]);
}

function expectLoopFree(label: string, o: Outcome): void {
  const answered = o.tries.filter((t) => t.ms !== null);
  const slowest = Math.max(0, ...answered.map((t) => t.ms ?? 0));
  const line = (t: HelloTry) => `sent ${new Date(t.at).toISOString()}: ${t.ms === null ? "no answer" : `answered after ${t.ms} ms`}; ${slowHelloKind(t).why} (state ${t.states.join(",") || "not read"}${t.cpu === null ? "" : `, ${t.cpu.toFixed(2)} s of its CPU in it`}) (${t.answer})`;
  const late = o.tries.filter((t) => t.ms === null || t.answer.startsWith("no answer") || t.ms > 5_000 || (t.ms > 2_000 && !busyComputing(t))).map(line);
  const computing = o.tries.filter((t) => t.ms !== null && t.ms > 2_000 && t.ms <= 5_000 && busyComputing(t)).map(line);
  // The engine's own loop lines: over 5 s is late whatever it was; a shorter one that was a wait shows as a main-thread wait and a late hello.
  const held = o.loopLines.filter((l) => { const m = /blocked ([\d.]+) s/.exec(l); return m !== null && Number(m[1]) > 5; });
  console.log(`[parity] loop ${label}: ${o.tries.length} hellos, ${o.tries.filter((t) => t.answer === "hello").length} taken, slowest ${slowest} ms, ${late.length} late, ${computing.length} over 2 s while the engine was busy computing; main-thread waits of 2 s or more: ${o.holds.length}; the engine's loop lines: ${o.loopLines.length === 0 ? "none" : o.loopLines.map((l) => l.replace(/^\S+Z /, "")).join(" | ")}`);
  for (const c of computing) console.log(`[parity] loop ${label}: over 2 s while the engine was busy computing (not late): ${c}`);
  expect(o.tries.length).toBeGreaterThan(0);
  expect(late, `hellos with no answer within 2 s while the engine waited, or within 5 s:\n${late.slice(0, 10).join("\n")}\nthe engine's state then:\n${o.late.map((f) => f.join("\n")).join("\n--\n")}`).toEqual([]);
  expect(o.holds.map((h) => `${h.call} for ${(h.ms / 1000).toFixed(1)} s: ${h.facts.join(" / ")}`)).toEqual([]);
  expect(held).toEqual([]);
}

describe.skipIf(!CHAIN)("the acceptance chain's engine from source answers its hellos within 2 s unless busy computing, and within 5 s always, while it starts · linux", () => {
  let template = "";
  let display: { display: string; stop: () => void } | null = null;
  beforeAll(async () => {
    template = buildBundledTemplate();
    display = await Session.xvfb(93);
    console.log(`[parity] loop: a virtual display: ${display?.display ?? "none (no Xvfb here)"}`);
  }, 900_000);
  afterAll(() => {
    display?.stop();
    if (template !== "") rmSync(template, { recursive: true, force: true });
  });

  describe("a private keyring unlocked with a password on a fresh data folder, with a display (the acceptance chain's setup)", () => {
    let s: Session;
    let first: Outcome | undefined;
    beforeAll(async () => {
      s = await Session.open({ secretService: "keyring", ...(display ? { display: display.display } : {}) });
      await s.keyring("unlocked", display?.display);
      console.log(`[parity] loop (c): the keyring now: Locked = ${await s.keyringLocked()}`);
      s.seedBundled(template);
    }, 120_000);
    afterAll(async () => { await s?.dispose(); });
    const env = (): Record<string, string> => (display ? { DISPLAY: display.display } : {});

    test("(c) the first start on the fresh home: a hello answers within 2 s unless the engine is busy computing, and within 5 s always, at boot and while the registry opens", async () => {
      first = await watchedStart(s, "(c)", () => s.startChainEngine(env()));
      expectLoopFree("(c)", first);
    }, ROW_MS);

    test("(e) a second start on the same home after the first stopped: a hello answers within 2 s unless the engine is busy computing, and within 5 s always, at boot and while the registry opens", async () => {
      console.log(`[parity] loop (e): the first start on this home ${first === undefined ? "did not finish" : `stopped with exit ${first.exit}`}`);
      expectStartNotHeld("(e)", await watchedStart(s, "(e)", () => s.startChainEngine(env())));
    }, ROW_MS);
  });

  test("(d) a locked keyring: a hello answers within 2 s unless the engine is busy computing, and within 5 s always, at boot and while the registry opens", async () => {
    const s = await Session.open({ secretService: "keyring", ...(display ? { display: display.display } : {}) });
    try {
      await s.keyring("locked", display?.display);
      console.log(`[parity] loop (d): the keyring now: Locked = ${await s.keyringLocked()}`);
      s.seedBundled(template);
      expectLoopFree("(d)", await watchedStart(s, "(d)", () => s.startChainEngine()));
    } finally {
      await s.dispose();
    }
  }, ROW_MS);
});

describe.skipIf(!WRAPPED)("the acceptance chain's engine inside the chain's own wrapper answers its hellos within 2 s unless busy computing, and within 5 s always, while it starts · linux", () => {
  let template = "";
  let s: Session;
  let first: Outcome | undefined;
  // The wrapper's display (xvfb-run's) and its authority file reach the engine as they reach the acceptance run's daemon.
  const env = (): Record<string, string> => Object.fromEntries(["DISPLAY", "XAUTHORITY"].filter((k) => process.env[k] !== undefined).map((k) => [k, process.env[k]!]));
  beforeAll(async () => {
    template = buildBundledTemplate();
    s = await Session.open({ secretService: "inherit" });
    console.log(`[parity] loop wrapped: the keyring now: Locked = ${await s.keyringLocked()}; display ${process.env.DISPLAY ?? "none"}`);
    s.seedBundled(template);
  }, 900_000);
  afterAll(async () => {
    await s?.dispose();
    if (template !== "") rmSync(template, { recursive: true, force: true });
  });

  test("(c) the first start on the fresh home: a hello answers within 2 s unless the engine is busy computing, and within 5 s always, at boot and while the registry opens", async () => {
    first = await watchedStart(s, "wrapped (c)", () => s.startChainEngine(env()));
    expectLoopFree("wrapped (c)", first);
  }, ROW_MS);

  test("(e) a second start on the same home after the first stopped: a hello answers within 2 s unless the engine is busy computing, and within 5 s always, at boot and while the registry opens", async () => {
    console.log(`[parity] loop wrapped (e): the first start on this home ${first === undefined ? "did not finish" : `stopped with exit ${first.exit}`}`);
    expectStartNotHeld("wrapped (e)", await watchedStart(s, "wrapped (e)", () => s.startChainEngine(env())));
  }, ROW_MS);
});

describe.skipIf(!LOGIN)("a login's engine from source answers its hellos within 2 s unless busy computing, and within 5 s always, while it starts · linux", () => {
  let display: { display: string; stop: () => void } | null = null;
  beforeAll(async () => { display = await Session.xvfb(92); }, 60_000);
  afterAll(() => display?.stop());
  const start = (s: Session) => () => s.startEngine({ ...USAGE_INERT_ENV });

  test("(a) no session bus at all: a hello answers within 2 s unless the engine is busy computing, and within 5 s always, at boot and while the registry opens", async () => {
    const s = await Session.open({ secretService: "nobus" });
    try {
      expectLoopFree("login (a)", await watchedStart(s, "login (a)", start(s)));
    } finally {
      await s.dispose();
    }
  }, ROW_MS);

  test("(b) a session bus where nothing owns org.freedesktop.secrets: a hello answers within 2 s unless the engine is busy computing, and within 5 s always, at boot and while the registry opens", async () => {
    const s = await Session.open({ secretService: "none" });
    try {
      expectLoopFree("login (b)", await watchedStart(s, "login (b)", start(s)));
    } finally {
      await s.dispose();
    }
  }, ROW_MS);

  test("(d) a locked keyring: a hello answers within 2 s unless the engine is busy computing, and within 5 s always, at boot and while the registry opens", async () => {
    const s = await Session.open({ secretService: "keyring", ...(display ? { display: display.display } : {}) });
    try {
      await s.keyring("locked", display?.display);
      console.log(`[parity] loop login (d): the keyring now: Locked = ${await s.keyringLocked()}`);
      expectLoopFree("login (d)", await watchedStart(s, "login (d)", start(s)));
    } finally {
      await s.dispose();
    }
  }, ROW_MS);
});
