// A holder's executor for the tests that need a command to keep its input: a plain shell through `RUN_AS_USER` with the call's input port (the
// daemon's own executor does the same through the runtime's `runCommand`). `seen.aborted` records the call ids whose cancel reached it.
import { RUN_AS_USER } from "../../src/fence/spawn";
import type { ToolExecutor } from "../../src/tree/service";

export function stdinExecutor(seen: { aborted: string[] } = { aborted: [] }): ToolExecutor {
  return {
    async run(_tool, input, ctx) {
      const { command } = input as { command: string };
      const r = await RUN_AS_USER.run({
        command, cwd: ctx.cwd, env: { PATH: process.env.PATH ?? "" }, timeoutMs: 60_000, signal: ctx.signal, who: { caller: ctx.as },
        ...(ctx.stdin === undefined ? {} : { stdinPort: ctx.stdin }),
        onOutput: (t, s) => ctx.output(t, s),
      });
      if (ctx.signal.aborted) seen.aborted.push(ctx.callId);
      if (r.kind === "refused") return { output: { error: "refused", message: r.reason }, isError: true };
      return { output: { stdout: r.stdout, stderr: r.stderr, code: r.kind === "exited" ? r.code : null, aborted: ctx.signal.aborted }, isError: false };
    },
  };
}
