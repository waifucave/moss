// The shell's open panels as log lines (ui/shell-trail.ts): a changed list logs once, an unchanged report logs nothing, a press the shell
// took logs its own line, a bad id or an unknown reason word is dropped, and every line is one the file keeps as it is.
import { describe, expect, test } from "bun:test";
import { fileLine } from "../src/main/file-log";
import { cleanTrail, trailLines, type TrailSeen } from "../src/main/ui/shell-trail";

const state = (open: string[], tab = { kind: "agent", id: "code-1" }) => ({ tab, panels: { open } });

describe("the shell's panel lines", () => {
  test("a changed list logs once; the same report again logs nothing", () => {
    const a = trailLines(1, undefined, state(["session", "office#sheets"]), cleanTrail({ n: 0, kind: "coding" }));
    expect(a.lines).toEqual(["shell: w1 coding panels open: session, office#sheets"]);
    const b = trailLines(1, a.seen, state(["session", "office#sheets"]), cleanTrail({ n: 0, kind: "coding" }));
    expect(b.lines).toEqual([]);
  });

  test("a quiet window with nothing open logs nothing", () => {
    expect(trailLines(1, undefined, state([]), cleanTrail({ n: 0 })).lines).toEqual([]);
  });

  test("a press the shell took logs its line, then the list it made, with the reason when a panel left", () => {
    let seen: TrailSeen | undefined = trailLines(1, undefined, state(["office#sheets"]), cleanTrail({ n: 0, kind: "coding" })).seen;
    const pressed = trailLines(1, seen, state([]), cleanTrail({ n: 1, kind: "coding", why: "press", press: { id: "office#sheets", to: "closed" } }));
    expect(pressed.lines).toEqual(["shell: w1 press on the bar: office#sheets -> closed", "shell: w1 coding panels open: none (closed by the person's press)"]);
    seen = pressed.seen;
    const opened = trailLines(1, seen, state(["office#sheets"]), cleanTrail({ n: 2, kind: "coding", press: { id: "office#sheets", to: "open" } }));
    expect(opened.lines).toEqual(["shell: w1 press on the bar: office#sheets -> open", "shell: w1 coding panels open: office#sheets"]);
  });

  test("the shell's own rule, a third panel and a plugin's request each say their words", () => {
    const open2 = trailLines(1, undefined, state(["terminal", "office#sheets"]), cleanTrail({ n: 0, kind: "coding" })).seen;
    expect(trailLines(1, open2, state(["office#sheets"]), cleanTrail({ n: 1, kind: "coding", why: "filler" })).lines).toEqual(["shell: w1 coding panels open: office#sheets (closed: its filler is missing)"]);
    expect(trailLines(1, open2, state(["office#sheets", "browser"]), cleanTrail({ n: 1, kind: "coding", why: "pushed" })).lines).toEqual(["shell: w1 coding panels open: office#sheets, browser (closed: a third panel pushed it out)"]);
    expect(trailLines(1, open2, state([]), cleanTrail({ n: 1, kind: "coding", why: "plugin" })).lines).toEqual(["shell: w1 coding panels open: none (closed by a plugin's request)"]);
  });

  test("a tab change says so, whatever the last reason was", () => {
    const seen = trailLines(1, undefined, state(["office#sheets"]), cleanTrail({ n: 3, kind: "coding", why: "filler" })).seen;
    const away = trailLines(1, seen, state([], { kind: "plugins", id: undefined } as never), cleanTrail({ n: 3 }));
    expect(away.lines).toEqual(["shell: w1 no session panels open: none (the tab changed)"]);
  });

  test("a bad panel id, an unknown reason word and an unknown kind are dropped, not logged", () => {
    expect(cleanTrail({ n: 1, kind: "Secret kind", why: "because I said so", press: { id: "My Panel!", to: "open" } })).toEqual({ n: 1 });
    expect(cleanTrail({ n: "1" })).toBeUndefined();
    const r = trailLines(1, undefined, state(["office#sheets", "Not A Panel", "x".repeat(300)]), cleanTrail({ n: 0 }));
    expect(r.lines).toEqual(["shell: w1 no session panels open: office#sheets"]);
  });

  test("every line is one the file keeps as it is", () => {
    const seen = trailLines(1, undefined, state(["terminal", "office#sheets"]), cleanTrail({ n: 0, kind: "coding" })).seen;
    const lines = [
      ...trailLines(1, undefined, state(["session", "office/media#panel"]), cleanTrail({ n: 0, kind: "coding" })).lines,
      ...trailLines(12, seen, state(["office#sheets"]), cleanTrail({ n: 1, kind: "coding", why: "press", press: { id: "terminal", to: "closed" } })).lines,
    ];
    expect(lines.length).toBe(3);
    for (const l of lines) expect(fileLine(l)).toBe(l);
  });
});
