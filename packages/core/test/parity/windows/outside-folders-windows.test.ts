// Windows: a folder outside the home through RequestAccess, as on macOS and Linux (2 December decision, extended to Windows):
// at fully automatic it is granted at once with no card; below that, one card for that one folder; the never-list refuses at
// every level (a key folder, a PATH folder, a tool home, the home, a whole disk) in a sentence that names the rule. Windows
// only: the rows judge real temp folders by their real Windows paths. The POSIX rows are in outside-folders.test.ts.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, win32 } from "node:path";
import type { Card, Level } from "@waifucave/moss-protocol";
import { MossApprovalBroker } from "../../../src/approvals/broker";
import { outsideFolderVerdict, type OutsideDeps } from "../../../src/approvals/outside-folders";
import { pathsClassOnDisk } from "../../../src/approvals/ordinary-paths";
import { requestAccessTool } from "../../../src/approvals/request-access";
import { SandboxGrants } from "../../../src/approvals/sandbox-grants";
import type { BotSessionContext } from "../../../src/bots/service";
import { FakeClock } from "../../../src/contracts/fakes/clock";

const temps: string[] = [];
afterAll(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });

describe.skipIf(process.platform !== "win32")("Windows: a folder outside the home through RequestAccess, as on macOS and Linux", () => {
  function winWorld() {
    const base = realpathSync.native(mkdtempSync(join(tmpdir(), "outside-win-")));
    temps.push(base);
    const user = join(base, "home"), moss = join(user, ".moss"), disk = join(base, "disk");
    for (const d of [moss, join(moss, "scratch", "luna"), join(user, "Documents"), join(user, ".ssh"), join(disk, "work", "proj", "src"), join(disk, "bin"), join(disk, "jdk"), join(user, "AppData", "Local")]) mkdirSync(d, { recursive: true });
    writeFileSync(join(user, ".ssh", "id_ed25519"), "key");
    const held = [join(disk, "bin")];
    const toolHome = join(disk, "jdk");
    const pathClass = (paths: readonly string[]) => pathsClassOnDisk(paths, { home: user, os: "windows", mossHome: moss, pathFolders: held });
    const deps: OutsideDeps = { home: user, mossHome: moss, os: "windows", heldFolders: () => [...held, toolHome], pathClass, mountPoint: () => false };
    const ctx = { botId: "luna", sessionId: "s1", computer: "Studio", paths: { scratch: join(moss, "scratch", "luna") }, caller: { kind: "session", sessionId: "s1", sessionKind: "bot", bot: "luna" } } as unknown as BotSessionContext;
    return { base, user, moss, disk, held, toolHome, pathClass, deps, ctx };
  }
  function winAccess(w: ReturnType<typeof winWorld>, level: Level) {
    const broker = new MossApprovalBroker({ clock: new FakeClock(), levels: () => level, localComputer: "Studio" });
    const grants = new SandboxGrants({ home: w.moss, isOrdinary: (f) => w.pathClass([f]) === "ordinary", isOutside: (f) => outsideFolderVerdict(f, w.deps).ok });
    const records: string[] = [];
    const cards: Card[] = [];
    broker.watch((e) => { if (e.type === "requested") cards.push(e.card); });
    const tool = requestAccessTool({
      broker, grants, pathClass: w.pathClass, home: w.user, levelOf: () => level, os: "windows", mossHome: w.moss,
      pathFolders: () => w.held, heldFolders: () => [...w.held, w.toolHome],
      record: (l) => records.push(l), disk: { mountPoint: () => false },
    }, w.ctx, () => "user");
    const answer = (optionId: string) => new Promise<Card>((resolve) => {
      const off = broker.watch((e) => {
        if (e.type !== "requested") return;
        off();
        void broker.answer(e.card.id, { optionId, hash: e.card.hash, proof: { via: "sealed-frame", frame: broker.frameChannel(e.card.id)!, input: "click", at: 1 } }, { role: "app" }).then(() => resolve(e.card));
      });
    });
    return { broker, grants, tool, records, cards, answer };
  }

  test("a folder outside the home is granted at fully automatic, with no card", async () => {
    const w = winWorld();
    const a = winAccess(w, "automatic");
    const folder = join(w.disk, "work", "proj");
    const r = await a.tool.run({ folder, why: "build the project there" });
    expect(a.cards).toEqual([]);
    expect(r).toMatchObject({ isError: false, endTurn: { note: expect.stringContaining(folder) } });
    expect(r.text).toContain("no card is asked");
    expect(a.grants.folders("s1", "luna", "automatic")).toEqual([folder]);
    expect(a.records[0]).toContain("with no card");
    expect(a.grants.folders("s1", "luna", "accept-edits")).toEqual([]);
  });

  test("below fully automatic it asks with a card: no does not grant, yes grants for that conversation", async () => {
    const w = winWorld();
    const folder = join(w.disk, "work", "proj");
    for (const level of ["accept-edits", "ask-risky"] as const) {
      const a = winAccess(w, level);
      const no = a.answer("deny");
      const declined = await a.tool.run({ folder, why: "build it" });
      await no;
      expect([level, declined.isError]).toEqual([level, true]);
      expect(a.grants.folders("s1", "luna", level)).toEqual([]);
      const yes = a.answer("approve");
      const given = await a.tool.run({ folder, why: "build it" });
      await yes;
      expect(given).toMatchObject({ isError: false });
      expect(a.grants.folders("s1", "luna", level)).toEqual([folder]);
      expect(a.cards).toHaveLength(2);
    }
  });

  test("a key folder, a PATH folder and a tool home are still refused, with no card", async () => {
    const w = winWorld();
    for (const level of ["automatic", "ask-risky"] as const) {
      const a = winAccess(w, level);
      const cases: [string, string][] = [
        [join(w.user, ".ssh"), "keeps secrets"],
        [join(w.user, "AppData", "Local"), "AppData"],
        [join(w.disk, "bin"), "run programs from"],
        [w.toolHome, "run programs from"],
        [w.user, "whole home"],
        [win32.parse(w.disk).root, "whole disk"],
      ];
      for (const [folder, words] of cases) {
        const r = await a.tool.run({ folder, why: "x" });
        expect([level, folder, r.isError, r.text]).toEqual([level, folder, true, expect.stringContaining(words)]);
      }
      expect(a.cards).toEqual([]);
      expect(a.grants.list("luna")).toEqual([]);
    }
  });

  test("the verdict: another disk's project is ok; the home, a disk's top, a system folder and a git folder are refused", () => {
    const w = winWorld();
    expect(outsideFolderVerdict(join(w.disk, "work", "proj"), w.deps)).toEqual({ ok: true });
    expect(outsideFolderVerdict(join(w.disk, "work", "proj", "src"), w.deps)).toEqual({ ok: true });
    mkdirSync(join(w.disk, "work", "proj", ".git"), { recursive: true });
    const rule = (f: string) => { const v = outsideFolderVerdict(f, w.deps); return v.ok ? "ok" : v.rule; };
    expect(rule(w.user)).toBe("home-or-above");
    expect(rule(win32.parse(w.disk).root)).toBe("root-or-disk");
    expect(rule(join(w.disk, "bin"))).toBe("path-folder");
    expect(rule(w.toolHome)).toBe("path-folder");
    expect(rule(join(w.disk, "work", "proj", ".git"))).toBe("git-internals");
    expect(rule(join(w.user, win32.join("AppData", "Local")))).toBe("protected-place");
    expect(rule(join(w.disk, "work", "missing"))).toBe("missing");
  });
});
