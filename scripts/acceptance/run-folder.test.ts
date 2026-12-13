import { expect, test } from "bun:test";
import { removeRunFolder } from "./run-folder";

const root = "D:\\a\\_temp\\clv-acc-x";
const busy = Object.assign(new Error("EBUSY: resource busy or locked, rmdir"), { code: "EBUSY", path: `${root}\\home\\logs\\daemon.log` });

test("windows removes the folder with retries", () => {
  let opts: unknown;
  const msg = removeRunFolder({ root, platform: "win32", rm: (_p, o) => { opts = o; }, processesUnder: () => [], mountedUnder: () => [] });
  expect(msg).toBeUndefined();
  expect(opts).toEqual({ recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
});

test("a final windows failure names the busy file and the processes under the folder", () => {
  const msg = removeRunFolder({ root, platform: "win32", rm: () => { throw busy; }, processesUnder: () => ["moss-link.exe 4242", "bun.exe 77"], mountedUnder: () => ["never"] });
  expect(msg).toContain("EBUSY");
  expect(msg).toContain(`${root}\\home\\logs\\daemon.log`);
  expect(msg).toContain("processes under it: moss-link.exe 4242 | bun.exe 77");
  expect(msg).not.toContain("mounted under it");
});

test("an empty process list says none", () => {
  const msg = removeRunFolder({ root, platform: "win32", rm: () => { throw busy; }, processesUnder: () => [], mountedUnder: () => [] });
  expect(msg).toContain("processes under it: none");
});

test("other systems keep one plain removal and the mount list", () => {
  let opts: unknown;
  expect(removeRunFolder({ root: "/tmp/x", platform: "darwin", rm: (_p, o) => { opts = o; }, processesUnder: () => ["no"], mountedUnder: () => [] })).toBeUndefined();
  expect(opts).toEqual({ recursive: true, force: true });
  const err = Object.assign(new Error("busy"), { code: "EBUSY" });
  const msg = removeRunFolder({ root: "/tmp/x", platform: "linux", rm: () => { throw err; }, processesUnder: () => ["no"], mountedUnder: () => ["disk on /tmp/x/m"] });
  expect(msg).toBe("the run's folder /tmp/x couldn't be removed (EBUSY); mounted under it: disk on /tmp/x/m");
  expect(removeRunFolder({ root: "/tmp/x", platform: "linux", rm: () => { throw err; }, processesUnder: () => [], mountedUnder: () => [] })).toContain("mounted under it: nothing");
});
