// The command reviewer's comparison on a real daemon (temp home, a provider of the test's own). Which way is used is a row of the settings list
// (`settings-list/daemon.test.ts`).
import { expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeProvider } from "../../src/agent/fake-provider";
import { FileSecretStore } from "../../src/auth/secret-store";
import { startDaemon } from "../../src/daemon";
import { mossCall } from "../../src/ipc/moss-client";

setDefaultTimeout(60_000);

test("the terminal compares; the app can't, and the log has no word of the command", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-reviewer-"))), home = join(root, "Studio");
  const lines: string[] = [], log = spyOn(console, "error").mockImplementation((...a: unknown[]) => { lines.push(a.join(" ")); });
  const provider = new FakeProvider([[{ type: "text_delta", delta: '{"verdict":"unsafe","reason":"It drops the orders table."}' }, { type: "done", stopReason: "end_turn" }]]);
  const daemon = await startDaemon({ home, secrets: new FileSecretStore(join(root, "secrets.json")), agentProvider: { provider, model: "fake" }, appPeer: "none" });
  try {
    const cli = { role: "cli" as const, token: daemon.tokens.harness, clientName: "reviewer-test" };
    const r = await mossCall(daemon.socketPath, cli, "reviewer.compare", { command: "sqlite3 dev.db 'drop table orders'", cwd: "/p" }) as { chat: { verdict: string }; decision?: unknown };
    expect([r.chat.verdict, r.decision]).toEqual(["unsafe", undefined]);
    const app = { role: "app" as const, token: readFileSync(join(home, "run", "app.token"), "utf8"), clientName: "reviewer-test" };
    await expect(mossCall(daemon.socketPath, app as never, "reviewer.compare", { command: "ls" })).rejects.toBeDefined();
  } finally { await daemon.stop(); log.mockRestore(); }
  expect(lines.filter((l) => /drop|orders/.test(l))).toEqual([]);
});
