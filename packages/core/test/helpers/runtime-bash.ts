// TEST HELPER: one Bash command run by the agent runtime's REAL path, as the engine's own sessions run one: a session in the runtime's embedded Worker (`spawnEmbeddedWorker`), the command given to the
// runtime's Bash tool (a mock model that calls it, `winter-test/calls`), the session's sandbox settings as the bot's driver hands them, and the host's per-command `sandboxFor` answering for each
// command. So everything the runtime does between the answer and the spawn is in the row: the merge with the person's floor, the check that a socket root lies inside a write root, the check that it
// is a volume of its own (`checkSocketRootDevices`, `checkSocketRootsAreVolumes`), and the Seatbelt profile it renders. Nothing here builds a profile by hand.
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { envName, query, WINTER_BRAND, type SdkMessage } from "@waifucave/clover-agent-sdk";
import { spawnEmbeddedWorker } from "@waifucave/clover-agent-runtime/embedded-host";

export interface RuntimeBash {
  /** The command's output, or the refusal text when the runtime did not run it. */
  result: string;
  /** True when the runtime did not run the command, or it ended in error (a refusal of the per-command answer shows here with its reason). */
  isError: boolean;
}

export async function bashThroughRuntime(o: {
  cwd: string;
  command: string;
  /** The session's sandbox settings (what the driver hands the runtime as `sandbox`). */
  sandbox?: Record<string, unknown>;
  /** The host's per-command answer (`socketDiskCommandSandbox(...)(session, base).sandboxFor`). */
  sandboxFor?: (...a: never[]) => unknown;
  sandboxForEnded?: (answer: never) => void;
  /** A time limit on the whole row. */
  boundMs?: number;
}): Promise<RuntimeBash> {
  // The session's environment is THIS object alone: an explicit `env` REPLACES the child's environment (the SDK's `Options.env`, and the embedded Worker is made with `new Worker(entry, { env })`, so it does not merge with the
  // process's). It carries a throwaway HOME (without one the runtime's `homedir()` falls back to the account's real home), TMPDIR, and the runtime's own home: nothing of the person's is named. The model is the runtime's scripted in-process double
  // (`winter-test/calls`, resolved before any catalog or credential, no network).
  const home = realpathSync(mkdtempSync(join(tmpdir(), "rb-")));
  const tmp = join(home, "tmp");
  mkdirSync(tmp);
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), o.boundMs ?? 90_000);
  const messages: SdkMessage[] = [];
  try {
    for await (const m of query({
      prompt: `CALL Bash ${JSON.stringify({ command: o.command })}`,
      options: {
        model: "winter-test/calls",
        cwd: o.cwd,
        env: { PATH: process.env.PATH ?? "/usr/bin:/bin", [envName(WINTER_BRAND, "HOME")]: home, [envName(WINTER_BRAND, "DISABLE_GIT_INSTRUCTIONS")]: "1", HOME: home, TMPDIR: tmp },
        allowedTools: ["Bash"],
        abortController: abort,
        // The permission step is not what these rows are about: every Bash call is allowed, so what runs (or is refused) is decided by the sandbox and the per-command answer alone.
        canUseTool: async (_name: string, input: Record<string, unknown>) => ({ behavior: "allow", updatedInput: input }),
        ...(o.sandbox !== undefined ? { sandbox: o.sandbox, sandboxFromHost: true } : {}),
        spawnClaudeCodeProcess: (spawn: never) => spawnEmbeddedWorker({
          workerEntry: fileURLToPath(import.meta.resolve("@waifucave/clover-agent-runtime/embedded-worker")),
          spawn,
          ...(o.sandboxFor !== undefined ? { sandboxFor: o.sandboxFor as never } : {}),
          ...(o.sandboxForEnded !== undefined ? { sandboxForEnded: o.sandboxForEnded as never } : {}),
        }),
      } as unknown as Parameters<typeof query>[0]["options"],
    })) messages.push(m);
  } finally { clearTimeout(timer); rmSync(home, { recursive: true, force: true }); }
  const result = messages.find((m) => (m as { type?: string }).type === "result") as { result?: string } | undefined;
  if (result === undefined) throw new Error("the runtime's session ended with no result (it was stopped or timed out): the row says nothing");
  const parsed = JSON.parse(result.result ?? "[]") as Array<{ name: string; isError: boolean; content: string }>;
  return { result: parsed[0]?.content ?? "", isError: parsed[0]?.isError ?? true };
}
