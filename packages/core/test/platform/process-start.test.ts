// A process's start time compared as a time, in whichever region's order `ps` wrote it (`platform/process-start.ts`).
import { expect, test } from "bun:test";
import { PS_ENV, sameProcessStart } from "../../src/platform/process-start";

test("the same start time in another region's order is the same", () => {
  expect(sameProcessStart("Fri  1 Jan 02:21:33 2027", "Fri Jan  1 02:21:33 2027")).toBe(true);
  expect(sameProcessStart("Fri Dec 18 13:00:28 2026", "Fri 18 Dec 13:00:28 2026\n")).toBe(true);
});
test("another second, day, month or year is another", () => {
  const at = "Fri Jan  1 02:21:33 2027";
  for (const other of ["Fri  1 Jan 02:21:34 2027", "Sat  2 Jan 02:21:33 2027", "Mon  1 Feb 02:21:33 2027", "Sat  1 Jan 02:21:33 2028"]) expect([other, sameProcessStart(at, other)]).toEqual([other, false]);
});
test("a text that is no such time is the same only as itself, and nothing is the same as nothing", () => {
  expect(sameProcessStart("ven.  1 janv. 02:21:33 2027", "ven.  1 janv. 02:21:33 2027")).toBe(true);
  expect(sameProcessStart("ven.  1 janv. 02:21:33 2027", "Fri Jan  1 02:21:33 2027")).toBe(false);
  expect(sameProcessStart("", "")).toBe(false);
});
test.if(process.platform !== "win32")("what ps says of this process is read", () => {
  const at = (env: Record<string, string>) => Bun.spawnSync(["ps", "-o", "lstart=", "-p", String(process.pid)], { env: { ...process.env, ...env } }).stdout.toString();
  const now = at(PS_ENV);
  expect(now.trim()).toMatch(/^\w{3} \w{3} [ \d]\d \d\d:\d\d:\d\d \d{4}$/);
  expect(sameProcessStart(now, at({ LC_ALL: "en_GB.UTF-8" }))).toBe(true);
});
