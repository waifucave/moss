// The owner's ruling of 2026-12-01 (lane XC's finding of 11-30): at "Accept edits" a bot's Write and Edit tools write
// without asking exactly where its shell may write at that level (the home's ordinary top-level folders, the temp and the
// bot's own folders, what RequestAccess granted); a path outside them asks on a small card (one path, no input JSON). The
// levels either side keep their answers, and the run-later and secret refusals before any card are untouched.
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

setDefaultTimeout(60_000);
const temps: string[] = [];
afterAll(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });
const os: Os = process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : "linux";

function world(level: Level, grant?: (places: Record<string, string>) => string[]) {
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
    clock: new FakeClock(), levels: () => level, localComputer: "Studio", reviewer: async () => { reviews.n++; return "safe"; },
    pathClass: (paths) => pathsClass(paths, { home: user, os, mossHome: moss, pathFolders }),
  });
  const cards: Card[] = [];
  broker.watch((e) => {
    if (e.type !== "requested") return;
    cards.push(e.card);
    void broker.answer(e.card.id, { optionId: "deny", hash: e.card.hash, proof: { via: "sealed-frame", frame: broker.frameChannel(e.card.id)!, input: "click", at: 1 } }, { role: "app" });
  });
  const classOf = (paths: readonly string[]) => pathsClassOnDisk(paths, { home: user, os, mossHome: moss, pathFolders });
  const check = botApprovalCheck(broker, {
    localComputer: "Studio", home: user, levelOf: () => level, shellRoots: () => sandboxOf().filesystem?.allowWrite ?? [],
    runsLater: (_c, path) => runsLaterPlace(path, sandboxOf().filesystem?.denyWrite ?? [], { os, userHome: user, mossHome: moss }, classOf),
  })(ctx, () => "user");
  const call = (tool: string, input: Record<string, unknown>) => check(tool, input, { signal: new AbortController().signal, toolUseID: "t1", requestId: "r1" } as never);
  return { user, places, scratch, call, cards, reviews };
}

const write = (path: string) => ["Write", { file_path: path, content: "x" }] as const;
const edit = (path: string) => ["Edit", { file_path: path, old_string: "a", new_string: "b" }] as const;

describe("at accept edits a bot's Write and Edit are tied to its shell's folders", () => {
  test("inside them: no card, as before (Documents, a project folder, its own scratch)", async () => {
    const w = world("accept-edits");
    for (const p of [join(w.places.documents, "notes.md"), join(w.places.projects, "a.ts"), join(w.scratch, "out.txt")]) {
      for (const [tool, input] of [write(p), edit(p)]) expect((await w.call(tool, input))?.behavior).toBe("allow");
    }
    expect(w.cards).toEqual([]);
  });

  test("outside them: a small card, one path, no input JSON, no reviewer first; Write and Edit alike", async () => {
    const w = world("accept-edits");
    const outside = [join(w.places.appSupport, "state.json"), join(w.places.dotConfig, "c.toml"), w.places.homeFile, join(w.places.elsewhere, "y.txt")];
    for (const p of outside) {
      for (const [tool, input] of [write(p), edit(p)]) {
        const before = w.cards.length;
        const d = await w.call(tool, input);
        expect(d?.behavior).toBe("deny"); // the test's card is answered "deny"
        expect(w.cards.length).toBe(before + 1);
        const card = w.cards[before]!;
        expect(card.fields.detail).toBeUndefined();
        expect(JSON.stringify(card.fields)).not.toContain("old_string");
        expect(card.fields.paths).toEqual({ type: "code", code: p });
        const reason = card.fields.reason;
        expect(reason?.type === "text" ? reason.text : "").toContain("outside the folders its commands may write to");
      }
    }
    expect(w.reviews.n).toBe(0);
  });

  test("a folder RequestAccess granted is inside; another outside folder still asks", async () => {
    const w = world("accept-edits", (p) => [p.elsewhere!]);
    expect((await w.call(...write(join(w.places.elsewhere, "ok.txt"))))?.behavior).toBe("allow");
    expect(w.cards.length).toBe(0);
    expect((await w.call(...write(join(w.places.dotConfig, "c.toml"))))?.behavior).toBe("deny");
    expect(w.cards.length).toBe(1);
  });

  test("the levels either side keep their answers: a dot-folder file asks the reviewer at ask-risky and runs at automatic; no accept-edits card", async () => {
    for (const level of ["ask-risky", "automatic"] as const) {
      const w = world(level);
      const d = await w.call(...write(join(w.places.dotConfig, "c.toml")));
      if (level === "automatic") { expect(d?.behavior).toBe("allow"); expect(w.cards).toEqual([]); }
      else { expect(w.reviews.n).toBe(1); expect(d?.behavior).toBe("allow"); expect(w.cards).toEqual([]); }
    }
  });

  test("a run-later place is still refused with no card, whatever the roots say", async () => {
    const w = world("accept-edits");
    const d = await w.call(...write(join(w.places.projects, ".git", "config")));
    expect(d?.behavior).toBe("deny");
    expect((d as { message: string }).message).toContain("run or apply later outside any sandbox");
    expect(w.cards).toEqual([]);
  });
});
