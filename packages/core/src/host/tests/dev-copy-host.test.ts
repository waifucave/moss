// The dev copy's background host (dev-copy.ts): the engine starts it from the app its command made, it goes a moment after both dev apps are quit, and
// comes again with one. Nothing is started here: the runner only keeps what it was asked.
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { MossConn } from "../../ipc/moss";
import { DEV_COPY_APPS_GONE_MS, startHostSupervision } from "../engine";
import { hostHelperPath } from "../world";

const root = mkdtempSync(join(tmpdir(), "moss-dev-copy-host-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

test("it starts with the engine, goes when both dev apps are quit, not when one is, and comes again with one", async () => {
  const bundle = join(root, "MOSS Code Dev.app"), opened: string[] = [], lines: string[] = [];
  mkdirSync(hostHelperPath(bundle, "dev"), { recursive: true });
  let conns = [{ role: "app", program: "moss", connId: 1 }, { role: "app", program: "code", connId: 2 }] as unknown as MossConn[];
  const env = { MOSS_HOME: root, MOSS_PROFILE: "dev", MOSS_DEV_COPY: "1" };
  const h = startHostSupervision({
    home: root, os: "darwin", profile: "dev", release: "1.0.0", dist: false, testBuild: false, env, devCopyBundle: bundle, source: () => undefined,
    run: async (argv) => { if (argv[0] === "open") opened.push(argv.at(-1)!); return { ok: true, out: "" }; },
    connections: () => conns, ask: async () => undefined, coreEvent: () => undefined, busy: () => [], tabs: () => [], quitEverything: () => { throw new Error("the engine stays"); }, log: (l) => lines.push(l),
  });
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  try {
    await h.boot();
    h.appsChanged();
    await wait(20);
    expect(opened).toEqual([hostHelperPath(bundle, "dev")]);
    h.supervisor.ready({ pid: 4242, release: "1.0.0", bundlePath: bundle, safeMode: false });
    conns = conns.slice(1);
    h.appsChanged();
    await wait(DEV_COPY_APPS_GONE_MS + 200);
    expect(lines.join("\n")).not.toContain("both apps of the dev copy are quit");
    conns = [];
    h.appsChanged();
    await wait(DEV_COPY_APPS_GONE_MS + 200);
    expect(lines.join("\n")).toContain("both apps of the dev copy are quit: its background host goes too");
    h.supervisor.exited();
    expect(h.supervisor.status().state).toBe("stopped");
    conns = [{ role: "app", program: "moss", connId: 3 }] as unknown as MossConn[];
    h.appsChanged();
    await wait(20);
    expect(opened.length).toBe(2);
  } finally { h.dispose(); }
}, 20_000);
