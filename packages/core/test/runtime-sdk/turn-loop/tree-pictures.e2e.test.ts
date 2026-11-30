// Lane XC: a Read of a picture or a PDF on another computer. Its bytes come to a copy the engine names in the
// session's scratch folder, the runtime's own Read shows that copy (the same code as a file of this computer's), and the
// copy goes when the call ends. The approval check lets exactly that one rewritten Read through, once.
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import type { TurnControl, TurnInput } from "../../../src/contracts/session-host";
import type { BotSessionContext, EffectiveBot } from "../../../src/bots/service";
import { botPaths } from "../../../src/bots/paths";
import { BotSessionDriver, REMOTE_READ_MAX, REMOTE_READS_DIR, type BotDriverDeps } from "../../../src/runtime-sdk/turn-loop/driver";
import { Cluster, type TestComputer, until } from "../../tree/cluster-support";
import { describeWithEmbeddedRuntime } from "../../helpers/embedded-runtime";
import { darwinTest } from "../../helpers/darwin-only";

let cluster: Cluster | undefined;
afterEach(() => { cluster?.close(); cluster = undefined; });

function control(): TurnControl {
  const ac = new AbortController();
  return { origin: "user", signal: ac.signal, onFold: () => () => {}, record: () => {} } as unknown as TurnControl;
}
const user = (text: string): TurnInput => ({ from: "user", text, device: "d_1", sentAt: Date.now(), clientMessageId: crypto.randomUUID() });
const results = (end: { text?: string }) => JSON.parse(end.text ?? "[]") as { name: string | null; isError: boolean; content: string }[];
const call = (tool: string, input: unknown) => `CALL ${tool} ${JSON.stringify(input)}`;

/** A small real PNG. */
function png(): Buffer {
  const w = 4, h = 3;
  const raw = Buffer.alloc((w * 3 + 1) * h, 0x7f);
  for (let y = 0; y < h; y++) raw[y * (w * 3 + 1)] = 0;
  const crc = (b: Buffer) => { let c = ~0; for (const x of b) { c ^= x; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); } return ~c >>> 0; };
  const chunk = (t: string, d: Buffer) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t, "latin1"), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

async function twoComputers(): Promise<{ alpha: TestComputer; beta: TestComputer }> {
  cluster = new Cluster();
  const alpha = await cluster.add("Alpha");
  const beta = await cluster.add("Beta");
  alpha.bots.push("luna");
  await cluster.join();
  await beta.node.registry.setLevel("Beta", "automatic", { via: "terminal" });
  await alpha.node.registry.setLevel("Alpha", "automatic", { via: "terminal" });
  await until(() => alpha.node.registry.get("Beta")?.level === "automatic", 5000, "Beta's level on Alpha");
  return { alpha, beta };
}

describeWithEmbeddedRuntime("a picture or a PDF on another computer through Read (lane XC)", (spawn) => {
  function driverOn(c: TestComputer, o: { failAfter?: number } = {}) {
    const bot: EffectiveBot = { id: "luna", name: "Luna", instructions: "You are Luna.", model: "winter-test/calls", modelFrom: "user", userLayer: [] };
    const ctx: BotSessionContext & { bot: EffectiveBot } = {
      bot, botId: "luna", sessionId: "b_luna", kind: "bot", computer: c.name, paths: botPaths(c.mossHome, "luna"),
      caller: { kind: "session", sessionId: "b_luna", sessionKind: "bot", bot: "luna" },
      current: () => bot, memoryBlock: () => "<memory>\nnothing yet\n</memory>",
      mayAct: () => true, whenMayAct: async () => {}, cacheCold: () => false,
    };
    mkdirSync(ctx.paths.scratch, { recursive: true });
    const allow: BotDriverDeps["canUseTool"] = () => async (_n, input) => ({ behavior: "allow", updatedInput: input as Record<string, unknown> });
    const n = c.node;
    return {
      ctx,
      driver: new BotSessionDriver(ctx, {
        home: c.mossHome, spawn, canUseTool: allow, sandbox: () => ({}), stopGraceMs: 5_000, log: () => {}, toolHoldMs: 200,
        tree: {
          directory: n.peers.directory(), resolve: (p, as) => n.tree.resolve(p, as), names: () => n.registry.list().map((x) => x.name),
          tools: {
            run: (tool, input, rc) => n.tools.run(tool, input, rc),
            // `failAfter`: the link drops after that many parts (a computer gone mid-fetch).
            fetchShownLocally: (input, rc, max, sink) => n.tools.fetchShownLocally(input, rc, max, o.failAfter === undefined ? sink : {
              begin: sink.begin,
              part: async (b) => { await sink.part(b); if (--o.failAfter! < 0) throw new Error("Beta is offline"); },
            }),
          },
        },
      }),
    };
  }
  const copies = (ctx: BotSessionContext) => { const d = join(ctx.paths.scratch, REMOTE_READS_DIR); return existsSync(d) ? readdirSync(d) : []; };

  test("the hand-off: a copy the engine names, 0600, the file's bytes; the approval check lets that one Read through once", async () => {
    const { alpha, beta } = await twoComputers();
    mkdirSync(join(beta.home, "pics"), { recursive: true });
    const bytes = png();
    writeFileSync(join(beta.home, "pics", "a.PNG"), bytes);
    const { ctx, driver } = driverOn(alpha);
    const h = driver.treeHooksForTest();
    const sig = new AbortController().signal;
    const raw = (id: string, input: Record<string, unknown>) => ({ hook_event_name: "PreToolUse", tool_name: "Read", tool_input: input, tool_use_id: id });
    try {
      const a = raw("call-1", { file_path: "home/Beta/pics/a.PNG" });
      await h.preTool(a, "call-1", sig);
      const out = await h.handOff(a, "call-1", sig) as { hookSpecificOutput: { updatedInput?: { file_path: string } } };
      const copy = out.hookSpecificOutput.updatedInput!.file_path;
      expect(copy.startsWith(join(ctx.paths.scratch, REMOTE_READS_DIR) + "/")).toBe(true);
      expect(copy).toMatch(/\/[0-9a-f-]{36}\.png$/);
      expect(Buffer.compare(readFileSync(copy), bytes)).toBe(0);
      expect(statSync(copy).mode & 0o777).toBe(0o600);
      // A second pass of the hooks: the same rewrite, nothing fetched again.
      expect(await h.handOff(a, "call-1", sig)).toEqual(out);
      expect(copies(ctx)).toHaveLength(1);
      let inner = 0;
      const can = h.canUse(async (_n, input) => (inner++, { behavior: "allow", updatedInput: input as Record<string, unknown> }));
      // Another input under the same call's mark (the model's own scratch path, another file): refused, the copy gone.
      const other = await can("Read", { file_path: join(ctx.paths.scratch, "other.png") }, { signal: sig, toolUseID: "call-1" } as never);
      expect(other?.behavior).toBe("deny");
      expect(copies(ctx)).toHaveLength(0);
      expect(inner).toBe(0);
      // Again, and the exact rewritten input: allowed once; the same input again rides on nothing.
      const b = raw("call-2", { file_path: "home/Beta/pics/a.PNG" });
      await h.preTool(b, "call-2", sig);
      const out2 = await h.handOff(b, "call-2", sig) as { hookSpecificOutput: { updatedInput: Record<string, unknown> } };
      const once = await can("Read", out2.hookSpecificOutput.updatedInput, { signal: sig, toolUseID: "call-2" } as never);
      expect(once?.behavior).toBe("allow");
      expect(inner).toBe(0);
      const twice = await can("Read", out2.hookSpecificOutput.updatedInput, { signal: sig, toolUseID: "call-2" } as never);
      expect(twice?.behavior).toBe("deny");
      // A model-written Read of a scratch path under another call id has no mark: the ordinary check judges it.
      await can("Read", { file_path: join(ctx.paths.scratch, "mine.png") }, { signal: sig, toolUseID: "call-3" } as never);
      expect(inner).toBe(1);
    } finally {
      await driver.stop();
    }
    expect(existsSync(join(ctx.paths.scratch, REMOTE_READS_DIR))).toBe(false);
  }, 60_000);

  test("past the cap nothing is fetched and the refusal names cp; a fetch cut off mid-way leaves no copy", async () => {
    const { alpha, beta } = await twoComputers();
    // A sparse file one byte past the cap: its size is said, its bytes are never read.
    writeFileSync(join(beta.home, "huge.png"), "");
    truncateSync(join(beta.home, "huge.png"), REMOTE_READ_MAX + 1);
    writeFileSync(join(beta.home, "doc.pdf"), Buffer.alloc(9 * 1024 * 1024, 0x25));
    const { ctx, driver } = driverOn(alpha, { failAfter: 0 });
    const h = driver.treeHooksForTest();
    const sig = new AbortController().signal;
    try {
      const big = { hook_event_name: "PreToolUse", tool_name: "Read", tool_input: { file_path: "home/Beta/huge.png" }, tool_use_id: "c1" };
      await h.preTool(big, "c1", sig);
      const r = await h.handOff(big, "c1", sig) as { hookSpecificOutput: { toolResult: { content: string; isError: boolean } } };
      expect(r.hookSpecificOutput.toolResult).toEqual({ isError: true, content: `Error: Beta: home/Beta/huge.png is an image (${REMOTE_READ_MAX + 1} bytes) on Beta, past the ${REMOTE_READ_MAX} bytes Read brings from another computer. Copy it here with Bash: cp home/Beta/huge.png home/Alpha/… and Read the copy.` });
      expect(copies(ctx)).toHaveLength(0);
      // Two parts (9 MiB); the link drops after the first: an error, and the partial copy removed.
      const pdf = { hook_event_name: "PreToolUse", tool_name: "Read", tool_input: { file_path: "home/Beta/doc.pdf" }, tool_use_id: "c2" };
      await h.preTool(pdf, "c2", sig);
      const cut = await h.handOff(pdf, "c2", sig) as { hookSpecificOutput: { toolResult: { content: string; isError: boolean } } };
      expect(cut.hookSpecificOutput.toolResult).toEqual({ isError: true, content: "Error: Beta: Beta is offline" });
      expect(copies(ctx)).toHaveLength(0);
    } finally {
      await driver.stop();
    }
  }, 60_000);

  darwinTest("cd into a folder here, then cp to Beta: the direct path; a failed command on Beta naming Alpha's path is told where it is", async () => {
    const { alpha, beta } = await twoComputers();
    mkdirSync(join(alpha.home, "proj"), { recursive: true });
    writeFileSync(join(alpha.home, "proj", "a.txt"), "from Alpha");
    const { driver } = driverOn(alpha);
    try {
      const r = results(await driver.turn(user([
        call("Bash", { command: "cd home/Alpha/proj && cp a.txt home/Beta/" }),
        call("Bash", { command: "cd home/Beta && cat home/Alpha/proj/a.txt" }),
      ].join("\n")), control()));
      expect(r[0]?.isError).toBe(false);
      expect(readFileSync(join(beta.home, "a.txt"), "utf8")).toBe("from Alpha");
      expect(r[1]?.content).toContain("home/Alpha/proj/a.txt is on Alpha; this command ran on Beta. Run it there (`cd home/Alpha/proj && <command>`) or copy the files here first (`cp home/Alpha/proj/a.txt <a folder here>`).");
    } finally {
      await driver.stop();
    }
  }, 90_000);

  darwinTest("in a real turn: the picture and the PDF on Beta are read; no result names the copy, and no copy is left", async () => {
    const { alpha, beta } = await twoComputers();
    writeFileSync(join(beta.home, "a.png"), png());
    writeFileSync(join(beta.home, "doc.pdf"), "%PDF-1.4\n1 0 obj << /Type /Page >> endobj\n%%EOF\n");
    const { ctx, driver } = driverOn(alpha);
    try {
      const r = results(await driver.turn(user([
        call("Read", { file_path: "home/Beta/a.png" }),
        call("Read", { file_path: "home/Beta/doc.pdf" }),
      ].join("\n")), control()));
      expect([r[0]?.isError, r[1]?.isError]).toEqual([false, false]);
      expect(r[1]?.content.startsWith("[PDF: home/Beta/doc.pdf (")).toBe(true);
      for (const x of r) expect(x.content).not.toContain(REMOTE_READS_DIR);
      expect(copies(ctx)).toHaveLength(0);
    } finally {
      await driver.stop();
    }
  }, 90_000);
});
