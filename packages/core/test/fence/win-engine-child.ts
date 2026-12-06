// A throwaway engine for the e2e row "an engine killed with a survivor alive" (win-fenced.e2e.test.ts): it runs ONE pool command (a
// script that starts a survivor outside the job and then waits) and is killed by its parent while that command runs. Not a test file.
// usage: bun win-engine-child.ts <mossHome> <userHome> <root> <script.ps1>
import { join } from "node:path";
import { MossFence } from "../../src/fence/fence";
import { fencedSpawner } from "../../src/fence/fenced-process";
import { windowsDeps } from "../../src/fence/win-fenced";
import { currentUserSid } from "../../src/platform/win-pipe";

const [moss, home, root, script] = process.argv.slice(2) as [string, string, string, string];
const fence = new MossFence({ home, mossHome: moss, os: "windows" });
const dep = { ...windowsDeps(moss, { ownerSid: currentUserSid(), programData: process.env.ProgramData ?? null }), comProblem: async () => null };
const spawner = fencedSpawner({ fence, windows: dep });
console.log("CHILD-STARTED");
const r = await spawner.run({
  command: `powershell -NoProfile -ExecutionPolicy Bypass -File '${script.replace(/\\/g, "/")}'`, cwd: root, env: {}, timeoutMs: 120_000,
  sandbox: { filesystem: { allowWrite: [root], denyWrite: [join(root, ".envrc"), join(root, ".git", "hooks")], denyRead: [] } },
  who: { caller: { kind: "session", sessionId: "e2e-child", sessionKind: "bot", bot: "alpha" } as never },
} as never);
console.log(`CHILD-RESULT ${r.kind}`);
