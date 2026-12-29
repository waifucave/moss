import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { SecretPrompts } from "../../src/settings-list/secret-prompts";
import { privateCommand, secretsTool } from "../../src/settings-list/secrets-tool";
import { ContractError } from "../../src/contracts/common";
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
    list: { list: async () => [], choices: async () => [], set: async () => { throw Error(); } },
    step: async () => ({}), routines: () => undefined,
    request: async req => { events.push(req); return approve; },
    dispatch: async (method, p) => {
      provider = method === "plugin.auth.signIn" && (p as {key:string}).key === value;
      return { state: "signed-in" };
    },
  };
  const t = secretsTool(deps, {
    prompts, computer: "Studio", blocked: () => [],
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
  expect((await call({ action: "list" })).text).toBe("[]");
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
  expect(await waiting).toBe("nothing");
  expect(prompts.pending.size).toBe(0);
});

/** The tool over a store of its own: what fails there is the test's choice. */
function mishaps() {
  const store = new MemorySecretStore(), prompts = new SecretPrompts(store, () => {}), methods = prompts.methods(() => true);
  const app = { caller: { kind: "user", client: "app" } } as const;
  const failing = new Set<string>(), set = store.set.bind(store);
  store.set = async (ref, ...rest) => { if ([...failing].some((f) => ref.name.startsWith(f))) throw new Error("the store is full"); return set(ref, ...rest); };
  const asked: string[] = [];
  const deps: SettingsTools & { bot: string } = {
    home: "/nowhere", session: "s_alpha", bot: "alpha", origin: () => "user", granted: () => true, step: async () => ({}), routines: () => undefined,
    list: { list: async () => [], choices: async () => [], set: async () => { throw new Error("no list"); } },
    request: async (card) => { asked.push(JSON.stringify(card)); return true; }, dispatch: async () => ({ state: "signed-in" }),
  };
  let runs = 0;
  const tool = secretsTool(deps, { prompts, computer: "Studio", blocked: () => [], command: async () => { runs++; return { kind: "exited", code: 0, stdout: "done", stderr: "", shell: "sh" }; }, fetch: async () => new Response("ok") });
  const call = async (input: Record<string, unknown>) => { const r = await tool.run(input); return { text: r.text, isError: r.isError === true }; };
  const enter = async (name: string, value: string | null) => {
    const said = call({ action: "request", name, purpose: "Read the calendar" });
    await until(() => prompts.pending.size > 0);
    await methods["secret.submit"]!({ request: [...prompts.pending.keys()][0]!, value }, app);
    return said;
  };
  return { store, set, prompts, methods, app, failing, deps, asked, call, enter, get runs() { return runs; } };
}
const until = async (ready: () => boolean) => { for (let i = 0; i < 200 && !ready(); i++) await Bun.sleep(1); };

test("a secret the person entered that couldn't be saved is not told as nothing entered", async () => {
  const m = mishaps();
  expect((await m.enter("calendar", null)).text).toBe("The person entered nothing for calendar. Nothing was saved.");
  m.failing.add("chat-secret:");
  const said = await m.enter("calendar", "test-value-1");
  expect(said.isError).toBe(true);
  expect(said.text).toContain("couldn't be saved");
  expect(said.text).not.toContain("entered nothing");
  expect(said.text).not.toContain("test-value-1");
});

test("a secret put to use is told as used, also when the note of its last use couldn't be kept", async () => {
  const m = mishaps();
  await m.enter("calendar", "test-value-1");
  m.failing.add("chat-used:");
  expect(await m.call({ action: "command", name: "calendar", command: "calendar sync", variable: "KEY" })).toEqual({ isError: false, text: "Exit 0\ndone\n" });
  expect(m.runs).toBe(1);
  expect((await m.call({ action: "provider", name: "calendar", provider: "example" })).text).toContain("Provider signed in.");
});

test("removing a name that isn't saved is told so, and asks the person nothing", async () => {
  const m = mishaps();
  await m.enter("calendar", "test-value-1");
  expect(await m.call({ action: "remove", name: "calender" })).toEqual({ isError: true, text: "There is no saved secret calender here: list shows them. Nothing was removed." });
  expect(m.asked).toEqual([]);
  expect((await m.call({ action: "remove", name: "calendar" })).isError).toBe(false);
  expect(m.asked).toHaveLength(1);
});

test("one saved secret that can't be read hides none of the others, and can be replaced or removed", async () => {
  const m = mishaps();
  await m.enter("calendar", "test-value-1");
  await m.set({ owner: { kind: "core" }, name: "chat-secret:mail" }, "{half");
  const names = (secrets: { name: string }[]) => secrets.map((s) => s.name).sort();
  expect(names(JSON.parse((await m.call({ action: "list" })).text))).toEqual(["calendar", "mail"]);
  const save = await m.methods["secret.save"]!({ name: "notes", purpose: "Read the notes", value: "test-value-2" }, m.app) as { secrets: { name: string; purpose: string }[] };
  expect(names(save.secrets)).toEqual(["calendar", "mail", "notes"]);
  expect((await m.call({ action: "command", name: "mail", command: "x", variable: "KEY" })).text).toContain("no saved secret mail here that can be read");
  expect((await m.methods["secret.remove"]!({ name: "mail" }, m.app) as typeof save).secrets.map((s) => s.name)).not.toContain("mail");
});

test("a secret saved or removed is told so, also when the note of its last use couldn't be taken away", async () => {
  const m = mishaps(), remove = m.store.delete.bind(m.store);
  m.store.delete = async (ref) => { if (ref.name.startsWith("chat-used:")) throw new Error("the store is busy"); return remove(ref); };
  expect((await m.enter("calendar", "test-value-1")).text).toStartWith("Saved");
  expect(await m.call({ action: "remove", name: "calendar" })).toMatchObject({ isError: false, text: expect.stringMatching(/^Removed/) });
});

test("a setting that doesn't take a saved secret says why, and never the value", async () => {
  const m = mishaps();
  await m.enter("calendar", "test-value-1");
  m.deps.list.list = async () => [{ computer: "Beta", device: "b".repeat(32), self: true, online: false, entries: [{ id: "plugin:notes.token", kind: "secret" }] }] as never;
  let failure: Error = new ContractError("computer_offline", "Beta is offline");
  m.deps.list.set = async () => { throw failure; };
  const set = () => m.call({ action: "setting", name: "calendar", id: "plugin:notes.token" });
  expect(await set()).toEqual({ isError: true, text: "The setting didn't take it: Beta is offline" });
  failure = new ContractError("invalid", "test-value-1 is no token");
  expect((await set()).text).toBe("The setting didn't take it: [masked] is no token");
  failure = new Error("test-value-1");
  expect((await set()).text).not.toContain("test-value-1");
});

test("a secret a web header can't carry is told so, and nothing is sent", async () => {
  const m = mishaps();
  for (const value of ["ひみつの鍵", "two\nlines"]) {
    await m.enter("calendar", value);
    const said = await m.call({ action: "web", name: "calendar", url: "https://example.com/" });
    expect([said.isError, said.text]).toEqual([true, expect.stringContaining("a web header can't carry")]);
    expect(said.text).not.toContain(value);
  }
});
