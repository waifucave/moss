// Lead L13's macOS loop rows (parity.yml, "parity · macos (loop)"): the engine started from source on a fresh throwaway HOME and MOSS_HOME, with a
// throwaway keychain file and service, answers a hello within 2 s unless it is busy computing, and within 5 s always, from the moment its socket
// appears until 10 s after its plugin registry is up, while the app's first connection makes its first calls: (a) a first start on the fresh home
// with the dev bundled plugins built into it, (e) a second start on the same home. A hello with no answer after 2 s has the engine's main thread
// read with `ps -M` and one second of `sample` of the engine printed: the heaviest main-thread stack, with the call at its top.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Subprocess } from "bun";
import { appFirstConnection, busyComputing, pollHellos, slowHelloKind, type HelloTry } from "../linux/loop-probe";
import { buildBundledTemplate, sleep, waitUntil } from "../linux/session";
import { macReader } from "./loop-probe-mac";
import { MAC_ROWS, MacSession } from "./session-mac";

/** A row's own limit: a start, its registry, 10 s after it, and room for a long hold to end and be measured. */
const ROW_MS = 480_000;
const REGISTRY_UP = /the plugin registry is up/;

interface Outcome { tries: HelloTry[]; late: string[][]; loopLines: string[]; registryMs: number; exit: number | null }

/** One start of the engine on `s`, watched from its first moment until 10 s after its plugin registry is up; then it is stopped. */
async function watchedStart(s: MacSession, label: string, start: () => Subprocess): Promise<Outcome> {
  const say = (line: string) => console.log(`[parity] macos loop ${label}: ${line}`);
  const began = Date.now();
  const engine = start();
  let poll: ReturnType<typeof pollHellos> | undefined;
  let app: Awaited<ReturnType<typeof appFirstConnection>> | undefined;
  const tokenFile = join(s.mossHome, "run", "app.token");
  const token = () => { try { return readFileSync(tokenFile, "utf8").trim(); } catch { return ""; } };
  const alive = () => { if (engine.exitCode !== null) throw new Error(`the engine ended (exit ${engine.exitCode})\n--- its output (tail) ---\n${s.tail(s.outFile)}`); };
  try {
    const sockMs = await waitUntil("the engine's socket", 180_000, () => { alive(); return existsSync(s.socket); }, 50);
    say(`the socket appeared ${sockMs} ms after the start`);
    poll = pollHellos({ socket: s.socket, token, pid: engine.pid, say, reader: macReader(s.root) });
    await waitUntil("the app token", 30_000, () => { alive(); return token() !== ""; }, 50);
    app = await appFirstConnection({ socket: s.socket, token: token(), say });
    await waitUntil("the plugin registry", 360_000, () => { alive(); return REGISTRY_UP.test(readFileSync(s.outFile, "utf8")); }, 250).catch((e: unknown) => {
      throw new Error(`${(e as Error).message}\n--- its output (tail) ---\n${s.tail(s.outFile)}`);
    });
    const registryMs = Date.now() - began;
    say(`the plugin registry is up ${registryMs} ms after the start`);
    await sleep(10_000);
    await poll.stop();
    app.close();
    const said = readFileSync(s.outFile, "utf8").split("\n");
    const loopLines = said.filter((l) => l.includes("[loop] ") || l.includes("acceptance daemon: its loop ran"));
    for (const l of said.filter((x) => /^\[(keychain|secrets)\]|^credentials: |\[plugins\] .*asks again|\[parts\] the plugin registry/.test(x))) say(`engine: ${l.slice(0, 240)}`);
    // What the engine said just before and after each of its loop lines: where a stretch of the event loop went.
    said.forEach((l, i) => {
      if (!l.includes("[loop] the event loop was blocked")) return;
      say(`around "${l.slice(0, 120)}": ${said.slice(Math.max(0, i - 3), i).concat(["<here>"], said.slice(i + 1, i + 3)).map((x) => x.slice(0, 160)).join(" || ")}`);
    });
    await s.stopEngine(engine);
    say(`the engine stopped (exit ${engine.exitCode})`);
    return { tries: poll.tries, late: poll.late, loopLines, registryMs, exit: engine.exitCode };
  } finally {
    app?.close();
    if (poll !== undefined) void poll.stop();
    if (engine.exitCode === null) await s.stopEngine(engine);
  }
}

/** A hello is late when it took over 2 s while the engine's main thread waited (it slept in a call), or over 5 s for any reason; one that took 2 to
 *  5 s while the engine was busy computing (the main thread read R each time, or its CPU time was 20 % of the hello's or more) is printed with the
 *  engine's loop lines, and is not late. A loop line of the engine's over 5 s is late too. */
function expectLoopFree(label: string, o: Outcome): void {
  const answered = o.tries.filter((t) => t.ms !== null);
  const slowest = Math.max(0, ...answered.map((t) => t.ms ?? 0));
  const line = (t: HelloTry) => `sent ${new Date(t.at).toISOString()}: ${t.ms === null ? "no answer" : `answered after ${t.ms} ms`}; ${slowHelloKind(t).why} (state ${t.states.join(",") || "not read"}${t.cpu === null ? "" : `, ${t.cpu.toFixed(2)} s of its CPU in it`}) (${t.answer})`;
  const late = o.tries.filter((t) => t.ms === null || t.answer.startsWith("no answer") || t.ms > 5_000 || (t.ms > 2_000 && !busyComputing(t))).map(line);
  const computing = o.tries.filter((t) => t.ms !== null && t.ms > 2_000 && t.ms <= 5_000 && busyComputing(t)).map(line);
  const held = o.loopLines.filter((l) => { const m = /blocked ([\d.]+) s/.exec(l); return m !== null && Number(m[1]) > 5; });
  console.log(`[parity] macos loop ${label}: ${o.tries.length} hellos, ${o.tries.filter((t) => t.answer === "hello").length} taken, slowest ${slowest} ms, ${late.length} late, ${computing.length} over 2 s while the engine was busy computing; the engine's loop lines: ${o.loopLines.length === 0 ? "none" : o.loopLines.map((l) => l.replace(/^\S+Z /, "")).join(" | ")}`);
  for (const c of computing) console.log(`[parity] macos loop ${label}: over 2 s while the engine was busy computing (not late): ${c}`);
  expect(o.tries.length).toBeGreaterThan(0);
  expect(late, `hellos with no answer within 2 s while the engine waited, or within 5 s:\n${late.slice(0, 10).join("\n")}\nthe engine's state then:\n${o.late.map((f) => f.join("\n")).join("\n--\n")}`).toEqual([]);
  expect(held).toEqual([]);
}

describe.skipIf(!MAC_ROWS)("the acceptance chain's engine from source answers its hellos within 2 s unless busy computing, and within 5 s always, while it starts · macos", () => {
  let template = "";
  let s: MacSession;
  let first: Outcome | undefined;
  beforeAll(async () => {
    template = buildBundledTemplate();
    s = MacSession.open();
    s.seedBundled(template);
  }, 900_000);
  afterAll(async () => {
    await s?.dispose();
    if (template !== "") rmSync(template, { recursive: true, force: true });
  });

  test("(a) the first start on the fresh home: a hello answers within 2 s unless the engine is busy computing, and within 5 s always, at boot and while the registry opens", async () => {
    first = await watchedStart(s, "(a)", () => s.startChainEngine());
    expectLoopFree("(a)", first);
  }, ROW_MS);

  test("(e) a second start on the same home after the first stopped: a hello answers within 2 s unless the engine is busy computing, and within 5 s always, at boot and while the registry opens", async () => {
    console.log(`[parity] macos loop (e): the first start on this home ${first === undefined ? "did not finish" : `stopped with exit ${first.exit}`}`);
    expectLoopFree("(e)", await watchedStart(s, "(e)", () => s.startChainEngine()));
  }, ROW_MS);
});
