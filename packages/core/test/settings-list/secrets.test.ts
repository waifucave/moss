import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { projectRecord } from "../../src/sessions/wire";
import { SecretPrompts } from "../../src/settings-list/secret-prompts";
import { privateCommand, secretsTool } from "../../src/settings-list/secrets-tool";
import { MemorySecretStore } from "../../src/contracts/fakes/secret-store";
import { SessionLogFile } from "../../src/sessions/event-log";
import type { SettingsTools } from "../../src/settings-list/bot-tools";

test("the value is not in the log, tool results or command output", async () => {
  const store = new MemorySecretStore();
  const home = mkdtempSync(join(tmpdir(), "secret-entry-"));
  const events: unknown[] = [];
  const prompts = new SecretPrompts(store, () => events.push([...prompts.pending.values()].map(e => e.prompt)));
  const methods = prompts.methods(id => id === "phone");
  const phone = { caller: { kind: "user", client: "ios", device: "phone" } } as const;
  const session = "s_alpha";
  const log = new SessionLogFile(join(home, "conversation.jsonl"), session);
  log.load();
  const value = randomUUID();
  let provider = false, command = false, web = false, approve = true;
  const deps: SettingsTools & { bot: string } = {
    home, session, bot: "alpha", origin: () => "user", granted: () => true,
    list: { list: async () => [], choiceList: async () => ({ choices: [] }), set: async () => { throw Error(); } },
    step: async () => ({}), routines: () => undefined,
    request: async req => { events.push(req); return approve; },
    dispatch: async (method, p) => {
      provider = method === "plugin.auth.signIn" && (p as {key:string}).key === value;
      return { state: "signed-in" };
    },
  };
  const t = secretsTool(deps, {
    prompts, computer: "Studio", blocked: () => [],
    receipt: (name, via) => log.append({ type: "driver", event: { type: "secret_saved", name, via }, ts: Date.now(), sessionId: session, seq: log.length }, { durable: true }),
    async command(_, variable, v) {
      command = variable === "SERVICE" && v === value;
      const wrapped = privateCommand('printf "result %s" "$SERVICE"; printf "%s" "$SERVICE" >&2', variable, v);
      expect(wrapped.command.includes(v)).toBe(false);
      if (process.platform === "win32") return { kind: "exited", code: 0, stdout: "result " + v, stderr: v, shell: "git-bash" };
      const r = spawnSync("/bin/sh", ["-c", wrapped.command], { input: wrapped.stdin, encoding: "utf8", env: { PATH: "/usr/bin:/bin" } });
      return { kind: "exited", code: r.status ?? 1, stdout: r.stdout, stderr: r.stderr, shell: "sh" };
    },
    async fetch(_, init) {
      web = new Headers(init.headers).get("Authorization") === "Bearer " + value;
      return new Response(value);
    },
  });
  expect(t.description).toContain("one run at the current approval level");
  const call = async (input: Record<string, unknown>) => {
    const callId = String(log.length);
    const record = (event: {type:string}) => log.append({ type: "driver", event, ts: Date.now(), sessionId: session, seq: log.length }, { durable: false });
    record({ type: "tool_call", ...{ name: t.name, callId, input } });
    const result = await t.run(input);
    record({ type: "tool_result", ...{ output: result.text, isError: result.isError, callId } });
    events.push(result);
    return result;
  };
  const name = "calendar";
  const pending = call({ action: "request", name, purpose: "Read the calendar" });
  await Bun.sleep(0);
  const request = [...prompts.pending.keys()][0]!;
  expect(request).toBeTruthy();
  const submit = methods["secret.submit"]!;
  expect(await submit({ request, value }, phone)).toEqual({ saved: true });
  expect(await submit({ request, value }, phone)).toEqual({ saved: false });
  expect((await pending).isError).toBe(false);
  expect(t.description).toContain("one sentence beginning with who is asking");
  const later = call({ action: "request", name, purpose: "Alpha wants to read the calendar." });
  await Bun.sleep(0);
  const next = [...prompts.pending.keys()][0]!;
  await expect(submit({ request: next, value: null }, { caller: { kind: "user", client: "android", device: "old" } })).rejects.toThrow();
  await expect(submit({ request: next, value: null }, { caller: { kind: "user", client: "cli" } })).rejects.toThrow();
  expect(await submit({ request: next, value: null }, phone)).toEqual({ saved: false });
  expect((await later).text).toContain("said not now");
  expect(prompts.pending.size).toBe(0);
  const receipts: unknown[] = [];
  new SessionLogFile(log.path, session).load((record) => {
    if (record.type !== "driver" || record.event.type !== "secret_saved") return;
    receipts.push(record.event);
    expect(projectRecord(record, { kind: "bot" })).toEqual({ type: "note", sessionId: session, seq: 1, ts: record.ts, from: { kind: "core" }, label: "Saved secret", text: name });
    expect(projectRecord(record, { kind: "bot", sealed: true })).toBeUndefined();
  });
  expect(receipts).toEqual([{ type: "secret_saved", name, via: "ios" }]);
  const output = await call({ action: "command", name, command: "service status", variable: "SERVICE" });
  expect(output.text.includes(value)).toBe(false);
  expect(output.text.includes("result [masked]")).toBe(true);
  await call({ action: "web", name, url: "https://example.org/" });
  await call({ action: "provider", name, provider: "moss/example" });
  expect(command && provider && web).toBe(true);
  expect((await call({ action: "list" })).text.includes("Read the calendar")).toBe(true);
  // Each no says its own cause, never what stood in a field.
  expect((await call({ action: "command", name: "other", command: "x", variable: "X" })).text).toBe("There is no saved secret other here that can be read: list shows them, request adds one.");
  expect((await call({ action: "request", name })).text).toStartWith("Say what it is for in purpose");
  expect((await call({ action: "web", name, url: 5 })).text).toBe("Check url. Never put a value in a field.");
  expect((await call({ action: "setting", name, id: "x", environment: "Studio" })).text).toBe("That environment can't be reached now. Nothing was changed.");
  approve = false;
  expect(await call({ action: "remove", name })).toEqual({ isError: true, text: "The person didn't allow it. Nothing was used or changed." });
  approve = true;
  expect((await call({ action: "remove", name })).isError).toBe(false);
  expect((await call({ action: "list" })).text).toBe("No secret is saved here yet: request adds one.");
  expect(JSON.stringify(events).includes(value)).toBe(false);
  expect(readFileSync(log.path, "utf8").includes(value)).toBe(false);
});

test("secure entry is for an app or a still-paired phone, and closes on cancellation", async () => {
  const prompts = new SecretPrompts(new MemorySecretStore(), () => {});
  const methods = prompts.methods(() => false);
  const stop = new AbortController();
  const waiting = prompts.ask("alpha", "calendar", "Read upcoming events", () => true, stop.signal);
  await Bun.sleep(0);
  expect(prompts.pending.size).toBe(1);
  await expect(methods["secret.pending"]!({}, { caller: { kind: "user", client: "android", device: "old" } })).rejects.toThrow();
  stop.abort();
  expect(await waiting).toBe(false);
  expect(prompts.pending.size).toBe(0);
});
