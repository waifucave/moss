// What starts before a file's rows (./helpers/engine.ts) says itself when it took too long, instead of a row that ran out of its few seconds.
import { expect, test } from "bun:test";
import { runToEnd } from "./helpers/engine";
import { rejection } from "./helpers/rejection";

test("a command runs to its end, with what it said; one that doesn't end is named and ended", async () => {
  expect(await runToEnd([process.execPath, "-e", "console.log(await Bun.stdin.text()); console.error('there'); process.exit(3)"], { stdin: new TextEncoder().encode("here") })).toEqual({ code: 3, stdout: "here\n", stderr: "there\n" });
  expect((await rejection(runToEnd([process.execPath, "-e", "await Bun.sleep(600_000)"], {}, 300)) as Error).message).toMatch(/^`.*Bun\.sleep.*` didn't end within 0\.3 s$/);
}, 60_000);
