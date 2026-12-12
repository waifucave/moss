import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { END_LABEL, endOfFailure, endOfSession } from "../src/session-words";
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
    for (const status of STATUSES) {
      expect(endOfSession({ status, failure: "crashed" })).toBe("crashed");
      expect(endOfSession({ status, failure: "sign-in" })).toBe("sign-in");
      expect(endOfSession({ status, failure: "stalled" })).toBe("stalled");
    }
    expect(endOfSession({ status: "idle", failure: "error" })).toBe("failed");
    expect(endOfSession({ status: "prompting", failure: "error" })).toBe("failed");
  });

  test("the words", () => {
    expect([END_LABEL.finished, END_LABEL.crashed, END_LABEL["sign-in"], END_LABEL.failed]).toEqual(["Finished", "Crashed", "Needs sign-in", "Failed"]);
  });

  test("the end words are written in one source file, this one", () => {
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
    const holding = files.filter((f) => /["'`](Needs sign-in|Crashed)["'`]/.test(readFileSync(f, "utf8"))).map((f) => relative(here, f));
    expect(holding).toEqual(["packages/plugin-sdk/src/session-words.ts"]);
  });
});
