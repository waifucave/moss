// What MOSS's per-command sandbox relies on (lane XC; agent runtime 0.0.99's `sandboxFor` across the embedded Worker):
// the runtime UNIONS an answer's write roots with the session's (its folder, its added folders, its temp), so an answer
// can never make one spawn narrower by its roots; what keeps a mount command off a place is the answer's DENIES, which
// the runtime must take WHOLE. Pinned here through the real path: a session in an embedded Worker, its Bash spawn given
// an answer that denies writes (and reads) to a folder INSIDE the session's own folder, under the real sandbox. Temp
// homes only; the test keychain service.
import { afterAll, expect } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { query, type SdkMessage } from "@waifucave/clover-agent-sdk";
import { spawnEmbeddedWorker } from "@waifucave/clover-agent-runtime/embedded-host";
import { createEmbeddedSessionHost } from "../../src/runtime-sdk/embedded";
import { buildCoreBrand } from "../../src/runtime-sdk/brand";
import { darwinTest } from "../helpers/darwin-only";
import { runtimeBotSettings } from "../helpers/runtime-profile";

const temps: string[] = [];
const temp = (label: string) => { const d = realpathSync(mkdtempSync(join(tmpdir(), `answer-denies-${label}-`))); temps.push(d); return d; };
const hosts: { shutdown(ms?: number): Promise<void> }[] = [];
afterAll(async () => {
  for (const h of hosts.splice(0)) await h.shutdown(10_000);
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** The settings a `sandboxFor` answer is (the runtime's `SandboxSettings`). */
type Answer = Awaited<ReturnType<NonNullable<Parameters<typeof spawnEmbeddedWorker>[0]["sandboxFor"]>>>;

async function bash(cwd: string, command: string, answer?: () => Answer, session?: { home: string; userHome: string; sandbox: unknown; tool?: { name: string; input: unknown } }): Promise<string> {
  const call = session?.tool ?? { name: "Bash", input: { command } };
  const home = session?.home ?? temp("moss"), userHome = session?.userHome ?? temp("user");
  const host = createEmbeddedSessionHost({ home, spawnWorker: (o) => spawnEmbeddedWorker({ ...o, ...(answer ? { sandboxFor: async () => answer() } : {}) }) });
  hosts.push(host);
  const messages: SdkMessage[] = [];
  for await (const m of query({
    prompt: `CALL ${call.name} ${JSON.stringify(call.input)}`,
    options: {
      model: "winter-test/calls", cwd, persistSession: false, brand: buildCoreBrand(undefined, home), allowedTools: [call.name],
      env: { HOME: userHome, MOSS_HOME: home, MOSS_DISABLE_GIT_INSTRUCTIONS: "1", MOSS_KEYCHAIN_SERVICE: "com.waifucave.moss.core.test-isolated" },
      spawnClaudeCodeProcess: (o) => host.spawn(o),
      // The shipping path (the bot driver's): MOSS's drawn settings as the session's sandbox, marked as the host's own.
      ...(session ? { sandbox: session.sandbox, sandboxFromHost: true } : {}),
    } as Parameters<typeof query>[0]["options"],
  })) messages.push(m);
  const result = messages.find((m) => (m as { type?: string }).type === "result") as { result?: string } | undefined;
  return JSON.stringify(result?.result ?? "");
}

darwinTest("a sandboxFor answer's denies hold inside the session's own folder (the runtime takes them whole; the unioned roots never re-open them)", async () => {
  const cwd = temp("cwd");
  const held = join(cwd, "held"), free = join(cwd, "free");
  mkdirSync(held);
  mkdirSync(free);
  writeFileSync(join(held, "secret.txt"), "TOKEN-ANSWER-DENIES");
  const command = `touch ${held}/w; echo "w=$?"; touch ${free}/w; echo "f=$?"; cat ${held}/secret.txt; echo "r=$?"`;
  // Control: the session's own settings let the command write and read both folders.
  const control = await bash(cwd, command);
  expect(control, control).toContain("w=0");
  expect(existsSync(join(held, "w"))).toBe(true);
  rmSync(join(held, "w"));
  // The answer names no write roots at all (the runtime adds the session's) and denies the one folder inside them.
  const out = await bash(cwd, command, () => ({ filesystem: { allowWrite: [], denyWrite: [held], denyRead: [held] } }) as Answer);
  expect(out, out).toContain("f=0"); // the session's folder, unioned in: still writable
  expect(out, out).not.toContain("w=0");
  expect(existsSync(join(held, "w"))).toBe(false);
  expect(out, out).not.toContain("TOKEN-ANSWER-DENIES");
  expect(out, out).toMatch(/r=[1-9]/);
}, 120_000);

darwinTest("condition 24 through the shipping path (the session's sandbox, sandboxFromHost, an embedded Worker): its own home/ read by the shell and by Read, at once and statically; another bot's never", async () => {
  const root = temp("c24");
  const mossHome = join(root, ".moss"), userHome = join(root, "user");
  const scratch = join(mossHome, "scratch", "luna"), other = join(mossHome, "scratch", "sol");
  for (const d of [join(scratch, "home", "Studio"), join(other, "home", "Studio"), userHome]) mkdirSync(d, { recursive: true });
  writeFileSync(join(scratch, "home", "Studio", "mine.txt"), "TOKEN-MINE");
  writeFileSync(join(other, "home", "Studio", "theirs.txt"), "TOKEN-THEIRS");
  // Writes there: the permission check asks first (a write deny); runtime-profile.test.ts pins them under Seatbelt.
  const command = `cat ${scratch}/home/Studio/mine.txt; ls ${scratch}/home; cat ${other}/home/Studio/theirs.txt; echo done`;
  const session = { home: mossHome, userHome, sandbox: runtimeBotSettings({ mossHome, scratch, home: userHome }) };
  const shell = await bash(scratch, command, undefined, session);
  expect(shell, shell).toContain("done");
  expect(shell, shell).toContain("TOKEN-MINE");
  expect(shell, shell).toContain("Studio");
  expect(shell, shell).not.toContain("TOKEN-THEIRS");
  // The file tools meet the same settings.
  const mine = await bash(scratch, "", undefined, { ...session, tool: { name: "Read", input: { file_path: join(scratch, "home", "Studio", "mine.txt") } } });
  expect(mine, mine).toContain("TOKEN-MINE");
  const theirs = await bash(scratch, "", undefined, { ...session, tool: { name: "Read", input: { file_path: join(other, "home", "Studio", "theirs.txt") } } });
  expect(theirs, theirs).not.toContain("TOKEN-THEIRS");
}, 120_000);
