import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { END_LABEL, endOfFailure, endOfSession, failureEndWhenIdle, modelEnds, privateLine, projectLeadHint, turnRunning } from "../src/session-words";
import { inControl, limitLine, numbersLine, relayLine, sessionLine } from "../src/screen-viewer/numbers";
import { setWindowStrings } from "../src/ui/bridge";
import type { SessionView } from "../src/views";

const STATUSES: SessionView["status"][] = ["starting", "ready", "prompting", "cancelling", "idle", "stopped", "failed"];

describe("the words for how a session ended", () => {
  test("a failure names its end", () => {
    expect(endOfFailure("sign-in")).toBe("sign-in");
    expect(endOfFailure("crashed")).toBe("crashed");
    expect(endOfFailure("stalled")).toBe("stalled");
    expect(endOfFailure("error")).toBe("failed");
    expect(endOfFailure(undefined)).toBeUndefined();
  });

  test("a status without a failure", () => {
    const read = Object.fromEntries(STATUSES.map((status) => [status, endOfSession({ status })]));
    expect(read).toEqual({ starting: undefined, ready: undefined, prompting: undefined, cancelling: undefined, idle: "finished", stopped: "stopped", failed: "failed" });
  });

  test("a failure comes first, whatever the status", () => {
    for (const status of STATUSES.filter((x) => !turnRunning(x))) {
      expect(endOfSession({ status, failure: "crashed" })).toBe("crashed");
      expect(endOfSession({ status, failure: "sign-in" })).toBe("sign-in");
      expect(endOfSession({ status, failure: "stalled" })).toBe("stalled");
    }
    expect(endOfSession({ status: "idle", failure: "error" })).toBe("failed");
    expect(endOfSession({ status: "prompting", failure: "error" })).toBeUndefined();
  });

  test("a turn runs while the session is starting, prompting or cancelling", () => {
    expect(Object.fromEntries(STATUSES.map((status) => [status, turnRunning(status)]))).toEqual({ starting: true, ready: false, prompting: true, cancelling: true, idle: false, stopped: false, failed: false });
  });

  test("a failure is named only when no turn runs; the kept failure of an old turn does not name a new one", () => {
    expect(failureEndWhenIdle({ status: "prompting", failure: "crashed" })).toBeUndefined();
    expect(failureEndWhenIdle({ status: "starting", failure: "sign-in" })).toBeUndefined();
    expect(failureEndWhenIdle({ status: "cancelling", failure: "error" })).toBeUndefined();
    expect(failureEndWhenIdle({ status: "ready", failure: "sign-in" })).toBe("sign-in");
    expect(failureEndWhenIdle({ status: "idle", failure: "crashed" })).toBe("crashed");
    expect(failureEndWhenIdle({ status: "idle", failure: "error" })).toBe("failed");
    expect(failureEndWhenIdle({ status: "idle" })).toBeUndefined();
    expect(endOfSession({ status: "prompting", failure: "crashed" })).toBeUndefined();
    expect(endOfSession({ status: "ready", failure: "sign-in" })).toBe("sign-in");
  });

  test("the words", () => {
    expect([END_LABEL.finished, END_LABEL.crashed, END_LABEL["sign-in"], END_LABEL.failed]).toEqual(["Finished", "Crashed", "Needs sign-in", "Failed"]);
  });

  test("the end words are written once, in the kit's word tables, and in no source file", () => {
    const here = join(import.meta.dir, "../../..");
    const roots = ["packages/plugin-sdk/src", ...["panel", "shell", "sidebar", "canvas", "conversation"].map((p) => `plugins/moss/plugins/${p}/client`)];
    const files: string[] = [];
    const walk = (d: string) => {
      for (const name of readdirSync(d)) {
        const p = join(d, name);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.(ts|tsx)$/.test(name)) files.push(p);
      }
    };
    for (const r of roots) walk(join(here, r));
    // Compared with "/" between folders on every system (Windows' relative() gives "\").
    const holding = files.filter((f) => /["'`](Needs sign-in|Crashed)["'`]/.test(readFileSync(f, "utf8"))).map((f) => relative(here, f).split(sep).join("/"));
    expect(holding).toEqual([]);
    const kit = readFileSync(join(here, "packages/plugin-sdk/src/ui/locales/en.json"), "utf8");
    for (const word of ["Needs sign-in", "Crashed"]) expect(kit.split(`"${word}"`)).toHaveLength(2);
  });
});

test("how a session ended, a private chat's line and a watched screen's numbers follow the window's language at the time they are drawn", () => {
  const numbers = { fps: 31, kbps: 900, width: 2880, height: 1800, delayMs: 45, path: "direct" as const, limit: "link" as const };
  try {
    setWindowStrings({ lang: "ja", strings: {} });
    expect([END_LABEL.finished, END_LABEL["sign-in"], END_LABEL.failed]).toEqual(["完了", "ログインが必要", "失敗"]);
    expect([privateLine(), projectLeadHint("moss-code"), modelEnds("2027-02-18")]).toEqual(["保存されません。閉じると消えます。", "作業を割り振って結果を確認します。プラグインは引き続き利用できます。", "2月18日に終了"]);
    expect(numbersLine(numbers)).toBe("毎秒31枚 · 45 ms · 2880 × 1800 · 直接接続");
    expect([limitLine(numbers), inControl(), sessionLine("locked", false), relayLine()].every((t) => /[ぁ-ん]/.test(t!))).toBe(true);
  } finally { setWindowStrings({ lang: "en", strings: {} }); }
  expect([END_LABEL.finished, privateLine(), numbersLine(numbers), limitLine(numbers)]).toEqual(["Finished", "Not saved. It's gone when you close it.", "31 pictures a second · 45 ms · 2880 × 1800 · Direct", "The connection is slow"]);
});
