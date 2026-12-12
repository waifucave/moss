// WebFetch's way to MOSS's sign-in child: the private point, on a fake `points` API. No plugin runs.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ytDlpStaged } from "../src/extract/programs";
import { pointSignIn, SIGN_IN_JAR_MAX, SIGN_IN_POINT } from "../src/signin";

const YT = "https://www.youtube.com/watch?v=abc123";
type Call = { point: string; entry: { pluginId: string; entryId: string }; field: string; args: unknown };
const pointsOf = (answer: (c: Call) => unknown, entries = [{ pluginId: "moss/sign-in", entryId: "browser", value: {} }]) => {
  const calls: Call[] = [];
  return {
    calls,
    points: {
      entries: async <T>() => entries as never as { pluginId: string; entryId: string; value: T }[],
      call: async <R>(point: string, entry: { pluginId: string; entryId: string }, field: string, args?: unknown): Promise<R> => {
        const c = { point, entry, field, args };
        calls.push(c);
        return answer(c) as R;
      },
    },
  };
};

describe("the sign-in point", () => {
  test("cookies asks the entry that fills the point, with the address alone, and takes its jar", async () => {
    const { points, calls } = pointsOf(() => ({ jar: "# Netscape HTTP Cookie File\n" }));
    expect(await pointSignIn(points).cookies!(YT)).toEqual({ kind: "jar", jar: "# Netscape HTTP Cookie File\n" });
    expect(calls).toEqual([{ point: SIGN_IN_POINT, entry: { pluginId: "moss/sign-in", entryId: "browser" }, field: "cookies", args: { url: YT } }]);
  });

  test("its plain line is passed on; no entry, an error or an oversized jar give MOSS's own line, never the error's words", async () => {
    expect(await pointSignIn(pointsOf(() => ({ text: "Firefox has none for youtube.com." })).points).cookies!(YT)).toEqual({ kind: "stopped", text: "Firefox has none for youtube.com." });
    const none = await pointSignIn(pointsOf(() => ({}), []).points).cookies!(YT);
    expect(none.kind === "stopped" && none.text).toContain("MOSS's sign-in part isn't running");
    const thrown = await pointSignIn(pointsOf(() => { throw new Error("PROBE_SECRET=dummy123"); }).points).cookies!(YT);
    expect(thrown.kind === "stopped" && thrown.text).not.toContain("dummy123");
    const closed = await pointSignIn(pointsOf(() => { throw Object.assign(new Error("ended"), { code: "closed" }); }).points).cookies!(YT);
    expect(closed.kind === "stopped" && closed.text).toContain("ran on past its call");
    const big = await pointSignIn(pointsOf(() => ({ jar: "x".repeat(SIGN_IN_JAR_MAX + 1) })).points).cookies!(YT);
    expect(big.kind).toBe("stopped");
  });

  test("signIn asks for the sign-in page and answers its words", async () => {
    const { points, calls } = pointsOf(() => ({ text: "MOSS opened YouTube's sign-in page" }));
    expect(await pointSignIn(points).signIn!(YT, "chrome")).toBe("MOSS opened YouTube's sign-in page");
    expect(calls.map((c) => [c.field, c.args])).toEqual([["signIn", { url: YT, browser: "chrome" }]]);
  });

  test("the point is web's own and private; the sign-in child fills it and runs the yt-dlp web runs", () => {
    const web = JSON.parse(readFileSync(join(import.meta.dir, "..", "moss.json"), "utf8")) as { host: { declares: Record<string, { private?: boolean }> } };
    expect(web.host.declares[SIGN_IN_POINT]?.private).toBe(true);
    const child = JSON.parse(readFileSync(join(import.meta.dir, "..", "..", "sign-in", "moss.json"), "utf8")) as { host: { outside: { programs: string[] } }; contributes: Record<string, unknown> };
    expect(Object.keys(child.contributes)).toEqual([SIGN_IN_POINT]);
    for (const p of ["darwin", "linux", "win32"] as const) expect(child.host.outside.programs).toContain(`staged:${ytDlpStaged(p)}`);
  });
});
