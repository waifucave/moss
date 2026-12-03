// A store whose key can't be reached (a keyring that is locked and that nothing in the session can unlock, over a file sealed under its key)
// must not end the engine's boot: it starts, answers its socket, the `app` role works (its token is this run's, in run/, never in the store), the
// terminal and phone tokens are empty and the person is told in a plain sentence, and when the keyring answers the tokens arrive and the sentence goes.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SecretStore } from "../src/auth/secret-store";
import { ContractError } from "../src/contracts/common";
import { startDaemon, type RunningDaemon } from "../src/daemon";
import { mossCall } from "../src/ipc/moss-client";
import { TOKENS_WAITING_SENTENCE } from "../src/secrets/boot-tokens";

let daemon: RunningDaemon | undefined;
afterEach(async () => { await daemon?.stop(); daemon = undefined; });

async function waitFor(what: string, cond: () => boolean, ms = 20_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) { if (Date.now() > end) throw new Error(`timed out waiting for ${what}`); await Bun.sleep(20); }
}

/** The flat-name store over a keyring that is locked until `unlock()`; made items stay (a restart is not needed). */
function lockedStore() {
  const items = new Map<string, string>();
  let locked = true;
  const guard = () => { if (locked) throw new ContractError("locked", "the secrets file is locked: the keyring is locked: unlock it to use saved logins"); };
  const store: SecretStore = {
    get: async (n) => { guard(); return items.get(n) ?? null; },
    set: async (n, v) => { guard(); items.set(n, v); },
    delete: async (n) => { guard(); return items.delete(n); },
    getOrCreate: async (n, make) => { guard(); const had = items.get(n); if (had !== undefined) return { value: had, made: false }; const v = make(); items.set(n, v); return { value: v, made: true }; },
  };
  return { store, unlock: () => { locked = false; } };
}

describe("the engine boots with a locked secret store", () => {
  test("it answers its socket, the app's token is made, the tokens arrive when the keyring answers and the notice goes", async () => {
    const home = mkdtempSync(join(tmpdir(), "moss-tl-"));
    const k = lockedStore();
    const logs: string[] = [];
    const orig = console.error;
    console.error = (...a: unknown[]) => { logs.push(a.map(String).join(" ")); };
    try {
      daemon = await startDaemon({ home, secrets: k.store, agentProvider: null, tokenAskMsForTests: { firstMs: 30, maxMs: 120 } });
    } finally { console.error = orig; }
    expect(daemon.tokens).toEqual({ harness: "", admin: "", remote: "" });
    expect(logs.join("\n")).toContain("the engine starts without its tokens");
    expect(logs.join("\n")).toContain(TOKENS_WAITING_SENTENCE);
    expect(logs.join("\n")).not.toMatch(/[0-9a-f]{64}/);
    // The app's token is this run's, made in run/ without the store (the app's caller check, which a test is not, is what admits it).
    await waitFor("run/app.token", () => existsSync(join(home, "run", "app.token")));
    expect(readFileSync(join(home, "run", "app.token"), "utf8").trim()).toMatch(/^[A-Za-z0-9_-]{32,}$/);
    // The person is told, once, in the engine's notices (the file the person's windows list from).
    const noticeFile = join(home, "notices.json");
    await waitFor("the notice", () => existsSync(noticeFile) && readFileSync(noticeFile, "utf8").includes("secrets-waiting"));
    // The terminal role has no token yet: refused, not a crash.
    await expect(mossCall(daemon.socketPath, { role: "cli", token: "x".repeat(64), clientName: "int-test" }, "update.status", {})).rejects.toBeDefined();
    // The person signs in at the desktop: the next ask reads (and makes) the tokens in place; a restart is not needed.
    k.unlock();
    await waitFor("the tokens", () => /^[0-9a-f]{64}$/.test(daemon!.tokens.harness));
    await waitFor("the notice to go", () => !readFileSync(noticeFile, "utf8").includes("secrets-waiting"));
    const cli = { role: "cli" as const, token: daemon.tokens.harness, clientName: "int-test" };
    expect(await mossCall(daemon.socketPath, cli, "update.status", {})).toMatchObject({ idle: true });
  });
});
