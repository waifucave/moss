// The bot's sandbox draw kept for the turn it was drawn for (fence/draw-cache.ts): the turn start draws afresh, the file-tool
// permission checks of the turn reuse that draw while every settings input is the same, and a change to any of them is in
// the very next check. Ordinary rows: what the check answers, and how many times the draw ran.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Card, Level, Os } from "@waifucave/moss-protocol";
import { MossApprovalBroker } from "../../src/approvals/broker";
import { botApprovalCheck, fileToolCheckOptions } from "../../src/approvals/bot-check";
import { pathsClassOnDisk } from "../../src/approvals/ordinary-paths";
import type { BotSessionContext } from "../../src/bots/service";
import { FakeClock } from "../../src/contracts/fakes/clock";
import { botSandboxDraws } from "../../src/fence/draw-cache";
import { MossFence } from "../../src/fence/fence";
import { liveMounts } from "../../src/fence/live-mounts";
import { setEntryRecords } from "../../src/mount/entry-records";

const os: Os = process.platform === "win32" ? "windows" : process.platform === "darwin" ? "macos" : "linux";
const temps: string[] = [];
afterAll(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });

function world() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "draw-cache-")));
  temps.push(base);
  const user = join(base, "u"), temp = join(base, "t"), moss = join(user, ".moss"), outside = join(base, "outside"), dev = join(user, "Documents", "dev");
  const scratch = join(moss, "scratch", "luna"), root = join(moss, "bots", "luna");
  for (const d of [scratch, root, join(user, "Documents"), dev, temp, outside]) mkdirSync(d, { recursive: true });
  const fence = new MossFence({ home: user, mossHome: moss, temp });
  const ctx = {
    botId: "luna", sessionId: "s1", kind: "bot", computer: "Studio", paths: { scratch, root },
    caller: { kind: "session", sessionId: "s1", sessionKind: "bot", bot: "luna" },
  } as unknown as BotSessionContext;
  const s = { level: "ask-risky" as Level, grants: [] as string[] };
  const draws = botSandboxDraws<BotSessionContext>({ fence, levelOf: () => s.level, grantedWrite: () => s.grants, pathFolders: () => [], windows: false });
  const folderClass = (paths: readonly string[]) => pathsClassOnDisk(paths, { home: user, os, mossHome: moss, pathFolders: [] });
  const broker = new MossApprovalBroker({ clock: new FakeClock(), levels: () => s.level, localComputer: "Studio", pathClass: folderClass, reviewer: async () => "safe" });
  const cards: Card[] = [];
  broker.watch((e) => {
    if (e.type !== "requested") return;
    cards.push(e.card);
    void broker.answer(e.card.id, { optionId: "deny", hash: e.card.hash, proof: { via: "sealed-frame", frame: broker.frameChannel(e.card.id)!, input: "click", at: 1 } }, { role: "app" });
  });
  const check = botApprovalCheck(broker, fileToolCheckOptions({
    userHome: user, userHomeReal: user, mossHome: moss, localComputer: "Studio", fence, os, levelOf: () => s.level, folderClass,
    sandboxOf: (c) => draws.reuse(c),
  }))(ctx, () => "user");
  const write = (file: string) => check("Write", { file_path: file, content: "x" }, { signal: new AbortController().signal, toolUseID: "t", requestId: "r" } as never);
  return { user, scratch, outside, dev, fence, s, ctx, draws, cards, write };
}

describe("the turn's draw is reused by its file-tool checks", () => {
  test("two file-tool checks in one turn draw once, and the turn start's draw is the one they use", async () => {
    const w = world();
    w.draws.fresh(w.ctx);
    expect(w.draws.draws).toBe(1);
    expect((await w.write(join(w.scratch, "a.txt")))?.behavior).toBe("allow");
    expect((await w.write(join(w.scratch, "b.txt")))?.behavior).toBe("allow");
    expect(w.draws.draws).toBe(1);
  });

  test("the next turn start draws again", () => {
    const w = world();
    w.draws.fresh(w.ctx);
    w.draws.fresh(w.ctx);
    expect(w.draws.draws).toBe(2);
  });

  test("a folder made in the home after a turn started is in the draw of the next turn start", () => {
    const w = world();
    w.s.level = "accept-edits";
    const before = w.draws.fresh(w.ctx).filesystem?.allowWrite ?? [];
    mkdirSync(join(w.user, "Projects"));
    expect(w.draws.reuse(w.ctx).filesystem?.allowWrite).toEqual(before);
    expect(w.draws.fresh(w.ctx).filesystem?.allowWrite).toContain(join(w.user, "Projects"));
    expect(w.draws.reuse(w.ctx).filesystem?.allowWrite).toContain(join(w.user, "Projects"));
  });

  test("a session whose turn has not started is drawn at each check, nothing kept", () => {
    const w = world();
    w.draws.reuse(w.ctx);
    w.draws.reuse(w.ctx);
    expect(w.draws.draws).toBe(2);
  });

  test("a session's kept draw is dropped when the session ends", () => {
    const w = world();
    w.draws.fresh(w.ctx);
    w.draws.reuse(w.ctx);
    expect(w.draws.draws).toBe(1);
    w.draws.drop(w.ctx.sessionId);
    w.draws.reuse(w.ctx);
    w.draws.reuse(w.ctx);
    expect(w.draws.draws).toBe(3);
  });

  test("the draw handed out is what a plain draw gives, and a caller changing it changes nothing kept", () => {
    const w = world();
    w.s.level = "accept-edits";
    const first = w.draws.fresh(w.ctx);
    expect(first).toEqual(w.draws.uncached(w.ctx));
    first.filesystem!.allowWrite!.push("/elsewhere");
    const second = w.draws.reuse(w.ctx);
    expect(second.filesystem!.allowWrite).not.toContain("/elsewhere");
    second.filesystem!.denyWrite!.length = 0;
    expect(w.draws.reuse(w.ctx).filesystem!.denyWrite!.length).toBeGreaterThan(0);
    expect(w.draws.reuse(w.ctx)).toEqual(w.draws.uncached(w.ctx));
  });
});

/** The check after a change drew again, and the draw it used is the one a plain draw gives now. */
function drewAgain(w: ReturnType<typeof world>, before: number) {
  expect(w.draws.draws).toBe(before + 1);
  const kept = w.draws.reuse(w.ctx);
  expect(w.draws.draws).toBe(before + 1);
  expect(kept).toEqual(w.draws.uncached(w.ctx));
}

describe("a change to a settings input is seen by the very next check", () => {
  test("a grant change during a session", async () => {
    const w = world();
    w.s.level = "accept-edits";
    w.draws.fresh(w.ctx);
    expect((await w.write(join(w.outside, "a.txt")))?.behavior).toBe("deny");
    let before = w.draws.draws;
    w.s.grants = [w.outside];
    expect((await w.write(join(w.outside, "a.txt")))?.behavior).toBe("allow");
    drewAgain(w, before);
    expect(w.draws.reuse(w.ctx).filesystem?.allowWrite).toContain(w.outside);
    before = w.draws.draws;
    w.s.grants = [];
    expect((await w.write(join(w.outside, "a.txt")))?.behavior).toBe("deny");
    drewAgain(w, before);
    expect(w.draws.reuse(w.ctx).filesystem?.allowWrite).not.toContain(w.outside);
  });

  test("a level change during a session", async () => {
    const w = world();
    w.s.level = "accept-edits";
    w.s.grants = [w.outside];
    w.draws.fresh(w.ctx);
    expect((await w.write(join(w.outside, "a.txt")))?.behavior).toBe("allow");
    const wide = w.draws.reuse(w.ctx).filesystem?.allowWrite ?? [];
    expect(wide).toContain(join(w.user, "Documents"));
    let before = w.draws.draws;
    w.s.level = "ask-risky";
    await w.write(join(w.scratch, "a.txt"));
    drewAgain(w, before);
    const narrow = w.draws.reuse(w.ctx).filesystem?.allowWrite ?? [];
    expect(narrow).not.toContain(join(w.user, "Documents"));
    before = w.draws.draws;
    w.s.level = "read-only";
    expect((await w.write(join(w.outside, "a.txt")))?.behavior).toBe("deny");
    drewAgain(w, before);
    before = w.draws.draws;
    w.s.level = "accept-edits";
    expect((await w.write(join(w.outside, "a.txt")))?.behavior).toBe("allow");
    drewAgain(w, before);
    expect(w.draws.reuse(w.ctx).filesystem?.allowWrite).toEqual(wide);
  });

  test("a fence policy change", async () => {
    const w = world();
    w.s.level = "accept-edits";
    w.draws.fresh(w.ctx);
    expect((await w.write(join(w.dev, "a.txt")))?.behavior).toBe("allow");
    let before = w.draws.draws;
    w.fence.addDevFolder(w.dev);
    expect((await w.write(join(w.dev, "a.txt")))?.behavior).toBe("deny");
    drewAgain(w, before);
    expect(w.draws.reuse(w.ctx).filesystem?.denyWrite).toContain(w.dev);
    before = w.draws.draws;
    w.fence.removeDevFolder(w.dev);
    expect((await w.write(join(w.dev, "a.txt")))?.behavior).toBe("allow");
    drewAgain(w, before);
    expect(w.draws.reuse(w.ctx).filesystem?.denyWrite).not.toContain(w.dev);
  });

  test("a live mount made or gone, and the engine's records of the bots and sessions", () => {
    const w = world();
    w.draws.fresh(w.ctx);
    let before = w.draws.draws;
    const point = join(w.scratch, "home", "Other");
    liveMounts.add({ point, computer: "Other", session: "s1" });
    try {
      w.draws.reuse(w.ctx);
      expect(w.draws.draws).toBe(before + 1);
    } finally { liveMounts.remove(point); }
    w.draws.reuse(w.ctx);
    expect(w.draws.draws).toBe(before + 2);
    w.draws.reuse(w.ctx);
    expect(w.draws.draws).toBe(before + 2);
    const bots = ["luna"];
    setEntryRecords({ bots: () => bots, sessions: () => [] }, { draw: true });
    try {
      w.draws.reuse(w.ctx);
      before = w.draws.draws;
      w.draws.reuse(w.ctx);
      expect(w.draws.draws).toBe(before);
      bots.push("zed");
      w.draws.reuse(w.ctx);
      expect(w.draws.draws).toBe(before + 1);
    } finally { setEntryRecords(undefined); }
  });
});
