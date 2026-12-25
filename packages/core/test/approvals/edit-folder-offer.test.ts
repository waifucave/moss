// The card for an edit outside the shell's folders at accept edits offers, first, "Let it work in <folder>" (the file's folder, or its repository's top): the file tools then write there with no
// card for the rest of the conversation, one card in place of one per edit. "Just this file" is the second answer and denies stay. Nothing else is relaxed: the secret, run-later, held and
// fenced refusals run per path before the level, and the shell is given nothing (the shell's roots are its sandbox's).
// (A session held to its drawn folders, as on a system whose levels open nothing, `fence/open-level.ts`: `opensOn` says so to the broker.)
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Card, Level, Os } from "@waifucave/moss-protocol";
import { MossApprovalBroker } from "../../src/approvals/broker";
import { botApprovalCheck, runsLaterPlace } from "../../src/approvals/bot-check";
import { pathsClass, pathsClassOnDisk } from "../../src/approvals/ordinary-paths";
import { FakeClock } from "../../src/contracts/fakes/clock";
import { MossFence } from "../../src/fence/fence";
import { botSandboxSettings } from "../../src/fence/sandbox-settings";
import type { BotSessionContext } from "../../src/bots/service";
import { EditFolderGrants, editFolderOffer, endGrantsWhenSessionStops, shortFolder } from "../../src/approvals/edit-folders";

setDefaultTimeout(60_000);
const temps: string[] = [];
afterAll(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });
const os: Os = process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : "linux";

function world(level: Level, answerWith: () => string = () => "deny") {
  const grant = undefined as ((places: Record<string, string>) => string[]) | undefined;
  const user = realpathSync(mkdtempSync(join(tmpdir(), "accept-edits-roots-")));
  temps.push(user);
  const outside = realpathSync(mkdtempSync(join(tmpdir(), "accept-edits-elsewhere-")));
  temps.push(outside);
  const moss = join(user, ".moss");
  const scratch = join(moss, "scratch", "luna");
  const places = {
    documents: join(user, "Documents"), projects: join(user, "Projects", "app"), appSupport: join(user, "Library", "Application Support", "Other"),
    dotConfig: join(user, ".config", "tool"), homeFile: join(user, "top.txt"), elsewhere: join(outside, "x"),
  };
  for (const d of [scratch, places.documents, places.projects, places.appSupport, places.dotConfig, places.elsewhere]) mkdirSync(d, { recursive: true });
  writeFileSync(join(places.documents, "notes.md"), "ordinary");
  const ctx = {
    botId: "luna", sessionId: "s1", computer: "Studio", level, paths: { scratch, root: join(moss, "bots", "luna") },
    caller: { kind: "session", sessionId: "s1", sessionKind: "bot", bot: "luna" },
  } as unknown as BotSessionContext;
  const fence = new MossFence({ home: user, mossHome: moss, temp: join(user, "tmp") });
  const pathFolders = [join(user, ".local", "bin")];
  const sandboxOf = () => botSandboxSettings(fence.forCaller(ctx.caller).policy(), { mossHome: moss, userHome: user, level, ownFolders: [scratch], grantedWrite: grant?.(places) ?? [], pathFolders });
  const reviews = { n: 0 };
  const broker = new MossApprovalBroker({
    clock: new FakeClock(), levels: () => level, localComputer: "Studio", opensOn: () => "windows", reviewer: async () => { reviews.n++; return "safe"; },
    pathClass: (paths) => pathsClass(paths, { home: user, os, mossHome: moss, pathFolders }),
  });
  const cards: Card[] = [];
  broker.watch((e) => {
    if (e.type !== "requested") return;
    cards.push(e.card);
    void broker.answer(e.card.id, { optionId: answerWith(), hash: e.card.hash, proof: { via: "sealed-frame", frame: broker.frameChannel(e.card.id)!, input: "click", at: 1 } }, { role: "app" });
  });
  const classOf = (paths: readonly string[]) => pathsClassOnDisk(paths, { home: user, os, mossHome: moss, pathFolders });
  const grants = new EditFolderGrants();
  const check = botApprovalCheck(broker, {
    editFolders: {
      has: (c, real) => grants.has(c.sessionId, c.botId, real, os),
      offer: (_c, real) => editFolderOffer(real, { home: user, mossHome: moss, pathFolders: () => pathFolders, os }),
      grant: (c, folder) => grants.grant(c.sessionId, c.botId, folder),
    },
    localComputer: "Studio", home: user, levelOf: () => level, shellRoots: () => sandboxOf().filesystem?.allowWrite ?? [],
    runsLater: (_c, path) => runsLaterPlace(path, sandboxOf().filesystem?.denyWrite ?? [], { os, userHome: user, mossHome: moss }, classOf),
  })(ctx, () => "user");
  const call = (tool: string, input: Record<string, unknown>) => check(tool, input, { signal: new AbortController().signal, toolUseID: "t1", requestId: "r1" } as never);
  return { user, outside, places, scratch, call, cards, reviews, grants };
}

const write = (path: string) => ["Write", { file_path: path, content: "x" }] as const;
const edit = (path: string) => ["Edit", { file_path: path, old_string: "a", new_string: "b" }] as const;
const optionsOf = (c: Card) => c.options.map((o) => `${o.id}:${o.kind}`);

describe("the card for an edit outside the shell's folders offers the folder first", () => {
  test("three answers in order, naming the folder and the environment; the folder is the file's own here", async () => {
    const w = world("accept-edits");
    const file = join(w.places.elsewhere, "y.txt");
    await w.call(...write(file));
    const card = w.cards[0]!;
    expect(optionsOf(card)).toEqual(["once:approve", "folder:approve", "deny:deny"]);
    expect(card.options[0]!.label).toEqual("Just this file");
    expect(card.options[1]!.label).toEqual(`Any file in ${shortFolder(w.places.elsewhere)}`);
    const reason = card.fields.reason;
    expect(reason?.type === "text" ? reason.text : "").toContain("on Studio");
    expect(reason?.type === "text" ? reason.text : "").toContain(`change files in ${w.places.elsewhere} until this conversation ends or MOSS restarts`);
    expect(card.fields.detail).toBeUndefined();
    expect(w.reviews.n).toBe(0);
  });
  test("the folder answer: this edit runs and the rest in that folder (and below it) run with no card, in this conversation only; a sibling folder still asks", async () => {
    const w = world("accept-edits", () => "folder");
    expect((await w.call(...write(join(w.places.elsewhere, "y.txt"))))?.behavior).toBe("allow");
    expect(w.cards.length).toBe(1);
    for (const p of [join(w.places.elsewhere, "z.txt"), join(w.places.elsewhere, "sub", "deep.txt")]) expect((await w.call(...edit(p)))?.behavior).toBe("allow");
    expect(w.cards.length).toBe(1);
    expect(w.grants.folders("s1", "luna")).toEqual([w.places.elsewhere]);
    expect(w.grants.folders("other-session", "luna")).toEqual([]);
    expect((await w.call(...write(join(w.outside, "sibling.txt"))))?.behavior).toBe("allow"); // asks, and this world answers folder again
    expect(w.cards.length).toBe(2);
  });
  test("just this change: this edit runs and the next asks again; deny runs nothing and grants nothing", async () => {
    const once = world("accept-edits", () => "once");
    expect((await once.call(...write(join(once.places.elsewhere, "a.txt"))))?.behavior).toBe("allow");
    expect((await once.call(...write(join(once.places.elsewhere, "b.txt"))))?.behavior).toBe("allow");
    expect(once.cards.length).toBe(2);
    expect(once.grants.folders("s1", "luna")).toEqual([]);
    const no = world("accept-edits");
    expect((await no.call(...write(join(no.places.elsewhere, "a.txt"))))?.behavior).toBe("deny");
    expect(no.grants.folders("s1", "luna")).toEqual([]);
  });
  test("the places that stay refused stay refused, grant or no grant: a .git or a secret place gets no card", async () => {
    const w = world("accept-edits", () => "folder");
    await w.call(...write(join(w.places.elsewhere, "y.txt")));
    mkdirSync(join(w.places.elsewhere, ".git"), { recursive: true });
    const d = await w.call(...write(join(w.places.elsewhere, ".git", "config")));
    expect(d?.behavior).toBe("deny");
    expect(w.cards.length).toBe(1);
  });
  test("other levels have no folder card: ask-risky and automatic are as before", async () => {
    for (const level of ["ask-risky", "automatic"] as const) {
      const w = world(level, () => "folder");
      await w.call(...write(join(w.places.elsewhere, "y.txt")));
      expect(w.cards.flatMap((c) => c.options.map((o) => o.id)).includes("folder")).toBe(false);
    }
  });
});

describe("the label's folder keeps its end", () => {
  test("the last two parts, the beginning elided; a short one whole", () => {
    expect(shortFolder("/srv/work/proj")).toBe("…/work/proj");
    expect(shortFolder("/Volumes/Work/deep/er/proj")).toBe("…/er/proj");
    expect(shortFolder("/srv/proj")).toBe("/srv/proj");
  });
});

describe("the grant's life", () => {
  test("it ends with its conversation (a resumed one asks again), and is never another session's: a side thread has its own session id", () => {
    const g = new EditFolderGrants();
    g.grant("main-1", "luna", "/srv/proj");
    expect(g.has("main-1", "luna", "/srv/proj/a.ts", "linux")).toBe(true);
    expect(g.has("side-thread-7", "luna", "/srv/proj/a.ts", "linux")).toBe(false);
    expect(g.has("main-1", "other-bot", "/srv/proj/a.ts", "linux")).toBe(false);
    g.end("main-1");
    expect(g.has("main-1", "luna", "/srv/proj/a.ts", "linux")).toBe(false);
  });
});

describe("the daemon's hook", () => {
  test("a session that stops or fails ends its grants; a running one's stay", () => {
    let fire: (v: { id: string; status: string }) => void = () => {};
    const host = { watch: (fn: (v: { id: string; status: string }) => void) => { fire = fn; return () => {}; } };
    const g = new EditFolderGrants();
    endGrantsWhenSessionStops(host, g);
    g.grant("s1", "luna", "/srv/proj");
    g.grant("s2", "luna", "/srv/proj");
    fire({ id: "s1", status: "running" });
    expect(g.has("s1", "luna", "/srv/proj/a.ts", "linux")).toBe(true);
    fire({ id: "s1", status: "stopped" });
    expect(g.has("s1", "luna", "/srv/proj/a.ts", "linux")).toBe(false);
    fire({ id: "s2", status: "failed" });
    expect(g.has("s2", "luna", "/srv/proj/a.ts", "linux")).toBe(false);
  });
});

describe("the folder a card offers", () => {
  const deps = (over: Record<string, unknown> = {}) => ({ home: "/home/u", mossHome: "/home/u/.moss", pathFolders: () => ["/home/u/.local/bin"], os: "linux" as const, hasGit: () => false, ...over });
  test("the repository's top when the file is inside one, else the file's folder", () => {
    expect(editFolderOffer("/srv/app/src/a.ts", deps({ hasGit: (f: string) => f === "/srv/app" }))).toBe("/srv/app");
    expect(editFolderOffer("/srv/app/src/a.ts", deps())).toBe("/srv/app/src");
    expect(editFolderOffer("/srv/app/src/a.ts", deps({ hasGit: (f: string) => f === "/srv/app" || f === "/srv/app/src" }))).toBe("/srv/app/src"); // the nearest repository
    expect(editFolderOffer("/home/u/.config/tool/c.toml", deps())).toBe("/home/u/.config/tool");
  });
  test("never the home or above it, a filesystem root or a top-level folder, a whole volume, a system folder or one above it, the MOSS home or a PATH folder", () => {
    for (const f of ["/home/u/top.txt", "/home/a.txt", "/a.txt", "/srv/a.txt", "/Volumes/Disk/a.txt", "/mnt/disk/a.txt", "/etc/hosts", "/usr/local/x.conf", "/etc/nginx/n.conf", "/var/lib/x/y", "/home/u/.moss/scratch/a", "/home/u/.local/bin/tool", "/home/u/.local/bin/sub/t"]) {
      expect([f, editFolderOffer(f, deps())]).toEqual([f, undefined]);
    }
    expect(editFolderOffer("/Volumes/Disk/proj/a.txt", deps())).toBe("/Volumes/Disk/proj");
    expect(editFolderOffer("/srv/www/a.txt", deps({ hasGit: (f: string) => f === "/srv" }))).toBe("/srv/www"); // a root-level repository top is never taken
  });
  test("a repository top that is the home is never taken: the file's own folder is offered when it qualifies", () => {
    expect(editFolderOffer("/home/u/.config/tool/c.toml", deps({ hasGit: (f: string) => f === "/home/u" }))).toBe("/home/u/.config/tool");
  });
  test("a direct child of the home is no project unless it is a repository's top; a dot-folder directly under the home never; one level further is fine", () => {
    expect(editFolderOffer("/home/u/Developer/a.ts", deps())).toBeUndefined();
    expect(editFolderOffer("/home/u/Developer/a.ts", deps({ hasGit: (f: string) => f === "/home/u/Developer" }))).toBe("/home/u/Developer");
    expect(editFolderOffer("/home/u/.config/a.toml", deps({ hasGit: (f: string) => f === "/home/u/.config" }))).toBeUndefined();
    expect(editFolderOffer("/home/u/.config/myapp/a.toml", deps())).toBe("/home/u/.config/myapp");
    expect(editFolderOffer("/home/u/Developer/proj/a.ts", deps())).toBe("/home/u/Developer/proj");
  });
  test("Windows system folders are never offered", () => {
    const w = { os: "windows" as const, home: "C:\\Users\\u", mossHome: "C:\\Users\\u\\.moss", pathFolders: () => [], hasGit: () => false };
    expect(editFolderOffer("C:\\Windows\\System32\\drivers\\x.sys", w)).toBeUndefined();
    expect(editFolderOffer("D:\\Program Files\\App\\x.cfg", w)).toBeUndefined();
    expect(editFolderOffer("D:\\work\\proj\\x.cfg", w)).toBe("D:\\work\\proj");
  });
  test("a long folder's label is cut at its start, with an ellipsis", () => {
    const long = `/srv/${"a".repeat(150)}/proj`;
    const short = shortFolder(long);
    expect(short.startsWith("…")).toBe(true);
    expect(short.endsWith("/proj")).toBe(true);
    expect(short.length).toBeLessThanOrEqual(101);
  });
  test("a name with a control character is never offered", () => {
    expect(editFolderOffer("/srv/we\u0007ird/a.txt", deps())).toBeUndefined();
  });
});
