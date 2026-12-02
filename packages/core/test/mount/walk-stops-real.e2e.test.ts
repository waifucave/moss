// Condition 26's walk stops on the REAL agent runtime (lane XC): a bot's Glob and Grep from the person's home (MOSS's
// home inside it, as a plain folder, so Grep's no-hidden-folders walk reaches it too) never list anything under
// ANOTHER scratch folder's `home/`, one made after the session's Worker started included (the scratch folder's watcher
// pushes the stops to the live Worker, as the daemon wires it), and still find what they should elsewhere. Two turns of
// one session on one Worker, the runtime's scripted test model making the calls. The files under the other scratches'
// `home/` stand for another bot's live folder (no mount is made here): Read shows them, so only the stops keep the
// searches out (on Linux nothing else would; on macOS the person's settings also deny those reads to a bot, which this
// session's plain settings leave out).
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TurnControl, TurnInput } from "../../src/contracts/session-host";
import type { BotSessionContext, EffectiveBot } from "../../src/bots/service";
import { botPaths } from "../../src/bots/paths";
import { otherScratchHomes, watchScratchFolders } from "../../src/mount/scratch-homes";
import { createEmbeddedSessionHost, embeddedVersionCheck, EMBEDDED_SHUTDOWN_BUDGET_MS } from "../../src/runtime-sdk/embedded";
import { BotSessionDriver } from "../../src/runtime-sdk/turn-loop/driver";

const temps: string[] = [];
afterAll(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });

const MARK = "WALKSTOP-MARKER";

function control(): TurnControl {
  const ac = new AbortController();
  return { origin: "user", signal: ac.signal, onFold: () => () => {}, record: () => {} } as unknown as TurnControl;
}
const user = (text: string): TurnInput => ({ from: "user", text, device: "d_1", sentAt: Date.now(), clientMessageId: crypto.randomUUID() });
const results = (end: { text?: string }) => JSON.parse(end.text ?? "[]") as { name: string | null; isError: boolean; content: string }[];

test("a bot's Glob and Grep from the person's home never list another scratch's home/ (one made after its Worker started included), and still find the rest", async () => {
  const unavailable = embeddedVersionCheck();
  if (unavailable !== undefined) throw new Error(`the embedded runtime is unavailable, so no session can run: ${unavailable.message}`);
  const userHome = realpathSync(mkdtempSync(join(tmpdir(), "walk-stops-real-")));
  temps.push(userHome);
  const mossHome = join(userHome, "MossData");
  const put = (path: string) => { mkdirSync(join(path, ".."), { recursive: true }); writeFileSync(path, `${MARK} ${path}\n`); };
  // What a search from the person's home should find.
  put(join(userHome, "Projects", "notes.marker"));
  // Another bot's scratch, there before the session starts; this bot's own.
  put(join(mossHome, "scratch", "sol", "home", "Studio", "theirs.marker"));
  const paths = botPaths(mossHome, "luna");
  mkdirSync(paths.scratch, { recursive: true });
  const host = createEmbeddedSessionHost({ home: mossHome, walkStops: (roots) => otherScratchHomes(mossHome, roots) });
  // As the daemon: a scratch folder made pushes the stops to every live Worker.
  let pushes = 0;
  const stopWatching = watchScratchFolders(mossHome, () => { void host.refreshProtectedPaths?.()?.then(() => { pushes++; }); });
  const bot: EffectiveBot = { id: "luna", name: "Luna", instructions: "You are Luna.", model: "winter-test/calls", modelFrom: "user", userLayer: [] };
  const ctx: BotSessionContext = {
    botId: "luna", sessionId: "b_luna", kind: "bot", computer: "Studio", paths,
    caller: { kind: "session", sessionId: "b_luna", sessionKind: "bot", bot: "luna" },
    current: () => bot, memoryBlock: () => "<memory>\nnothing yet\n</memory>", mayAct: () => true, whenMayAct: async () => {}, cacheCold: () => false,
  };
  const driver = new BotSessionDriver(ctx, {
    home: mossHome, spawn: (o, perCommand) => host.spawn(o, perCommand),
    canUseTool: () => async (_name, input) => ({ behavior: "allow", updatedInput: input as Record<string, unknown> }),
    sandbox: () => ({ enabled: false }), stopGraceMs: 5_000, log: () => {},
  });
  const q = JSON.stringify;
  const searches = [
    `CALL Glossary ${q({ load: ["Glob", "Grep"] })}`,
    `CALL Glob ${q({ pattern: "**/*.marker", path: userHome })}`,
    `CALL Grep ${q({ pattern: MARK, path: userHome, output_mode: "files_with_matches" })}`,
  ];
  try {
    const first = results(await driver.turn(user(searches.join("\n")), control()));
    const glob1 = first.find((x) => x.name === "Glob")?.content ?? "";
    const grep1 = first.find((x) => x.name === "Grep")?.content ?? "";
    expect(glob1).toContain("notes.marker");
    expect(grep1).toContain("notes.marker");
    for (const r of [glob1, grep1]) expect(r).not.toContain("theirs.marker");
    // Another bot made AFTER this session's Worker started: its home/ holds a file at once.
    put(join(mossHome, "scratch", "nova", "home", "Studio", "later.marker"));
    for (let i = 0; i < 150 && pushes === 0; i++) await Bun.sleep(20);
    expect(pushes).toBeGreaterThan(0);
    const second = results(await driver.turn(user([...searches, `CALL Read ${q({ file_path: join(mossHome, "scratch", "nova", "home", "Studio", "later.marker") })}`].join("\n")), control()));
    const glob2 = second.find((x) => x.name === "Glob")?.content ?? "";
    const grep2 = second.find((x) => x.name === "Grep")?.content ?? "";
    console.log(`walk-stops-real: turn 2 Glob lines ${glob2.split("\n").filter((l) => l.includes(".marker")).length}, Grep finds notes ${grep2.includes("notes.marker")}, later ${grep2.includes("later.marker")}, theirs ${grep2.includes("theirs.marker")}`);
    expect(glob2).toContain("notes.marker");
    expect(grep2).toContain("notes.marker");
    for (const r of [glob2, grep2]) for (const f of ["theirs.marker", "later.marker"]) expect(r).not.toContain(f);
    // The file itself is readable to this session: only the stops kept the searches out.
    expect(second.find((x) => x.name === "Read")?.content ?? "").toContain(MARK);
  } finally {
    stopWatching();
    await driver.stop();
    await host.shutdown(EMBEDDED_SHUTDOWN_BUDGET_MS);
  }
}, 120_000);
