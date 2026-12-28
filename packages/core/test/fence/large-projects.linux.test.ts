import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MossFence } from "../../src/fence/fence";
import { fencedSpawner } from "../../src/fence/fenced-process";
import { withPersonReads } from "../../src/fence/person-fence";

describe.skipIf(process.platform !== "linux")("a bot's Linux command with many project folders", () => {
  for (const count of [1_000, 5_000, 20_000]) test(`${count} folders keep the first and last masks and an unrelated project`, async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-large-")));
    const home = join(root, "home"), moss = join(home, ".moss"), temp = join(root, "temp"), cwd = join(home, "work");
    const projects = join(moss, "sdk", "projects");
    const folder = (i: number) => join(projects, "project " + String(i).padStart(5, "0"));
    try {
      for (const d of [temp, cwd, join(projects, "other")]) mkdirSync(d, { recursive: true });
      writeFileSync(join(projects, "other", "ordinary"), "visible\n");
      for (let i = 0; i < count; i++) {
        mkdirSync(folder(i));
        writeFileSync(join(folder(i), "state.provider-state.jsonl"), "dummy\n");
      }
      const literal = join(cwd, "held");
      writeFileSync(literal, "dummy\n");
      const fence = withPersonReads(new MossFence({ os: "linux", home, mossHome: moss, temp }), () => ({ literal: [literal] }) as never, "linux");
      const spawner = fencedSpawner({ fence });
      const checks = [literal, ...[0, count - 1].map(i => join(folder(i), "state.provider-state.jsonl"))]
        .map(p => `if read -r line < '${p}' 2>/dev/null; then exit 1; fi`);
      const command = ["echo ready", ...checks, `cat '${join(projects, "other", "ordinary")}'`].join("\n");
      const begin = performance.now();
      let started: number | undefined;
      const result = await spawner.run({ command, cwd, env: { PATH: "/usr/bin:/bin", HOME: home }, timeoutMs: 60_000,
        onOutput: (_, stream) => { if (stream === "stdout") started ??= performance.now() - begin; },
        who: { caller: { kind: "session", sessionId: "s1", sessionKind: "bot", bot: "luna" } } });
      console.log(`[large-projects] folders=${count} first-output-ms=${started?.toFixed(1) ?? "none"} total-ms=${(performance.now() - begin).toFixed(1)}`);
      expect(result).toMatchObject({ kind: "exited", code: 0, stdout: "ready\nvisible\n" });
      expect(started).toBeDefined();
    } finally { rmSync(root, { recursive: true, force: true }); }
  }, 90_000);
});
