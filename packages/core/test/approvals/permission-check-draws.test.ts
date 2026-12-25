// How much work one file-tool permission check does (lane L4-P): the session's sandbox is drawn once for everything the
// check judges before the broker (the run-later places, the fence, the shell's roots at accept edits), the fence's fenced
// set is worked out once for that, and nothing of either is kept past the check: not for the next call, and not while the
// check waits on the broker's answer (a card), so a level or grant changed meanwhile is in the next draw.
// What the check answers is the decision table's (permission-decision-table.test.ts); this file counts the work only.
// (A session held to its drawn folders, as on a system whose levels open nothing, `fence/open-level.ts`: `opensOn` says so to the broker.)
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Card, Level, Os } from "@waifucave/moss-protocol";
import { MossApprovalBroker } from "../../src/approvals/broker";
import { botApprovalCheck, fileToolCheckOptions, inOneCheck } from "../../src/approvals/bot-check";
import { pathsClassOnDisk } from "../../src/approvals/ordinary-paths";
import type { BotSessionContext } from "../../src/bots/service";
import { FakeClock } from "../../src/contracts/fakes/clock";
import { canonicalPath } from "../../src/fence/canonical";
import { MossFence } from "../../src/fence/fence";
import { botSandboxSettings } from "../../src/fence/sandbox-settings";

const os: Os = process.platform === "win32" ? "windows" : process.platform === "darwin" ? "macos" : "linux";
const temps: string[] = [];
afterAll(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });

function world(onCard?: (card: Card, answer: (optionId: string) => void) => void) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "l4p-draws-")));
  temps.push(base);
  const user = join(base, "u"), temp = join(base, "t"), moss = join(user, ".moss"), outside = join(base, "outside");
  const scratch = join(moss, "scratch", "luna"), root = join(moss, "bots", "luna");
  for (const d of [scratch, root, join(user, "Documents"), join(user, ".config", "tool"), temp, outside]) mkdirSync(d, { recursive: true });
  let canon = 0;
  const fence = new MossFence({ home: user, mossHome: moss, temp, canonical: (p) => { canon++; return canonicalPath(p); } });
  const ctx = {
    botId: "luna", sessionId: "s1", kind: "bot", computer: "Studio", paths: { scratch, root },
    caller: { kind: "session", sessionId: "s1", sessionKind: "bot", bot: "luna" },
  } as unknown as BotSessionContext;
  const s = { level: "ask-risky" as Level, draws: 0, grants: [] as string[] };
  const folderClass = (paths: readonly string[]) => pathsClassOnDisk(paths, { home: user, os, mossHome: moss, pathFolders: [] });
  const broker = new MossApprovalBroker({ clock: new FakeClock(), levels: () => s.level, localComputer: "Studio", opensOn: () => "windows", pathClass: folderClass, reviewer: async () => "safe" });
  const cards: Card[] = [];
  broker.watch((e) => {
    if (e.type !== "requested") return;
    cards.push(e.card);
    const answer = (optionId: string) => void broker.answer(e.card.id, { optionId, hash: e.card.hash, proof: { via: "sealed-frame", frame: broker.frameChannel(e.card.id)!, input: "click", at: 1 } }, { role: "app" });
    if (onCard !== undefined) onCard(e.card, answer);
    else answer("deny");
  });
  const check = botApprovalCheck(broker, fileToolCheckOptions({
    userHome: user, userHomeReal: user, mossHome: moss, localComputer: "Studio", fence, os, levelOf: () => s.level, folderClass,
    sandboxOf: (c) => {
      s.draws++;
      return botSandboxSettings(fence.forCaller(c.caller).policy(), { mossHome: fence.mossHome, userHome: fence.home, level: s.level, grantedWrite: s.grants, ownFolders: [scratch, root], pathFolders: [] });
    },
  }))(ctx, () => "user");
  const call = (tool: string, input: Record<string, unknown>) => check(tool, input, { signal: new AbortController().signal, toolUseID: "t", requestId: "r" } as never);
  return { user, scratch, outside, fence, s, cards, call, canon: () => canon };
}

describe("one file-tool check draws the session's sandbox once", () => {
  test("a Write named by a relative path (two paths to judge) draws once; so does an Edit by its real path", async () => {
    const w = world();
    expect((await w.call("Write", { file_path: "rel.txt", content: "x" }))?.behavior).toBe("allow");
    expect(w.s.draws).toBe(1);
    w.s.draws = 0;
    expect((await w.call("Edit", { file_path: join(w.user, "Documents", "a.md"), old_string: "a", new_string: "b" }))?.behavior).toBe("allow");
    expect(w.s.draws).toBe(1);
  });

  test("at accept edits the run-later places and the shell's roots come from one draw", async () => {
    const w = world();
    w.s.level = "accept-edits";
    expect((await w.call("Write", { file_path: join(w.user, "Documents", "a.md"), content: "x" }))?.behavior).toBe("allow");
    expect(w.s.draws).toBe(1);
    w.s.draws = 0;
    expect((await w.call("Write", { file_path: join(w.user, ".config", "tool", "c.toml"), content: "x" }))?.behavior).toBe("deny");
    expect(w.cards.length).toBe(1);
    expect(w.s.draws).toBe(1);
  });

  test("the next call draws again: nothing of one check is kept for the next", async () => {
    const w = world();
    for (let i = 0; i < 3; i++) await w.call("Write", { file_path: join(w.scratch, `f${i}.txt`), content: "x" });
    expect(w.s.draws).toBe(3);
  });
});

describe("while a check waits on a card, nothing it drew is kept", () => {
  test("a grant and a level changed while a card waits are seen by a check that runs meanwhile and by the next one", async () => {
    const seen: string[] = [];
    let w!: ReturnType<typeof world>;
    w = world((card, answer) => {
      // The first card waits here; meanwhile the person grants the folder and other checks run.
      if (seen.length > 0) { answer("deny"); return; }
      seen.push("card");
      // The fenced set is worked out afresh: no check's scope is open while its card waits.
      expect(w.fence.fencedSet()).not.toBe(w.fence.fencedSet());
      w.s.grants = [w.outside];
      void w.call("Write", { file_path: join(w.outside, "b.txt"), content: "x" }).then((d) => {
        seen.push(`granted meanwhile: ${d?.behavior}`);
        w.s.level = "read-only";
        return w.call("Write", { file_path: join(w.outside, "c.txt"), content: "x" });
      }).then((d) => {
        seen.push(`read-only meanwhile: ${d?.behavior}`);
        w.s.level = "accept-edits";
        answer("deny");
      });
    });
    w.s.level = "accept-edits";
    const first = await w.call("Write", { file_path: join(w.outside, "a.txt"), content: "x" });
    expect(first?.behavior).toBe("deny");
    expect(seen).toEqual(["card", "granted meanwhile: allow", "read-only meanwhile: deny"]);
    expect((await w.call("Write", { file_path: join(w.outside, "a.txt"), content: "x" }))?.behavior).toBe("allow");
    w.s.grants = [];
    expect((await w.call("Write", { file_path: join(w.outside, "a.txt"), content: "x" }))?.behavior).toBe("deny");
    expect(w.cards.length).toBe(2);
  });
});

describe("the fence's fenced set inside one check", () => {
  test("worked out once however often it is asked for inside one, and again after it", () => {
    const w = world();
    const at0 = w.canon();
    w.fence.fencedSet();
    const one = w.canon() - at0;
    expect(one).toBeGreaterThan(0);
    const at1 = w.canon();
    const caller = { kind: "session", sessionId: "s1", sessionKind: "bot", bot: "luna" } as never;
    const sets = inOneCheck(w.fence, () => [w.fence.fencedSet(), w.fence.fencedSet(), (w.fence.forCaller(caller).policy(), w.fence.fencedSet())]);
    expect(w.canon() - at1).toBe(one);
    expect(sets[0]).toBe(sets[1]);
    expect(sets[1]).toBe(sets[2]);
    const at2 = w.canon();
    const after = w.fence.fencedSet();
    expect(w.canon() - at2).toBe(one);
    expect(after).not.toBe(sets[0]);
    expect(after).toEqual(sets[0]!);
  });

  test("a scope opened inside an open one is that one; ending a scope twice ends it once", () => {
    const w = world();
    const outer = inOneCheck(w.fence, () => [w.fence.fencedSet(), inOneCheck(w.fence, () => w.fence.fencedSet())]);
    expect(outer[0]).toBe(outer[1]);
    const end = w.fence.beginOneFencedSet();
    const a = w.fence.fencedSet();
    const endInner = w.fence.beginOneFencedSet();
    endInner();
    endInner();
    expect(w.fence.fencedSet()).toBe(a);
    end();
    expect(w.fence.fencedSet()).not.toBe(a);
    expect(inOneCheck(undefined, () => 7)).toBe(7);
  });
});
