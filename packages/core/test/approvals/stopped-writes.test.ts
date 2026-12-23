// A command the sandbox stopped at a folder: MOSS asks for it itself, with the checks and the card RequestAccess has, and the bot runs the command again.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Card, Level } from "@waifucave/moss-protocol";
import { MossApprovalBroker } from "../../src/approvals/broker";
import { pathsClassOnDisk } from "../../src/approvals/ordinary-paths";
import { outsideFolderVerdict } from "../../src/approvals/outside-folders";
import type { RequestAccessDeps } from "../../src/approvals/request-access";
import { SandboxGrants } from "../../src/approvals/sandbox-grants";
import { stoppedFolders, stoppedWrites, stoppedWritesOf } from "../../src/approvals/stopped-writes";
import type { BotSessionContext } from "../../src/bots/service";
import { FakeClock } from "../../src/contracts/fakes/clock";

const temps: string[] = [];
afterAll(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });

/** A home with ordinary folders and a dot-folder, a second disk beside it, and one bot's session over a real broker whose cards `say` answers. */
function world(level: Level, say: "approve" | "deny" = "approve", extra: Partial<RequestAccessDeps> = {}) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "moss-stopped-")));
  temps.push(base);
  const user = join(base, "home"), moss = join(user, ".moss"), proj = join(user, "Projects", "app"), other = join(base, "disk", "work", "proj");
  for (const d of [join(moss, "scratch", "luna"), join(proj, "dist"), join(user, "Documents"), other]) mkdirSync(d, { recursive: true });
  const pathClass = (paths: readonly string[]) => pathsClassOnDisk(paths, { home: user, os: "macos", mossHome: moss, pathFolders: [] });
  const nev = { home: user, mossHome: moss, os: "macos" as const, heldFolders: () => [], pathClass, mountPoint: () => false, foldsCase: () => false };
  const grants = new SandboxGrants({ isOrdinary: (f) => pathClass([f]) === "ordinary", isOutside: (f) => outsideFolderVerdict(f, nev).ok });
  const broker = new MossApprovalBroker({ clock: new FakeClock(), levels: () => level, localComputer: "Studio" });
  const cards: Card[] = [];
  broker.watch((e) => {
    if (e.type !== "requested") return;
    cards.push(e.card);
    void broker.answer(e.card.id, { optionId: say, hash: e.card.hash, proof: { via: "sealed-frame", frame: broker.frameChannel(e.card.id)!, input: "click", at: 1 } }, { role: "app" });
  });
  const ctx = {
    botId: "luna", sessionId: "s1", computer: "Studio", paths: { scratch: join(moss, "scratch", "luna") },
    caller: { kind: "session", sessionId: "s1", sessionKind: "bot", bot: "luna" },
  } as unknown as BotSessionContext;
  const s = stoppedWrites({ broker, grants, pathClass, home: user, mossHome: moss, levelOf: () => level, os: "macos", disk: { mountPoint: () => false, foldsCase: () => false }, ...extra }, ctx, () => "user");
  const at = (...paths: string[]) => paths.map((path) => ({ operation: "file-write-create", path }));
  const call = (command: string, o: { description?: string; canGoOn?: boolean } = {}) => ({ command, canGoOn: true, ...o });
  return { user, moss, proj, other, grants, cards, s, at, call, ctx };
}

describe("a command the sandbox stopped", () => {
  test("a folder of the person's: one card with the bot's words for the command, and after a yes the bot is told to run it again itself", async () => {
    const w = world("ask-risky");
    const r = await w.s.failed(w.call("make report", { description: "Builds the report" }), w.at(join(w.user, "Documents", "report.pdf")));
    expect(w.cards.map((c) => [c.fields.title, c.fields.reason])).toEqual([[{ type: "text", text: "Give shell commands write access" }, { type: "code", code: "Builds the report" }]]);
    expect(w.grants.folders("s1", "luna", "ask-risky")).toEqual([join(w.user, "Documents")]);
    expect(r!.say).toContain(`can write to ${join(w.user, "Documents")} now`);
    expect(r!.goOn).toContain("Run the command that needed it again yourself");
  });

  test("without a description the card shows the command", async () => {
    const w = world("ask-risky");
    await w.s.failed(w.call("touch ~/Documents/a"), w.at(join(w.user, "Documents", "a")));
    expect(w.cards[0]!.fields.reason).toEqual({ type: "code", code: "touch ~/Documents/a" });
  });

  test("a no: the refusal in plain words, no other folder of that command is asked for, and the same folder not again in this turn; in the next turn it is", async () => {
    const w = world("ask-risky", "deny");
    const writes = w.at(join(w.user, "Documents", "a"), join(w.proj, "b"));
    const r = await w.s.failed(w.call("x"), writes);
    expect(r!.goOn).toBeUndefined();
    expect(r!.say).toContain("the user declined it");
    expect(w.cards).toHaveLength(1);
    expect(await w.s.failed(w.call("x"), w.at(join(w.user, "Documents", "a")))).toBeUndefined();
    expect(w.cards).toHaveLength(1);
    w.s.turnStarted();
    await w.s.failed(w.call("x"), w.at(join(w.user, "Documents", "a")));
    expect(w.cards).toHaveLength(2);
  });

  test("a folder outside the home: at fully automatic it is open with no card, below it one card", async () => {
    const auto = world("automatic");
    const r = await auto.s.failed(auto.call("make"), auto.at(join(auto.other, "out.txt")));
    expect(auto.cards).toEqual([]);
    expect(r!.goOn).toContain(auto.other);
    expect(r!.say).toContain("tell the person in your reply");
    const asks = world("ask-risky");
    await asks.s.failed(asks.call("make"), asks.at(join(asks.other, "out.txt")));
    expect(asks.cards).toHaveLength(1);
  });

  test("a place no grant opens is refused with no card and the rule named, once a turn", async () => {
    const w = world("ask-risky");
    const r = await w.s.failed(w.call("touch ~/new.txt"), w.at(join(w.user, "new.txt")));
    expect(w.cards).toEqual([]);
    expect(r!.goOn).toBeUndefined();
    expect(r!.say).toContain("Use Write or Edit, which ask when they need to");
    expect(await w.s.failed(w.call("again"), w.at(join(w.user, "new.txt")))).toBeUndefined();
  });

  test("a folder its commands may write already: what stopped it there is protected in every folder, and the turn doesn't start over", async () => {
    const w = world("accept-edits", "approve", { writable: () => true });
    const r = await w.s.failed(w.call("x"), w.at(join(w.proj, "held.json")));
    expect(w.cards).toEqual([]);
    expect(r).toEqual({ say: `Your shell commands can write in ${w.proj}, but not to ${join(w.proj, "held.json")}: that is protected in every folder.` });
  });

  test("two commands stopped at one folder at once are one card, and both go on", async () => {
    const w = world("ask-risky");
    const both = await Promise.all([w.s.failed(w.call("a"), w.at(join(w.proj, "a"))), w.s.failed(w.call("b"), w.at(join(w.proj, "b")))]);
    expect(w.cards).toHaveLength(1);
    expect(both.map((r) => r!.goOn !== undefined)).toEqual([true, true]);
  });

  test("a turn that can't go on any more says so, and the folder is open from the next one", async () => {
    const w = world("ask-risky");
    const r = await w.s.failed(w.call("a", { canGoOn: false }), w.at(join(w.proj, "a")));
    expect(r!.goOn).toBeUndefined();
    expect(r!.say).toContain("from your next turn on");
    expect(w.grants.has("s1", "luna", w.proj, "ask-risky")).toBe(true);
  });

  test("one that ended well asks nothing; run again, it is asked for first, and not run until the bot runs it under the open folder", async () => {
    const w = world("ask-risky");
    w.s.noted("npm run build", w.at(join(w.proj, "dist", "a.js")));
    expect(w.cards).toEqual([]);
    expect(await w.s.before(w.call("ls"))).toBeUndefined();
    const r = await w.s.before(w.call("npm run build"));
    expect(w.cards).toHaveLength(1);
    expect(r!.goOn).toContain("It was not run: run it now.");
    w.s.opened();
    expect(await w.s.before(w.call("npm run build"))).toBeUndefined();
  });

  test("the next try after a no runs as it is", async () => {
    const w = world("ask-risky", "deny");
    w.s.noted("npm run build", w.at(join(w.proj, "dist", "a.js")));
    expect(await w.s.before(w.call("npm run build"))).toBeUndefined();
    expect(w.cards).toHaveLength(1);
    expect(await w.s.before(w.call("npm run build"))).toBeUndefined();
    expect(w.cards).toHaveLength(1);
  });

  test("the folders of a command's stopped writes: each once, none inside another, a missing one by the folder above it; not /dev, and not what another part explains", async () => {
    const w = world("ask-risky");
    const live = join(w.moss, "scratch", "luna", "home");
    expect(await stoppedFolders(w.at(join(w.proj, "dist", "a.js"), join(w.proj, "b"), join(w.proj, "dist", "c.js"), join(w.user, "Documents", "new", "deep", "d"), "/dev/ttys001", join(live, "Beta", "x")), [live])).toEqual([
      { folder: w.proj, path: join(w.proj, "b") },
      { folder: join(w.user, "Documents"), path: join(w.user, "Documents", "new", "deep", "d") },
    ]);
  });

  test("the runtime's field is read as data: anything not a write with a full path is left out", () => {
    expect(stoppedWritesOf({})).toEqual([]);
    expect(stoppedWritesOf({ sandbox_stopped_writes: "x" })).toEqual([]);
    expect(stoppedWritesOf({ sandbox_stopped_writes: [null, { operation: "file-write-create" }, { operation: "file-write-create", path: "rel" }, { operation: "file-write-create", path: "/a/b" }] })).toEqual([{ operation: "file-write-create", path: "/a/b" }]);
  });
});
