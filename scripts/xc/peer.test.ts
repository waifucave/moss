// The two-Mac check's peer helper (peer.ts), run here as the dry run runs it (--sim, a moss-xc-test folder in the temp
// folder), without its engine: its channel, its path checks, and its cleanup (on the cleanup request, on its own when
// stdin ends as when the ssh session drops, with its stdout already gone, and on SIGTERM), and that it takes and removes
// only a root that carries this run's id. No engine, no link, no network, no keychain.
import { afterAll, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const made: string[] = [];
afterAll(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });
const RUN = "0123456789abcdef0123456789abcdef";

function start(root: string, extra: string[] = [], runId = RUN) {
  const p = spawn(process.execPath, [join(import.meta.dir, "peer.ts"), "helper", "--root", root, "--run-id", runId, "--name", "Beta", "--bind", "127.0.0.1", "--port", "45123", "--sim", ...extra], { stdio: ["pipe", "pipe", "pipe"] });
  let buf = "";
  const got: Record<string, unknown>[] = [];
  p.stdout.on("data", (b: Buffer) => {
    buf += b.toString("utf8");
    let i: number;
    while ((i = buf.indexOf("\n")) >= 0) { got.push(JSON.parse(buf.slice(0, i)) as Record<string, unknown>); buf = buf.slice(i + 1); }
  });
  let id = 0;
  const wait = async (pred: (m: Record<string, unknown>) => boolean) => {
    for (let i = 0; i < 200; i++) { const m = got.find(pred); if (m !== undefined) return m; await Bun.sleep(25); }
    throw new Error("no answer");
  };
  const send = (op: string, more: Record<string, unknown> = {}) => { const n = ++id; p.stdin.write(`${JSON.stringify({ id: n, op, ...more })}\n`); return n; };
  const ask = async (op: string, more: Record<string, unknown> = {}) => { const n = send(op, more); return wait((m) => m.id === n); };
  const ended = new Promise<number>((r) => p.on("exit", (c) => r(c ?? 1)));
  return { p, ask, send, wait, ended };
}

/** A root as the controller makes it: a fresh moss-xc-test folder holding this run's id. */
const root = (id = RUN) => {
  const d = mkdtempSync(join(realpathSync(tmpdir()), "xc2m-test-"));
  made.push(d);
  const r = join(d, "moss-xc-test");
  mkdirSync(r, { mode: 0o700 });
  writeFileSync(join(r, "run-id"), `${id}\n`);
  return r;
};

test("files only inside its user folder, never a forbidden one; no keychain; the cleanup removes the root", async () => {
  const r = root();
  const h = start(r);
  expect((await h.wait((m) => m.ready === true)).root).toBe(r);
  expect((await h.ask("fs.write", { rel: "project/notes.md", text: "dummy" })).ok).toBe(true);
  expect((await h.ask("fs.read", { rel: "project/notes.md" })).text).toBe("dummy");
  expect((await h.ask("fs.exists", { rel: "project/none.md" })).exists).toBe(false);
  for (const rel of ["../run-id", "/etc/hosts", ".moss/settings.json", "a/../../x"]) expect([rel, (await h.ask("fs.read", { rel })).ok]).toEqual([rel, false]);
  // No engine started: stop says so, and a connection has nothing to reach.
  expect((await h.ask("engine.stop")).ok).toBe(false);
  expect((await h.ask("conn.open", { ch: 1 })).ok).toBe(false);
  // No keychain is made on the peer: the engine's secrets go to files in its home.
  expect(existsSync(join(r, "kc"))).toBe(false);
  expect(existsSync(join(r, "no-keychain"))).toBe(false);
  const done = await h.ask("cleanup");
  expect(done.removed).toContain(r);
  expect(await h.ended).toBe(0);
  expect(existsSync(r)).toBe(false);
});

test("stdin ending (the ssh session dropped) cleans up on its own", async () => {
  const r = root();
  const h = start(r);
  await h.wait((m) => m.ready === true);
  h.p.stdin.end();
  expect(await h.ended).toBe(0);
  expect(existsSync(r)).toBe(false);
});

test("its stdout gone while it still sends, then stdin ending: it still cleans up", async () => {
  const r = root();
  const h = start(r);
  await h.wait((m) => m.ready === true);
  h.p.stdout.destroy();
  // Replies it can no longer deliver (EPIPE on its stdout) must not stop it.
  for (let i = 0; i < 50; i++) h.send("fs.exists", { rel: `x${i}` });
  await Bun.sleep(200);
  h.p.stdin.end();
  expect(await h.ended).toBe(0);
  expect(existsSync(r)).toBe(false);
});

test("SIGTERM (and SIGHUP) clean up the same way", async () => {
  for (const sig of ["SIGTERM", "SIGHUP"] as const) {
    const r = root();
    const h = start(r);
    await h.wait((m) => m.ready === true);
    h.p.kill(sig);
    expect([sig, await h.ended]).toEqual([sig, 0]);
    expect([sig, existsSync(r)]).toEqual([sig, false]);
  }
});

test("a root without this run's id (another run's, or the person's own folder) is refused and left untouched", async () => {
  for (const id of ["ffffffffffffffffffffffffffffffff", ""]) {
    const r = root(id);
    if (id === "") rmSync(join(r, "run-id"));
    writeFileSync(join(r, "theirs.txt"), "not ours");
    const h = start(r);
    expect(await h.ended).toBe(2);
    expect(readFileSync(join(r, "theirs.txt"), "utf8")).toBe("not ours");
    expect(existsSync(join(r, "user"))).toBe(false);
  }
});

test("refused: a root that isn't moss-xc-test in the temp folder, and a link address off loopback and Tailscale", async () => {
  const d = mkdtempSync(join(realpathSync(tmpdir()), "xc2m-test-"));
  made.push(d);
  mkdirSync(join(d, "other"));
  expect(await start(join(d, "other")).ended).toBe(2);
  const r = root();
  const run = (more: string[]) => new Promise<number>((done) => spawn(process.execPath, [join(import.meta.dir, "peer.ts"), "helper", "--root", r, "--run-id", RUN, "--name", "Beta", "--port", "45123", "--sim", ...more], { stdio: "ignore" }).on("exit", (c) => done(c ?? 1)));
  expect(await run(["--bind", "0.0.0.0"])).toBe(2);
  // The forwards' shims: two ports each, and only for a link on loopback.
  expect(await run(["--bind", "127.0.0.1", "--fwd-exit", "80:45123"])).toBe(2);
  expect(await run(["--bind", "127.0.0.1", "--fwd-entry", "not-a-port"])).toBe(2);
  expect(await run(["--bind", "100.99.186.78", "--fwd-exit", "45001:45123"])).toBe(2);
});

test("the forwards' shims start with the helper and go with its cleanup", async () => {
  const r = root();
  const { createServer, connect } = await import("node:net");
  const tcp = await new Promise<number>((ok) => { const s = createServer(); s.listen(0, "127.0.0.1", () => { const a = s.address() as { port: number }; s.close(() => ok(a.port)); }); });
  const h = start(r, ["--fwd-exit", `${tcp}:45123`]);
  await h.wait((m) => m.ready === true);
  const reach = () => new Promise<boolean>((ok) => { const c = connect({ host: "127.0.0.1", port: tcp }); c.once("connect", () => { c.destroy(); ok(true); }); c.once("error", () => ok(false)); });
  expect(await reach()).toBe(true);
  h.p.stdin.end();
  expect(await h.ended).toBe(0);
  expect(await reach()).toBe(false);
});
