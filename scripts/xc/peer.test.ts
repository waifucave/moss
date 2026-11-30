// The two-Mac check's peer helper (peer.ts), run here as the dry run runs it (--sim, a moss-xc-test folder in the temp
// folder), without its engine: its channel, its path checks, and its cleanup (on the cleanup request, and on its own when
// stdin ends, as when the ssh session drops). No engine, no link, no network.
import { afterAll, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const made: string[] = [];
afterAll(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });

function start(root: string, extra: string[] = []) {
  const p = spawn(process.execPath, [join(import.meta.dir, "peer.ts"), "helper", "--root", root, "--name", "Beta", "--bind", "127.0.0.1", "--port", "45123", "--sim", ...extra], { stdio: ["pipe", "pipe", "pipe"] });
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
  const ask = async (op: string, more: Record<string, unknown> = {}) => { const n = ++id; p.stdin.write(`${JSON.stringify({ id: n, op, ...more })}\n`); return wait((m) => m.id === n); };
  const ended = new Promise<number>((r) => p.on("exit", (c) => r(c ?? 1)));
  return { p, ask, wait, ended };
}

const root = () => {
  const d = mkdtempSync(join(realpathSync(tmpdir()), "xc2m-test-"));
  made.push(d);
  return join(d, "moss-xc-test");
};

test("files only inside its user folder, never a forbidden one; the cleanup removes the root and the keychain file", async () => {
  const r = root();
  const h = start(r);
  expect((await h.wait((m) => m.ready === true)).root).toBe(r);
  expect((await h.ask("fs.write", { rel: "project/notes.md", text: "dummy" })).ok).toBe(true);
  expect((await h.ask("fs.read", { rel: "project/notes.md" })).text).toBe("dummy");
  expect((await h.ask("fs.exists", { rel: "project/none.md" })).exists).toBe(false);
  for (const rel of ["../kc/xc.keychain-db", "/etc/hosts", ".moss/settings.json", "a/../../x"]) expect([rel, (await h.ask("fs.read", { rel })).ok]).toEqual([rel, false]);
  // No engine started: stop says so, and a connection has nothing to reach.
  expect((await h.ask("engine.stop")).ok).toBe(false);
  expect((await h.ask("conn.open", { ch: 1 })).ok).toBe(false);
  if (process.platform === "darwin") expect(existsSync(join(r, "kc", "xc.keychain-db"))).toBe(true);
  const done = await h.ask("cleanup");
  expect(done.removed).toContain(r);
  expect(await h.ended).toBe(0);
  expect(existsSync(r)).toBe(false);
});

test("stdin ending (the ssh session dropped) cleans up on its own", async () => {
  const r = root();
  const h = start(r);
  await h.wait((m) => m.ready === true);
  expect(existsSync(r)).toBe(true);
  h.p.stdin.end();
  expect(await h.ended).toBe(0);
  expect(existsSync(r)).toBe(false);
});

test("refused: a root that isn't moss-xc-test in the temp folder, and a link address off loopback and Tailscale", async () => {
  const d = mkdtempSync(join(realpathSync(tmpdir()), "xc2m-test-"));
  made.push(d);
  mkdirSync(join(d, "other"));
  expect(await start(join(d, "other")).ended).toBe(2);
  const bad = spawn(process.execPath, [join(import.meta.dir, "peer.ts"), "helper", "--root", join(d, "moss-xc-test"), "--name", "Beta", "--bind", "0.0.0.0", "--port", "45123", "--sim"], { stdio: "ignore" });
  expect(await new Promise<number>((r) => bad.on("exit", (c) => r(c ?? 1)))).toBe(2);
  // The forwards' shims: two ports each, and only for a link on loopback.
  for (const extra of [["--fwd-exit", "80:45123"], ["--fwd-entry", "not-a-port"]]) {
    const p = spawn(process.execPath, [join(import.meta.dir, "peer.ts"), "helper", "--root", join(d, "moss-xc-test"), "--name", "Beta", "--bind", "127.0.0.1", "--port", "45123", "--sim", ...extra], { stdio: "ignore" });
    expect([extra.join(" "), await new Promise<number>((r) => p.on("exit", (c) => r(c ?? 1)))]).toEqual([extra.join(" "), 2]);
  }
  const off = spawn(process.execPath, [join(import.meta.dir, "peer.ts"), "helper", "--root", join(d, "moss-xc-test"), "--name", "Beta", "--bind", "100.99.186.78", "--port", "45123", "--sim", "--fwd-exit", "45001:45123"], { stdio: "ignore" });
  expect(await new Promise<number>((r) => off.on("exit", (c) => r(c ?? 1)))).toBe(2);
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
