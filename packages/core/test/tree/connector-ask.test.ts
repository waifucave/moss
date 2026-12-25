// A connector's tool here, called from another environment of the person's: at Ask it needs their answer, with no reviewer first; at Always allow
// it runs; a plugin's own tool is judged at the level as before.
import { expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ToolSettingAnswer } from "../../src/approvals/tool-permissions";
import { FakeClock } from "../../src/contracts/fakes/clock";
import { LocalHolder } from "../../src/tree/holder";
import { TreeService } from "../../src/tree/service";

const PEER = "b".repeat(32);

test("Ask of a connector needs the person's answer and skips the reviewer; Always allow runs; Ask of a plugin's own tool goes to the reviewer", async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "moss-connector-ask-")));
  try {
    for (const [set, ran, reviewed] of [[{ setting: "ask", readOnly: false }, 0, 0], [{ setting: "allow" }, 1, 0], [undefined, 1, 1]] as [ToolSettingAnswer | undefined, number, number][]) {
      const clock = new FakeClock(), handlers = new Map<string, (raw: unknown, from: string) => Promise<unknown>>();
      const transport = { handle: (m: string, f: (raw: unknown, from: string) => Promise<unknown>) => { handlers.set(m, f); return () => {}; }, watch: () => () => {}, connect: async () => ({ notify: () => {} }) } as never;
      let calls = 0, asked = 0;
      const service = new TreeService({
        transport, clock, holder: new LocalHolder({ clock, name: () => "Studio", home }), mayCall: () => true, level: () => "ask-risky",
        mcp: async () => { calls++; return { output: "done", isError: false }; }, mcpSetting: () => set, reviewer: async () => { asked++; return "safe"; },
      });
      const err = await handlers.get("tool.run")!({ session: "s_luna", callId: "c1", epoch: 1, tool: "mcp__blender__render", input: {}, level: "ask-risky" }, PEER).then(() => undefined, (e: { code?: string; detail?: { needsAnswer?: boolean } }) => e);
      expect([set?.setting, calls, asked, err?.detail?.needsAnswer]).toEqual([set?.setting, ran, reviewed, ran === 1 ? undefined : true]);
      service.close();
    }
  } finally { rmSync(home, { recursive: true, force: true }); }
});
