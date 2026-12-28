import { describe, expect, test } from "bun:test";
import { EngineGrants, RefusedChanges } from "../../src/mount/grants";
import { MountError } from "../../src/mount/link";
import { mountRequests } from "../../src/mount/requests";

// A change is judged by the command that opened the file (the opener's lease, `as`), never by another command of the
// same bot: two commands of one bot, one granted home/Beta/proj, the other home/Beta/docs.
const LEASE_A = "S-1-5-21-1-2-3-1100/S-1-5-5-0-111";
const LEASE_B = "S-1-5-21-1-2-3-1101/S-1-5-5-0-222";
const LEASE_GONE = "S-1-5-21-1-2-3-1102/S-1-5-5-0-333";

function setup(withLeases: boolean, command?: string) {
  const grants = new EngineGrants(() => 1_000);
  const far = 10_000_000;
  grants.settle(EngineGrants.key("b_luna", "t1", "cmd-a"), [{ id: "gA", session: "b_luna", computer: "Beta", folder: "home/Beta/proj", expiresAt: far }]);
  grants.take(EngineGrants.key("b_luna", "t1", "cmd-a"), "live-a");
  grants.settle(EngineGrants.key("b_luna", "t2", "cmd-b"), [{ id: "gB", session: "b_luna", computer: "Beta", folder: "home/Beta/docs", expiresAt: far }]);
  grants.take(EngineGrants.key("b_luna", "t2", "cmd-b"), "live-b");
  const written: { path: string; grant: string | undefined }[] = [];
  const holder = {
    async writeAt(path: string, _offset: number, _data: unknown, call: { grant?: string }) {
      written.push({ path, grant: call.grant });
      return { type: "file", size: 1, mtimeMs: 0, ctimeMs: 0, mode: 0o644, id: "1" };
    },
  };
  const requests = mountRequests({
    computer: "Beta", root: "home/Beta", grants, refused: new RefusedChanges(), sessions: () => ["b_luna"],
    reach: () => ({ holder, call: {} }),
    ...(command === undefined ? {} : { command }),
    ...(withLeases ? { commandOfLease: (l: string) => (l === LEASE_A ? "live-a" : l === LEASE_B ? "live-b" : undefined) } : {}),
  } as unknown as Parameters<typeof mountRequests>[0]);
  const write = (path: string, as?: string) => requests("mount.write", { path, offset: 0, data: "eA==", ...(as === undefined ? {} : { as }) }, new AbortController().signal);
  const flush = () => requests("mount.fsync", { path: "proj/a.txt" }, new AbortController().signal);
  return { write, written, flush };
}

const errno = (p: Promise<unknown>) => p.then(() => "ok", (e: unknown) => (e instanceof MountError ? e.errno : String(e)));

describe("a change judged by the opening command's grant (the lease in `as`)", () => {
  test("a Windows flush still acknowledges the write without borrowing a different command's grant", async () => {
    const { flush, written } = setup(true);
    expect(await flush()).toEqual({ ok: true });
    expect(written).toEqual([]);
  });
  test("each command writes only under its own grant", async () => {
    const { write, written } = setup(true);
    expect(await errno(write("proj/a.txt", LEASE_A))).toBe("ok");
    expect(written.at(-1)).toEqual({ path: "home/Beta/proj/a.txt", grant: "gA" });
    // Command B's file under A's folder: B holds no grant there, though another command of the same bot does.
    expect(await errno(write("proj/b.txt", LEASE_B))).toBe("EROFS");
    expect(await errno(write("docs/b.txt", LEASE_B))).toBe("ok");
    expect(written.at(-1)).toEqual({ path: "home/Beta/docs/b.txt", grant: "gB" });
  });
  test("a lease no running command holds changes nothing", async () => {
    const { write } = setup(true);
    expect(await errno(write("proj/a.txt", LEASE_GONE))).toBe("EACCES");
  });
  test("a mount that names no leases: a change rides the narrowest grant of the sessions, as before", async () => {
    const { write, written } = setup(false);
    expect(await errno(write("docs/c.txt", LEASE_A))).toBe("ok");
    expect(written.at(-1)?.grant).toBe("gB");
    expect(await errno(write("docs/c2.txt"))).toBe("ok");
  });
  test("a mount made for one command (Linux): it writes under that command's own grant, never under another running one's", async () => {
    const { write, written } = setup(false, "live-a");
    expect(await errno(write("proj/a.txt"))).toBe("ok");
    expect(written.at(-1)).toEqual({ path: "home/Beta/proj/a.txt", grant: "gA" });
    expect(await errno(write("docs/a.txt"))).toBe("EROFS");
    expect(await errno(setup(false, "none").write("proj/a.txt"))).toBe("EROFS");
  });
  test("a mount that names leases: a change that names no opener is refused, never judged across the sessions", async () => {
    const { write } = setup(true);
    expect(await errno(write("docs/d.txt"))).toBe("EACCES");
  });
});
