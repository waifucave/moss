// The display on while a bot or an agent uses this environment's apps or screen: woken before the act, held through the call and a moment after, let
// go then; and what a locked screen answers (screen/display.ts, approvals/screen-lock.ts). The helper is a stand-in: no display is touched.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AppAccess, type AccessAsker, type AccessQuestion, type AccessRow } from "../../src/approvals/app-access";
import { declinedLine, lockedLine, namesScreen, ScreenLock, unlockedLine } from "../../src/approvals/screen-lock";
import { displayProcess, startDisplayHelper } from "../../src/screen/binary";
import { DisplayKeeper, type DisplayHelperSays, type DisplayOptions } from "../../src/screen/display";

let stops: (() => void)[] = [];
afterEach(() => { for (const s of stops.splice(0)) s(); });
const until = async (ok: () => boolean, what: string): Promise<void> => {
  const end = Date.now() + 5_000;
  while (!ok()) { if (Date.now() > end) throw new Error(`timed out waiting for ${what}`); await Bun.sleep(5); }
};

/** A display that goes off by itself unless a helper holds it. */
class FakeScreen {
  on = false;
  locked = false;
  has = true;
  starts = 0;
  looks = 0;
  running = 0;
  silent = false;
  says: DisplayHelperSays | undefined;
  start = async (says: DisplayHelperSays) => {
    this.starts++;
    this.running++;
    this.says = says;
    const look = () => {
      this.looks++;
      if (this.silent) return;
      this.on = this.has;
      says.line(JSON.stringify({ ev: "screen", awake: this.on, locked: this.on && this.locked }));
    };
    queueMicrotask(look);
    return { look: () => queueMicrotask(look), end: () => { this.running--; queueMicrotask(() => says.gone()); } };
  };
  unlock(): void { this.locked = false; this.says!.line(JSON.stringify({ ev: "unlocked" })); }
}

function keeper(screen: FakeScreen, o: Partial<DisplayOptions> = {}): { d: DisplayKeeper; heard: [string, boolean][] } {
  const heard: [string, boolean][] = [];
  const d = new DisplayKeeper({ start: screen.start, unlocked: (s, really) => heard.push([s, really]), betweenMs: 40, afterMs: 10, ...o });
  stops.push(() => d.close());
  return { d, heard };
}

describe("the display while it is needed", () => {
  test("it is on when the act goes on, stays on through the call however long, and is let go a moment after", async () => {
    const screen = new FakeScreen(), { d } = keeper(screen);
    expect(await d.need("s_a")).toBe("on");
    expect(screen.on).toBe(true);
    await Bun.sleep(120);
    expect(screen.running).toBe(1);
    d.callOver("s_a");
    await Bun.sleep(5);
    expect(screen.running).toBe(1);
    await until(() => screen.running === 0, "the display to be let go");
  });

  test("a display that went off between two calls is woken again by the next one", async () => {
    const screen = new FakeScreen(), { d } = keeper(screen);
    await d.need("s_a");
    d.callOver("s_a");
    await until(() => screen.running === 0, "the display to be let go");
    screen.on = false;
    expect([await d.need("s_a"), screen.on, screen.starts]).toEqual(["on", true, 2]);
  });

  test("a display that went off during the call is woken before the next act of it", async () => {
    const screen = new FakeScreen(), { d } = keeper(screen);
    await d.need("s_a");
    screen.on = false;
    expect([await d.need("s_a"), screen.on, screen.starts]).toEqual(["on", true, 1]);
  });

  test("two conversations share one helper, and it goes with the last of them", async () => {
    const screen = new FakeScreen(), { d } = keeper(screen);
    expect(await Promise.all([d.need("s_a"), d.need("s_b")])).toEqual(["on", "on"]);
    d.ended("s_a");
    await Bun.sleep(60);
    expect([screen.starts, screen.running]).toEqual([1, 1]);
    d.ended("s_b");
    await until(() => screen.running === 0, "the display to be let go");
  });

  test("an environment with no display, no helper, or one that doesn't answer lets the act go on, and isn't asked at every act", async () => {
    const none = new FakeScreen(); none.has = false;
    const a = keeper(none).d;
    expect([await a.need("s_a"), await a.need("s_a"), none.looks]).toEqual(["none", "none", 1]);
    expect(await keeper(none, { start: async () => undefined }).d.need("s_a")).toBe("none");
    expect(await keeper(none, { start: async () => { throw new Error("no such program"); } }).d.need("s_a")).toBe("none");
    const mute = new FakeScreen(); mute.silent = true;
    expect(await keeper(mute, { answerMs: 20 }).d.need("s_a")).toBe("none");
    expect(mute.running).toBe(0);
  });

  test("stopped while it is needed (macOS's permission window opened), it ends at once, and the next act has it again", async () => {
    const screen = new FakeScreen(), { d } = keeper(screen);
    await d.need("s_a");
    d.stop();
    await until(() => screen.running === 0, "the helper to end");
    expect([await d.need("s_a"), screen.starts]).toEqual(["on", 2]);
  });

  test("the helper's own process: it answers a look, and ends when it is let go", async () => {
    const program = join(mkdtempSync(join(tmpdir(), "moss-display-")), "helper.ts");
    writeFileSync(program, `const say = () => console.log(JSON.stringify({ ev: "screen", awake: true, locked: false })); say(); for await (const _ of console) say();`);
    let gone = 0;
    const lines: string[] = [];
    const h = displayProcess([process.execPath, program], { PATH: process.env.PATH ?? "" }, { line: (l) => lines.push(l), gone: () => { gone++; } });
    await until(() => lines.length === 1, "its first look");
    h.look();
    await until(() => lines.length === 2, "the second");
    h.end();
    await until(() => gone === 1, "its end");
    expect(await startDisplayHelper({ line: () => undefined, gone: () => undefined }, { platform: "darwin", execPath: "/nowhere/moss-core", realpath: (p) => p, exists: () => false })).toBeUndefined();
  });
});

describe("a locked screen", () => {
  const question = (id = "com.apple.TextEdit"): AccessQuestion => ({ version: 1, kind: "app", id, name: "TextEdit", action: "click", session: "s_a" });
  function access(screen: FakeScreen, behind?: () => boolean): { access: AppAccess; acted: string[]; told: [string, string][]; waits: (string | undefined)[]; lock: ScreenLock; d: DisplayKeeper } {
    const rows: AccessRow[] = [{ id: "com.apple.TextEdit", kind: "app", name: "TextEdit", answer: "always", at: 1 }, { id: "browser-extension", kind: "app", name: "Chrome", answer: "always", at: 1 }, { id: "com.apple.Mail", kind: "app", name: "Mail", answer: "refuse", at: 1 }];
    const acted: string[] = [], told: [string, string][] = [], waits: (string | undefined)[] = [];
    const { d } = keeper(screen, { unlocked: (s, really) => lock.unlocked(s, really) });
    const lock = new ScreenLock({ display: d, computer: () => "Studio", tell: (s, t) => told.push([s, t]), waits: (_s, c) => waits.push(c), ...(behind === undefined ? {} : { behind }) });
    return { d, lock, acted, told, waits, access: new AppAccess({ store: { load: () => rows, save: () => undefined }, broker: () => undefined, computer: () => "Studio", now: () => 1, ready: (q, who, waitMs) => lock.ready(q.id, who, waitMs, q.kind === "app" && q.locked === true), acted: (q) => acted.push(q.id) }) };
  }
  const who: AccessAsker = { session: "s_a", waits: true };

  test("the act is refused in one line, the conversation waits, and hears once when the person has unlocked it", async () => {
    const screen = new FakeScreen(); screen.locked = true;
    const t = access(screen);
    expect(await t.access.ask(question(), who)).toEqual({ refused: lockedLine("Studio", true) });
    expect([t.acted, t.waits, t.told]).toEqual([[], ["Studio"], []]);
    await Bun.sleep(60);
    expect(screen.running).toBe(1);
    screen.unlock();
    expect([t.waits, t.told]).toEqual([["Studio", undefined], [["s_a", unlockedLine("Studio")]]]);
    expect(await t.access.ask(question(), who)).toBe("accept");
    expect(t.acted).toEqual(["com.apple.TextEdit"]);
  });

  test("an app the person refused wakes no display, nor does their own browser through its extension, which works behind the lock", async () => {
    const screen = new FakeScreen(); screen.locked = true;
    const t = access(screen);
    expect([await t.access.ask(question("com.apple.Mail"), who), await t.access.ask(question("browser-extension"), who), screen.starts]).toEqual(["decline", "accept", 0]);
  });

  test("a routine's own run is told what it can't do, and nothing waits", async () => {
    const screen = new FakeScreen(); screen.locked = true;
    const t = access(screen);
    expect(await t.access.ask(question(), { ...who, quiet: true })).toEqual({ refused: lockedLine("Studio", false) });
    expect(t.waits).toEqual([]);
    await until(() => screen.running === 0, "the helper to end");
  });

  test("a conversation of another environment shows it and hears it there; one of an older MOSS is told what it can't do", async () => {
    const screen = new FakeScreen(); screen.locked = true;
    const t = access(screen), there: [boolean, string | undefined][] = [];
    const far: AccessAsker = { session: "peer:d:s_a", waits: true, there: { ask: async () => undefined, close: () => undefined, lock: (w, r) => there.push([w, r]) } };
    expect(await t.access.ask(question(), far)).toEqual({ refused: lockedLine("Studio", true) });
    expect(await t.access.ask(question(), { ...far, session: "peer:e:s_b", there: { ask: async () => undefined, close: () => undefined } })).toEqual({ refused: lockedLine("Studio", false) });
    screen.unlock();
    expect([there, t.told, t.waits]).toEqual([[[true, undefined], [false, "unlocked"]], [], []]);
  });

  test("a conversation that ended waits no longer, and the helper goes with it", async () => {
    const screen = new FakeScreen(); screen.locked = true;
    const t = access(screen);
    await t.access.ask(question(), who);
    t.lock.sessionEnded("s_a");
    await until(() => screen.running === 0, "the helper to end");
    expect(t.told).toEqual([]);
  });

  describe("what works behind the lock", () => {
    /** An app looked at, as OpenSky asks for it while the screen is locked. */
    const looks = (id?: string): AccessQuestion => ({ ...question(id), action: "get_app_state", locked: true });

    test("an allowed app is looked at with the display on through the call; nothing waits, and no unlocking is asked for", async () => {
      const screen = new FakeScreen(); screen.locked = true;
      const t = access(screen, () => true);
      expect(await t.access.ask(looks(), who)).toBe("accept");
      await Bun.sleep(60);
      expect([screen.on, screen.running, t.acted, t.waits]).toEqual([true, 1, ["com.apple.TextEdit"], []]);
      t.d.callOver("s_a");
      await until(() => screen.running === 0, "the helper to end");
    });

    test("any other act is refused, and the line says what still works and what doesn't", async () => {
      const screen = new FakeScreen(); screen.locked = true;
      const t = access(screen, () => true);
      const said = await t.access.ask(question(), who) as { refused: string };
      expect(said).toEqual({ refused: lockedLine("Studio", true, true) });
      expect(said.refused).toContain("you can still look at an app you may use");
      expect(said.refused).toContain("nothing inside a window can be read, clicked or typed in, so don't try again");
      expect(await t.access.ask(looks(), who)).toBe("accept");
      expect(declinedLine("Studio", true)).toContain("press an item in its menus");
    });

    test("an app the person refused stays refused, one never asked about asks, and read-only only looks", async () => {
      const screen = new FakeScreen(); screen.locked = true;
      const t = access(screen, () => true);
      expect([await t.access.ask(looks("com.apple.Mail"), who), await t.access.ask(looks("com.apple.Notes"), who), screen.starts]).toEqual(["decline", "cancel", 0]);
      t.access.judged("s_a", "read-only");
      expect([await t.access.ask({ ...looks(), action: "click" }, who), await t.access.ask(looks(), who)]).toEqual(["decline", "accept"]);
    });

    test("with the switch off, and for the mouse and keyboard, it is refused as before", async () => {
      const screen = new FakeScreen(); screen.locked = true;
      let on = false;
      const t = access(screen, () => on);
      expect(await t.access.ask(looks(), who)).toEqual({ refused: lockedLine("Studio", true) });
      on = true;
      expect(await t.access.ask(looks(), who)).toBe("accept");
      expect(await t.access.ask({ ...looks("foreground"), kind: "foreground", app: { id: "com.apple.TextEdit", name: "TextEdit" } }, who)).toEqual({ refused: lockedLine("Studio", true, true) });
    });
  });

  test("a call that names the screen itself is known by its code; a tab's screenshot is not one", () => {
    expect(["await cua.screen.getScreenshot({})", "const s = cua\n  .screen; s.click([1, 2])", "tab.screenshot()", "cua.screenshots", "", undefined].map(namesScreen)).toEqual([true, true, false, false, false, false]);
  });
});
