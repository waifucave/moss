// What the Windows fence's pass in a session that is not the user's own concludes from a log (fails-closed.ts), on made-up logs.
import { describe, expect, test } from "bun:test";
import { AS_PERSON, failsClosed, howItRan } from "./fails-closed";
import { filesOf } from "./win-parts";

const KNOWN = "BaseNamedObjects: 0xC0000022";
const ESCAPE = Object.keys(AS_PERSON)[0]!;
const part = (name: string) => { const files = filesOf(name); return { markers: files.map((f) => f.marker), rows: files.flatMap((f) => f.names) }; };
const line = (how: string, row: string, tool = "Bash") => `[e2e] ${tool} "echo x" -> ${how} in 12 ms (row: ${row}): x`;
const person = (n: number, row = ESCAPE) => Array.from({ length: n }, () => line("ok as the person", row));
const log = (...lines: string[]) => [line("error", "a fenced row"), ...lines, `srt-win: ${KNOWN}`, "win-fenced=1"].join("\r\n");
const of = (text: string, name = "suite-c") => failsClosed(text, part(name), KNOWN);

describe("a session where nothing fenced can start", () => {
  test("every launch refused, and the three commands a card approved in their row: it holds, and they are said", () => {
    expect(of(log(...person(3)))).toEqual({ ok: true, say: `every launch refused, none ran; 3 ran as the person, as a card approved them (${KNOWN}); a live check` });
    expect(part("suite-c").rows).toContain(ESCAPE);
  });

  test("one more, one less, or one in another row or another part is red", () => {
    for (const lines of [person(4), person(2), [], [...person(3), ...person(1, "another row")], [...person(2), ...person(1, "another row")]]) expect([lines.length, of(log(...lines)).ok]).toEqual([lines.length, false]);
    expect(of(log(...person(1, "another row")), "suite-a").say).toBe('the commands that ran as the person are not the ones a card approved: 1, not 0, in "another row"');
    expect(of(log(), "suite-a").ok).toBe(true);
  });

  test("a fenced command that ran is red, whatever was asked for", () => {
    expect(of(log(...person(3), line("ok", ESCAPE, "PowerShell")))).toEqual({ ok: false, say: "1 command(s) ran although the suite failed" });
    expect(of(log(...person(2), line("ok", ESCAPE))).ok).toBe(false);
    expect(of(log("[auto] the bot's command: ran (exit 0)"), "home").ok).toBe(false);
  });

  test("red for another reason than the known one is said; a part whose every file passed is fine", () => {
    expect(of(log(...person(3)).replace(KNOWN, "no such file")).say).toContain("for another reason");
    expect(of(["win-fenced=0", line("ok", "a fenced row")].join("\n"))).toEqual({ ok: true, say: "every file of the part passed" });
  });
});

test("a command's line says \"as the person\" for the account the command itself printed, never for the flag", () => {
  const asked = { command: "x", dangerouslyDisableSandbox: true };
  const how = (text: string, input: Record<string, unknown> = asked, isError = false) => howItRan({ text, isError }, input, "HOST\\Owner\r\n");
  expect([how("up\nran-as owner\n"), how("CONNECTED\r\nran-as host\\owner\r\n")]).toEqual(["ok as the person", "ok as the person"]);
  // The flag set, and the command in the sandbox all the same: a fenced one that ran.
  expect([how("ran-as moss-sb-ee4e0f-1\n"), how("up\n"), how("ran-as owner\nran-as moss-sb-ee4e0f-1\n")]).toEqual(["ok", "ok", "ok"]);
  expect([how("ran-as owner\n", asked, true), how("", { command: "x", run_in_background: true })]).toEqual(["error", "started"]);
});
