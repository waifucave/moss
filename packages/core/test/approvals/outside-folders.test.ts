// A bot's shell outside the home's ordinary folders (the person's decision of 2 December): another disk's project, a
// folder such as /srv/site, a dot-folder in the home. At fully automatic it is given with no card; below that, one card
// for that one folder; the NEVER-LIST refuses at every level in a sentence that says which rule. Rows run on real temp
// folders (links, `..`, case variants), judged by REAL paths; the disk reads (a mount point, a disk that ignores case)
// have seams, and the real sandboxes are in test/runtime-sdk/turn-loop/outside-folder-shell.e2e.test.ts.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Card, Level, Os } from "@waifucave/moss-protocol";
import { MossApprovalBroker } from "../../src/approvals/broker";
import { editFolderOffer } from "../../src/approvals/edit-folders";
import { outsideFolderVerdict, type OutsideDeps, type OutsideRule } from "../../src/approvals/outside-folders";
import { pathsClassOnDisk } from "../../src/approvals/ordinary-paths";
import { ruleKeyHash } from "../../src/approvals/strings";
import { darwinTest } from "../helpers/darwin-only";
import { requestAccessTool, revokeShellFolder, type RequestAccessDeps } from "../../src/approvals/request-access";
import { SandboxGrants, sandboxGrantsFile } from "../../src/approvals/sandbox-grants";
import type { BotSessionContext } from "../../src/bots/service";
import { FakeClock } from "../../src/contracts/fakes/clock";
import { liveMounts } from "../../src/fence/live-mounts";
import { peerFolderRefusal } from "../../src/fence/peer-floor";
import { MossFence } from "../../src/fence/fence";
import { botSandboxSettings, rootCovered } from "../../src/fence/sandbox-settings";

const temps: string[] = [];
afterAll(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });
const hostOs: Os = process.platform === "darwin" ? "macos" : "linux";
const posixOnly = process.platform === "win32" ? test.skip : test;

/** A user's home, a disk elsewhere (a sibling folder: `/Volumes/Work`'s stand-in) and the MOSS home inside the home. */
function world(os: "macos" | "linux" = hostOs as "macos" | "linux") {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "outside-")));
  temps.push(base);
  const user = join(base, "home"), moss = join(user, ".moss"), disk = join(base, "disk");
  for (const d of [moss, join(moss, "scratch", "luna"), join(user, "Documents"), join(user, "bin"), join(user, ".proj", "src"), join(user, ".ssh"), join(user, ".config", "tool"), join(disk, "work", "proj", "src"), join(disk, "bin"), join(base, "srv", "site")]) mkdirSync(d, { recursive: true });
  const held = [join(user, "bin"), join(disk, "bin")];
  const pathClass = (paths: readonly string[]) => pathsClassOnDisk(paths, { home: user, os, mossHome: moss, pathFolders: held });
  const deps: OutsideDeps = { home: user, mossHome: moss, os, heldFolders: () => held, pathClass, mountPoint: () => false, foldsCase: () => false };
  const ctx = { botId: "luna", sessionId: "s1", computer: "Studio", paths: { scratch: join(moss, "scratch", "luna") }, caller: { kind: "session", sessionId: "s1", sessionKind: "bot", bot: "luna" } } as unknown as BotSessionContext;
  const other = { ...ctx, botId: "nova", sessionId: "s2", caller: { kind: "session", sessionId: "s2", sessionKind: "bot", bot: "nova" } } as unknown as BotSessionContext;
  return { base, user, moss, disk, held, pathClass, deps, ctx, other };
}
const ruleOf = (real: string, deps: OutsideDeps): OutsideRule | "ok" => { const v = outsideFolderVerdict(real, deps); return v.ok ? "ok" : v.rule; };

describe("the never-list, on real paths", () => {
  test("what is given: another disk's project, a folder in /srv-like places, a dot-folder in the home", () => {
    const w = world();
    for (const f of [join(w.disk, "work", "proj"), join(w.disk, "work", "proj", "src"), join(w.base, "srv", "site"), join(w.user, ".proj"), join(w.user, ".proj", "src")]) expect([f, ruleOf(f, w.deps)]).toEqual([f, "ok"]);
  });

  test("each rule refuses with its own plain sentence", () => {
    const w = world();
    const say = (f: string) => { const v = outsideFolderVerdict(f, w.deps); return v.ok ? "" : v.say; };
    // The home itself and a folder above it.
    expect(ruleOf(w.user, w.deps)).toBe("home-or-above");
    expect(ruleOf(w.base, w.deps)).toBe("home-or-above");
    expect(say(w.user)).toContain("whole home");
    // A root, and a whole disk or volume (a mount point wherever it sits; `/Volumes/<disk>` and `/mnt/<disk>` by name).
    expect(ruleOf("/", w.deps)).toBe("root-or-disk");
    expect(ruleOf("/srv", w.deps)).toBe("root-or-disk");
    expect(ruleOf("/Volumes/Work", w.deps)).toBe("root-or-disk");
    expect(ruleOf("/mnt/disk2", w.deps)).toBe("root-or-disk");
    expect(ruleOf("/media/someone/DISK", { ...w.deps, os: "linux" })).toBe("root-or-disk");
    expect(ruleOf(join(w.disk, "work"), { ...w.deps, mountPoint: (r) => r === join(w.disk, "work") })).toBe("root-or-disk");
    expect(say("/Volumes/Work")).toContain("whole disk or volume");
    // System folders, and a folder that holds one.
    for (const f of ["/etc/no-such-folder", "/usr/local/src/x", "/System/Library/x", "/Library/Preferences/x", "/Applications/x", "/private/etc/x", "/private/var/db/x", "/var/lib/x"]) expect([f, ruleOf(f, w.deps)]).toEqual([f, "system"]);
    for (const f of ["/lib/x", "/boot/x", "/proc/x", "/run/x", "/root/x", "/snap/x"]) expect([f, ruleOf(f, { ...w.deps, os: "linux" })]).toEqual([f, "system"]);
    expect(say("/etc/no-such-folder")).toContain("system folder");
    // Another account's home.
    expect(ruleOf("/Users/someone-else/proj", w.deps)).toBe("other-account");
    expect(ruleOf("/home/someone-else/proj", { ...w.deps, os: "linux" })).toBe("other-account");
    expect(say("/Users/someone-else/proj")).toContain("another account");
    // MOSS's own home, and a folder holding it.
    expect(ruleOf(join(w.moss, "scratch"), w.deps)).toBe("moss-home");
    const deep = { ...w.deps, mossHome: join(w.base, "srv", "site", "x", ".moss") };
    mkdirSync(deep.mossHome, { recursive: true });
    expect(ruleOf(join(w.base, "srv", "site", "x"), deep)).toBe("moss-home");
    // A folder on the PATH: itself, one inside, one that holds it at its top.
    expect(ruleOf(join(w.disk, "bin"), w.deps)).toBe("path-folder");
    mkdirSync(join(w.disk, "bin", "sub"), { recursive: true });
    expect(ruleOf(join(w.disk, "bin", "sub"), w.deps)).toBe("path-folder");
    expect(ruleOf(w.disk, { ...w.deps, mountPoint: () => false })).toBe("path-folder");
    // A folder that holds a place that runs later or keeps secrets, or lies in one; Library, Applications, an app.
    expect(ruleOf(join(w.user, ".ssh"), w.deps)).toBe("protected-place");
    expect(ruleOf(join(w.user, ".config"), w.deps)).toBe("protected-place");
    mkdirSync(join(w.user, ".ssh", "keys"), { recursive: true });
    expect(ruleOf(join(w.user, ".ssh", "keys"), w.deps)).toBe("protected-place");
    mkdirSync(join(w.disk, "Some.app", "Contents"), { recursive: true });
    expect(ruleOf(join(w.disk, "Some.app", "Contents"), w.deps)).toBe("protected-place");
    mkdirSync(join(w.user, "Library", "LaunchAgents"), { recursive: true });
    if (w.deps.os === "macos") expect(ruleOf(join(w.user, "Library", "LaunchAgents"), w.deps)).toBe("protected-place");
    // A git directory, a bare repository's usual name, what a repository names for its hooks.
    mkdirSync(join(w.disk, "work", "proj", ".git", "hooks"), { recursive: true });
    mkdirSync(join(w.disk, "work", "bare.git"), { recursive: true });
    expect(ruleOf(join(w.disk, "work", "proj", ".git", "hooks"), w.deps)).toBe("git-internals");
    expect(ruleOf(join(w.disk, "work", "bare.git"), w.deps)).toBe("git-internals");
    writeFileSync(join(w.disk, "work", "proj", ".git", "config"), "[core]\n\thooksPath = tools/hooks\n");
    mkdirSync(join(w.disk, "work", "proj", "tools", "hooks"), { recursive: true });
    expect(ruleOf(join(w.disk, "work", "proj", "tools", "hooks"), w.deps)).toBe("git-internals");
    // A name with nothing there: no folder is given before it exists.
    expect(ruleOf(join(w.disk, "work", "new"), w.deps)).toBe("missing");
    // The person's own read rules always win (lane BR's list, as a hook).
    expect(ruleOf(join(w.disk, "work", "proj"), { ...w.deps, personRule: (r) => (r.endsWith("/proj") ? "Read(**/proj) is one of your rules" : undefined) })).toBe("person-rule");
    // Linux: a disk that ignores letter case can't hold `.git` by name.
    expect(ruleOf(join(w.disk, "work", "proj"), { ...w.deps, os: "linux", foldsCase: () => true })).toBe("case-folding-disk");
    expect(ruleOf(join(w.disk, "work", "proj"), { ...w.deps, os: "macos", foldsCase: () => true })).toBe("ok"); // macOS draws every name in any case
  });

  test("another computer's files shown here (a live mount) are never given", () => {
    const w = world();
    const point = join(w.disk, "work", "proj", "src");
    liveMounts.add({ point, computer: "Other", session: "s1" });
    try { expect(ruleOf(point, w.deps)).toBe("live-mount"); expect(ruleOf(join(w.disk, "work", "proj"), w.deps)).toBe("ok"); } finally { liveMounts.remove(point); }
  });

  posixOnly("a link, a second spelling or `..` never gets round it: each is judged as the place it is, or refused as not real", () => {
    const w = world();
    // A link on the person's disk pointing at the home, at MOSS's home, at /etc, and at a folder given elsewhere.
    mkdirSync(join(w.disk, "links"), { recursive: true });
    for (const [name, target] of [["to-home", w.user], ["to-moss", w.moss], ["to-etc", "/etc"], ["to-ssh", join(w.user, ".ssh")], ["to-proj", join(w.disk, "work", "proj")]] as const) symlinkSync(target, join(w.disk, "links", name));
    for (const name of ["to-home", "to-moss", "to-etc", "to-ssh", "to-proj"]) {
      const f = join(w.disk, "links", name);
      expect([name, ruleOf(f, w.deps)]).toEqual([name, "not-real"]);
    }
    expect(ruleOf(realpathSync(join(w.disk, "links", "to-home")), w.deps)).toBe("home-or-above");
    expect(ruleOf(realpathSync(join(w.disk, "links", "to-moss")), w.deps)).toBe("moss-home");
    expect(ruleOf(realpathSync(join(w.disk, "links", "to-ssh")), w.deps)).toBe("protected-place");
    // `..`, a doubled or trailing separator: another spelling is refused, never read as the folder it climbs to.
    for (const f of [`${join(w.disk, "work", "proj")}/../../..`, `${w.disk}/work//proj`, `${join(w.disk, "work", "proj")}/`, `${join(w.disk, "work")}/./proj`, "relative/folder"]) expect([f, ruleOf(f, w.deps)]).toEqual([f, "not-real"]);
    // The home reached by a path that climbs out of an allowed folder.
    expect(ruleOf(`${join(w.disk, "work", "proj")}/../../../home`, w.deps)).toBe("not-real");
  });

  darwinTest("macOS: another letter case of a never-listed place is that place (the disk takes both)", () => {
    const w = world("macos");
    const upper = w.user.replace("/home", "/HOME");
    expect(ruleOf(upper, w.deps)).toBe("home-or-above");
    expect(ruleOf(join(w.moss, "scratch").replace(".moss", ".MOSS"), w.deps)).toBe("moss-home");
    expect(ruleOf(join(w.disk, "bin").replace("/bin", "/BIN"), w.deps)).toBe("path-folder");
    expect(["system", "not-real"]).toContain(ruleOf("/ETC/ssh", w.deps)); // /ETC is /private/etc's second name where it exists: refused either way
    expect(ruleOf("/users/someone-else/x", w.deps)).toBe("other-account");
    // The data volume's own name for the home and for /etc is a second name for a place the disk already says no to.
    expect(ruleOf("/System/Volumes/Data/etc", w.deps)).toBe("system");
    // The unicode form of a name is the same name.
    mkdirSync(join(w.disk, "café"), { recursive: true });
    mkdirSync(join(w.disk, "café", "x"), { recursive: true });
    expect(["ok", "not-real"]).toContain(ruleOf(join(w.disk, "café", "x"), w.deps));
  });

  test("one notion with the file tools' folder offer: what editFolderOffer never offers, this never gives", () => {
    const w = world();
    const offer = (f: string) => editFolderOffer(join(f, "file.txt"), { home: w.user, mossHome: w.moss, pathFolders: () => w.held, os: w.deps.os, hasGit: () => false });
    for (const f of [w.user, w.base, "/", "/etc/no-such-folder", "/usr/local/src/x", "/Volumes/Work", w.moss, join(w.disk, "bin")]) {
      expect([f, offer(f)]).toEqual([f, undefined]);
      expect([f, ruleOf(f, w.deps) === "ok"]).toEqual([f, false]);
    }
    for (const f of [join(w.disk, "work", "proj"), join(w.base, "srv", "site")]) {
      expect([f, offer(f)]).toEqual([f, f]);
      expect([f, ruleOf(f, w.deps)]).toEqual([f, "ok"]);
    }
  });
});

function access(w: ReturnType<typeof world>, level: Level, o: { home?: string; grants?: SandboxGrants; extra?: Partial<RequestAccessDeps>; ctx?: BotSessionContext; os?: "macos" | "linux" } = {}) {
  const broker = new MossApprovalBroker({ clock: new FakeClock(), levels: () => level, localComputer: "Studio" });
  const grants = o.grants ?? new SandboxGrants({ home: o.home ?? w.moss, isOrdinary: (f) => w.pathClass([f]) === "ordinary", isOutside: (f) => outsideFolderVerdict(f, w.deps).ok });
  const records: string[] = [];
  const cards: Card[] = [];
  broker.watch((e) => { if (e.type === "requested") cards.push(e.card); });
  const tool = requestAccessTool({
    broker, grants, pathClass: w.pathClass, home: w.user, levelOf: () => level, os: o.os ?? (hostOs as "macos" | "linux"), mossHome: w.moss, pathFolders: () => w.held,
    record: (l) => records.push(l), disk: { mountPoint: () => false, foldsCase: () => false }, ...o.extra,
  }, o.ctx ?? w.ctx, () => "user");
  const answer = (optionId: string) => new Promise<Card>((resolve) => {
    const off = broker.watch((e) => {
      if (e.type !== "requested") return;
      off();
      void broker.answer(e.card.id, { optionId, hash: e.card.hash, proof: { via: "sealed-frame", frame: broker.frameChannel(e.card.id)!, input: "click", at: 1 } }, { role: "app" }).then(() => resolve(e.card));
    });
  });
  return { broker, grants, tool, records, cards, answer };
}

describe("RequestAccess for a folder outside the ordinary ones", () => {
  for (const os of ["macos", "linux"] as const) {
    test(`${os}: at fully automatic it is granted at once: no card, recorded, listed, revocable; and it counts only at that level`, async () => {
      const w = world(os);
      const a = access(w, "automatic", { os });
      const folder = join(w.disk, "work", "proj");
      const r = await a.tool.run({ folder, why: "build the project there" });
      expect(a.cards).toEqual([]);
      expect(r).toMatchObject({ isError: false, endTurn: { note: expect.stringContaining(folder) } });
      expect(r.text).toContain("no card is asked");
      expect(a.grants.folders("s1", "luna", "automatic")).toEqual([folder]);
      // Recorded in the log, and listed for the person.
      expect(a.records).toHaveLength(1);
      expect(a.records[0]).toContain("with no card");
      expect(a.grants.list("luna")).toEqual([{ folder, how: "auto", session: "s1" }]);
      // Not kept: a restart (another SandboxGrants over the same home) has none.
      expect(existsSync(sandboxGrantsFile(w.moss))).toBe(false);
      // A level below fully automatic, or one not known, counts only what a card answered: the folder is no longer a root.
      for (const level of ["accept-edits", "ask-risky", "ask", "read-only", undefined] as const) expect([level, a.grants.folders("s1", "luna", level)]).toEqual([level, []]);
      // Asked again at automatic: already given.
      expect((await a.tool.run({ folder, why: "again" })).text).toContain("can already write");
      // Another bot, and another conversation of the same bot, have none of it.
      expect(a.grants.folders("s2", "nova", "automatic")).toEqual([]);
      expect(a.grants.folders("s9", "luna", "automatic")).toEqual([]);
      // The person takes it back.
      expect(a.grants.revoke("luna", folder)).toBe(1);
      expect(a.grants.folders("s1", "luna", "automatic")).toEqual([]);
      expect(a.grants.list("luna")).toEqual([]);
    });

    test(`${os}: below fully automatic it is one card for that one folder; yes grants it, no does not, "always" keeps it for the bot and revoke takes it back`, async () => {
      const w = world(os);
      for (const level of ["accept-edits", "ask-risky", "ask"] as const) {
        const a = access(w, level, { os, home: w.moss });
        const folder = join(w.disk, "work", "proj");
        // A no.
        const no = a.answer("deny");
        const declined = await a.tool.run({ folder, why: "build it" });
        const card = await no;
        expect([level, declined.isError, declined.endTurn]).toEqual([level, true, undefined]);
        expect(a.grants.folders("s1", "luna", "automatic")).toEqual([]);
        // The card: small, plain, never raw JSON, naming the folder and saying it is outside the ordinary folders.
        expect(card.fields.what).toEqual({ type: "code", code: `luna wants write access to ${folder} for shell commands` });
        expect(card.fields.paths).toEqual({ type: "code", code: folder });
        const risk = card.fields.risk;
        expect(risk?.type === "text" ? risk.text : "").toContain("outside your home's ordinary folders (not in your home)");
        expect(Object.values(card.fields).every((f) => f.type === "text" || f.type === "code" || f.type === "rows")).toBe(true);
        // A yes: one conversation's, not the bot's other conversations or another bot's.
        const yes = a.answer("approve");
        const given = await a.tool.run({ folder, why: "build it" });
        await yes;
        expect(given).toMatchObject({ isError: false });
        expect(a.grants.folders("s1", "luna", level)).toEqual([folder]);
        expect(a.grants.folders("s2", "luna", level)).toEqual([]);
        expect(a.grants.folders("s2", "nova", level)).toEqual([]);
        expect(a.grants.list("luna")).toEqual([{ folder, how: "card", session: "s1" }]);
        // The card's yes is the person's: it stays when the level is anything (the grant was a person's answer).
        expect(a.grants.folders("s1", "luna", "read-only")).toEqual([folder]);
        expect(a.cards).toHaveLength(2);
      }
      // "Always": kept for the bot, across conversations and a restart, and revoked from the file too.
      const a = access(w, "ask-risky", { os, home: w.moss });
      const folder = join(w.base, "srv", "site");
      const always = a.answer("always");
      await a.tool.run({ folder, why: "serve it" });
      await always;
      expect(a.grants.folders("s5", "luna")).toEqual([folder]);
      const again = new SandboxGrants({ home: w.moss, isOrdinary: () => false, isOutside: (f) => outsideFolderVerdict(f, w.deps).ok });
      expect(again.folders("s7", "luna")).toEqual([folder]);
      expect(again.folders("s7", "nova")).toEqual([]);
      expect(JSON.parse(readFileSync(sandboxGrantsFile(w.moss), "utf8")).grants).toHaveLength(1);
      expect(again.list("luna")).toEqual([{ folder, how: "always" }]);
      expect(again.revoke("luna", folder)).toBe(1);
      expect(JSON.parse(readFileSync(sandboxGrantsFile(w.moss), "utf8")).grants).toEqual([]);
      expect(new SandboxGrants({ home: w.moss, isOrdinary: () => false, isOutside: () => true }).folders("s7", "luna")).toEqual([]);
    });
  }

  test("a card's yes after a no-card grant is the person's answer: it then holds at every level", async () => {
    const w = world();
    const grants = new SandboxGrants({ home: w.moss, isOrdinary: () => false, isOutside: (f) => outsideFolderVerdict(f, w.deps).ok });
    const folder = join(w.disk, "work", "proj");
    grants.grantFolder("s1", "luna", folder, false, "auto");
    expect(grants.folders("s1", "luna", "accept-edits")).toEqual([]);
    grants.grantFolder("s1", "luna", folder, false);
    expect(grants.folders("s1", "luna", "accept-edits")).toEqual([folder]);
  });

  test("the never-list refuses at every level with no card, in a sentence that names the rule and the way that works", async () => {
    const w = world();
    mkdirSync(join(w.disk, "work", "proj", ".git"), { recursive: true });
    const cases: [string, string][] = [
      [w.user, "whole home"], [w.base, "whole home"], ["/", "whole disk or volume"], ["/etc/no-such-folder", "system folder"], [w.moss, "MOSS's own folder"],
      [join(w.disk, "bin"), "your shells run programs from"], [join(w.user, ".ssh"), "keeps secrets"], [join(w.disk, "work", "proj", ".git"), "git repository's own folder"],
      [join(w.disk, "work", "missing"), "doesn't exist"],
    ];
    for (const level of ["automatic", "accept-edits", "ask-risky", "ask", "read-only"] as const) {
      const a = access(w, level);
      for (const [folder, words] of cases) {
        const r = await a.tool.run({ folder, why: "x" });
        expect([level, folder, r.isError, r.text]).toEqual([level, folder, true, expect.stringContaining(words)]);
        expect(r.endTurn).toBeUndefined();
      }
      expect(a.cards).toEqual([]);
      expect(a.records).toEqual([]);
      expect(a.grants.list("luna")).toEqual([]);
    }
    // A link to a folder that is given elsewhere is that folder's real path: judged as it, never as the link.
    if (process.platform !== "win32") {
      symlinkSync(w.user, join(w.disk, "work", "homelink"));
      const a = access(w, "automatic");
      expect((await a.tool.run({ folder: join(w.disk, "work", "homelink"), why: "x" })).text).toContain("whole home");
      expect(a.grants.folders("s1", "luna", "automatic")).toEqual([]);
    }
  });

  test("a person's own read rule wins: a folder the hook refuses is refused at automatic too", async () => {
    const w = world();
    const a = access(w, "automatic", { extra: { personRule: (r) => (r.includes("/work/") ? "Read(**/work/**)" : undefined) } });
    const r = await a.tool.run({ folder: join(w.disk, "work", "proj"), why: "x" });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("your own read rules");
    expect(a.grants.folders("s1", "luna", "automatic")).toEqual([]);
  });

  test("a read-only computer asks no one and grants nothing; no MOSS home known: nothing outside is given", async () => {
    const w = world();
    const a = access(w, "read-only");
    const r = await a.tool.run({ folder: join(w.disk, "work", "proj"), why: "x" });
    expect(r.isError).toBe(true);
    expect(a.grants.folders("s1", "luna", "read-only")).toEqual([]);
    const b = access(w, "automatic", { extra: { mossHome: undefined } });
    expect((await b.tool.run({ folder: join(w.disk, "work", "proj"), why: "x" })).isError).toBe(true);
    expect(b.grants.folders("s1", "luna", "automatic")).toEqual([]);
  });

  test("Windows is another lane's: nothing outside the ordinary folders is given there", async () => {
    const w = world();
    const broker = new MossApprovalBroker({ clock: new FakeClock(), levels: () => "automatic", localComputer: "Studio" });
    const grants = new SandboxGrants({ isOrdinary: () => false, isOutside: () => true });
    const tool = requestAccessTool({ broker, grants, pathClass: w.pathClass, home: w.user, levelOf: () => "automatic", os: "windows", mossHome: w.moss }, w.ctx, () => "user");
    const r = await tool.run({ folder: join(w.disk, "work", "proj"), why: "x" });
    expect(r).toMatchObject({ isError: true, text: expect.stringContaining("never get write access") });
    expect(grants.folders("s1", "luna", "automatic")).toEqual([]);
  });

  test("another computer's command still gets no folder outside the ordinary ones (the peer floor's rule is unchanged)", () => {
    const w = world();
    for (const f of [join(w.disk, "work", "proj"), join(w.base, "srv", "site"), join(w.user, ".proj")]) {
      const why = peerFolderRefusal(f, { userHome: w.user, mossHome: w.moss, os: w.deps.os, pathFolders: w.held });
      expect([f, why === undefined]).toEqual([f, false]);
    }
  });
});

describe("a grant is looked at again at every draw", () => {
  test("a folder that later joins the PATH, becomes a link, or goes is dropped; the sandbox draws it with the shell's holds", async () => {
    const w = world();
    const held: string[] = [...w.held];
    const deps: OutsideDeps = { ...w.deps, heldFolders: () => held, pathClass: (p) => pathsClassOnDisk(p, { home: w.user, os: w.deps.os, mossHome: w.moss, pathFolders: held }) };
    const grants = new SandboxGrants({ isOrdinary: () => false, isOutside: (f) => outsideFolderVerdict(f, deps).ok });
    const a = join(w.disk, "work", "proj"), b = join(w.base, "srv", "site"), c = join(w.user, ".proj");
    for (const f of [a, b, c]) grants.grantFolder("s1", "luna", f, false);
    expect(grants.folders("s1", "luna")).toEqual([a, b, c]);
    mkdirSync(join(a, "src", "deep"), { recursive: true });
    held.push(join(a, "src", "deep")); // a folder of programs now on the PATH inside it, not at its top: the folder is still given, with that folder held
    expect(grants.folders("s1", "luna")).toContain(a);
    held.push(b); // the folder itself on the PATH now
    expect(grants.folders("s1", "luna")).toEqual([a, c]);
    // The sandbox draws the grants as roots with the held names under them and the PATH folder inside held.
    const fence = new MossFence({ home: w.user, mossHome: w.moss, temp: join(w.user, "tmp") });
    for (const level of ["accept-edits", "ask-risky"] as const) {
      const s = botSandboxSettings(fence.forCaller(w.ctx.caller).policy(), { mossHome: w.moss, userHome: w.user, level, ownFolders: [w.ctx.paths.scratch], grantedWrite: grants.folders("s1", "luna"), pathFolders: held, os: w.deps.os });
      const roots = s.filesystem?.allowWrite ?? [];
      expect([level, roots.includes(a), roots.includes(c)]).toEqual([level, true, true]);
      const denies = s.filesystem?.denyWrite ?? [];
      expect(rootCovered(join(a, "x", ".git", "hooks", "pre-commit"), denies, w.deps.os)).toBe(true);
      expect(rootCovered(join(a, ".vscode", "tasks.json"), denies, w.deps.os)).toBe(true);
      expect(rootCovered(join(a, "src", "deep", "tool"), denies, w.deps.os)).toBe(true); // the PATH folder inside it
      expect(rootCovered(join(a, "notes.txt"), denies, w.deps.os)).toBe(false);
      expect(rootCovered(join(c, "notes.txt"), denies, w.deps.os)).toBe(false);
      expect(rootCovered(join(w.user, ".ssh", "id"), denies, w.deps.os)).toBe(true);
    }
    rmSync(a, { recursive: true, force: true });
    expect(grants.folders("s1", "luna")).toEqual([c]);
  });
});

describe("taking a shell folder back", () => {
  test("revokeShellFolder drops the grant and asks the broker to forget the saved rule of that folder for that bot only", () => {
    const w = world();
    const folder = join(w.base, "srv", "site");
    const grants = new SandboxGrants({ home: w.moss, isOrdinary: () => false, isOutside: (f) => outsideFolderVerdict(f, w.deps).ok });
    grants.grantFolder("s1", "luna", folder, true);
    const forgot: [string, string][] = [];
    const broker = { forgetSaved: (hash: string, bot: string) => { forgot.push([hash, bot]); return 1; } };
    expect(revokeShellFolder({ grants, broker }, "nova", folder)).toEqual({ grants: 0, rules: 1 });
    expect(grants.folders("s1", "luna")).toEqual([folder]);
    expect(revokeShellFolder({ grants, broker }, "luna", folder)).toEqual({ grants: 2, rules: 1 });
    expect(grants.folders("s1", "luna")).toEqual([]);
    expect(forgot.map(([, b]) => b)).toEqual(["nova", "luna"]);
    expect(forgot[1]![0]).toBe(ruleKeyHash(`access:write(${folder})`));
  });
});
