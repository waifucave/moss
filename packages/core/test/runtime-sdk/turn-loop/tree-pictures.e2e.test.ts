// Lane XC: a Read of a picture or a PDF on another computer. Its bytes come to a copy the engine names in the
// session's folder of copies, `<MOSS home>/remote-reads/<session>/` (no bot command writes there; only that
// session reads its folder), the runtime's own Read shows that copy (the same code as a file of this computer's), and
// the copy goes when the call ends. The approval check lets exactly that one rewritten Read through, once.
import { afterEach, expect, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import type { TurnControl, TurnInput } from "../../../src/contracts/session-host";
import type { BotSessionContext, EffectiveBot } from "../../../src/bots/service";
import { botPaths } from "../../../src/bots/paths";
import { BotSessionDriver, botFileFence, ownedFolderChain, REMOTE_READ_MAX, type BotDriverDeps } from "../../../src/runtime-sdk/turn-loop/driver";
import { botSandboxSettings, remoteReadsFolder, sweepRemoteReads } from "../../../src/fence/sandbox-settings";
import { MossFence } from "../../../src/fence/fence";
import { hostOs } from "../../../src/tree/names";
import { botPathsJudge } from "../../../src/approvals/bot-check";
import { LEVELS, type Level } from "@waifucave/moss-protocol";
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
  /** `sandboxed`: the settings the daemon draws (`botSandboxSettings` at that level, the file fence), not none. */
  /** `withoutCopiesDeny`: the drawn settings without the copies' folder deny (so no pattern form): a control row. */
  function driverOn(c: TestComputer, o: { failAfter?: number; onPart?: () => void; botId?: string; sandboxed?: () => Level; withoutCopiesDeny?: true } = {}) {
    const id = o.botId ?? "luna";
    const bot: EffectiveBot = { id, name: id, instructions: `You are ${id}.`, model: "winter-test/calls", modelFrom: "user", userLayer: [] };
    const ctx: BotSessionContext & { bot: EffectiveBot } = {
      bot, botId: id, sessionId: `b_${id}`, kind: "bot", computer: c.name, paths: botPaths(c.mossHome, id),
      caller: { kind: "session", sessionId: `b_${id}`, sessionKind: "bot", bot: id },
      current: () => bot, memoryBlock: () => "<memory>\nnothing yet\n</memory>",
      mayAct: () => true, whenMayAct: async () => {}, cacheCold: () => false,
    };
    mkdirSync(ctx.paths.scratch, { recursive: true });
    const allow: BotDriverDeps["canUseTool"] = () => async (_n, input) => ({ behavior: "allow", updatedInput: input as Record<string, unknown> });
    const n = c.node;
    // A temp folder of the test's own: the system's whole temp folder as a write root would have Linux's runtime hold a
    // folder for every protected name missing under everything there (CI's /tmp: past bubblewrap's 9000 arguments).
    const temp = join(c.home, "tmp-moss");
    mkdirSync(temp, { recursive: true });
    const fence = new MossFence({ home: c.home, mossHome: c.mossHome, temp });
    const level = o.sandboxed;
    const drawn = level === undefined ? {} : {
      sandbox: (x: BotSessionContext) => {
        const st = botSandboxSettings(fence.forCaller(x.caller).policy(), {
          mossHome: c.mossHome, userHome: c.home, level: level(), ownFolders: [x.paths.scratch, x.paths.root], pathFolders: [],
        });
        if (o.withoutCopiesDeny !== true) return st;
        return { ...st, filesystem: { ...st.filesystem, denyRead: (st.filesystem?.denyRead ?? []).filter((d) => d !== join(c.mossHome, "remote-reads")) } };
      },
      fileFence: botFileFence(fence, c.mossHome, hostOs(), c.home),
    };
    return {
      ctx,
      driver: new BotSessionDriver(ctx, {
        home: c.mossHome, spawn, canUseTool: allow, sandbox: () => ({}), stopGraceMs: 5_000, log: () => {}, toolHoldMs: 200, ...drawn,
        tree: {
          directory: n.peers.directory(), resolve: (p, as) => n.tree.resolve(p, as), names: () => n.registry.list().map((x) => x.name),
          tools: {
            run: (tool, input, rc) => n.tools.run(tool, input, rc),
            // `failAfter`: the link drops after that many parts (a computer gone mid-fetch).
            fetchShownLocally: (input, rc, max, sink) => n.tools.fetchShownLocally(input, rc, max, o.failAfter === undefined && o.onPart === undefined ? sink : {
              begin: sink.begin,
              part: async (b) => {
                await sink.part(b);
                o.onPart?.();
                if (o.failAfter !== undefined && --o.failAfter < 0) throw new Error("Beta is offline");
              },
            }),
          },
          // This computer's judgement of what a call does on its disk (lane XC's C): the bot check's own, over a broker
          // that says yes, as \`canUseTool\` here does.
          judgeHere: (jctx, origin, signal) => botPathsJudge({ request: async () => ({ allowed: true, by: "level" as const }) })(jctx, origin, signal),
        },
      }),
    };
  }
  const folderOf = (c: TestComputer, ctx: BotSessionContext) => remoteReadsFolder(c.mossHome, ctx.sessionId, hostOs());
  const copiesIn = (c: TestComputer) => (ctx: BotSessionContext) => { const d = folderOf(c, ctx); return existsSync(d) ? readdirSync(d) : []; };

  test("the hand-off: a copy the engine names, 0600, the file's bytes; the approval check lets that one Read through once", async () => {
    const { alpha, beta } = await twoComputers();
    mkdirSync(join(beta.home, "pics"), { recursive: true });
    const bytes = png();
    writeFileSync(join(beta.home, "pics", "a.PNG"), bytes);
    const { ctx, driver } = driverOn(alpha);
    const copies = copiesIn(alpha);
    const h = driver.treeHooksForTest();
    const sig = new AbortController().signal;
    const raw = (id: string, input: Record<string, unknown>) => ({ hook_event_name: "PreToolUse", tool_name: "Read", tool_input: input, tool_use_id: id });
    try {
      const a = raw("call-1", { file_path: "home/Beta/pics/a.PNG" });
      await h.preTool(a, "call-1", sig);
      const out = await h.handOff(a, "call-1", sig) as { hookSpecificOutput: { updatedInput?: { file_path: string } } };
      const copy = out.hookSpecificOutput.updatedInput!.file_path;
      expect(copy.startsWith(join(alpha.mossHome, "remote-reads", "b_luna") + "/")).toBe(true);
      expect(copy).toMatch(/\/[0-9a-f-]{36}\.png$/);
      expect(Buffer.compare(readFileSync(copy), bytes)).toBe(0);
      expect(statSync(copy).mode & 0o777).toBe(0o600);
      // The folders on the way the engine made: 0700, one level at a time.
      for (const d of [join(alpha.mossHome, "remote-reads"), folderOf(alpha, ctx)]) expect(lstatSync(d).mode & 0o777).toBe(0o700);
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
    // The session's end: the folder removed with a plain rmdir; remote-reads itself stays.
    expect(existsSync(folderOf(alpha, ctx))).toBe(false);
    expect(existsSync(join(alpha.mossHome, "remote-reads"))).toBe(true);
  }, 60_000);

  test("past the cap nothing is fetched and the refusal names cp; a fetch cut off mid-way leaves no copy", async () => {
    const { alpha, beta } = await twoComputers();
    // A sparse file one byte past the cap: its size is said, its bytes are never read.
    writeFileSync(join(beta.home, "huge.png"), "");
    truncateSync(join(beta.home, "huge.png"), REMOTE_READ_MAX + 1);
    writeFileSync(join(beta.home, "doc.pdf"), Buffer.alloc(9 * 1024 * 1024, 0x25));
    const { ctx, driver } = driverOn(alpha, { failAfter: 0 });
    const copies = copiesIn(alpha);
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
      expect([r[0]?.isError, r[0]?.content]).toEqual([false, ""]);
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
    const copies = copiesIn(alpha);
    try {
      const r = results(await driver.turn(user([
        call("Read", { file_path: "home/Beta/a.png" }),
        call("Read", { file_path: "home/Beta/doc.pdf" }),
      ].join("\n")), control()));
      expect([r[0]?.isError, r[1]?.isError]).toEqual([false, false]);
      expect(r[1]?.content.startsWith("[PDF: home/Beta/doc.pdf (")).toBe(true);
      for (const x of r) expect(x.content).not.toContain("remote-reads");
      expect(copies(ctx)).toHaveLength(0);
    } finally {
      await driver.stop();
    }
  }, 90_000);

  test("a link at the old place does nothing; a link or a file at any part of the new path refuses the fetch, nothing goes through it", async () => {
    const { alpha, beta } = await twoComputers();
    writeFileSync(join(beta.home, "a.png"), png());
    const { ctx, driver } = driverOn(alpha);
    const h = driver.treeHooksForTest();
    const sig = new AbortController().signal;
    const elsewhere = mkdtempSync(join(tmpdir(), "moss-rr-elsewhere-"));
    let n = 0;
    const fetch = async () => {
      const id = `l${++n}`;
      const a = { hook_event_name: "PreToolUse", tool_name: "Read", tool_input: { file_path: "home/Beta/a.png" }, tool_use_id: id };
      await h.preTool(a, id, sig);
      return await h.handOff(a, id, sig) as { hookSpecificOutput: { updatedInput?: { file_path: string }; toolResult?: { content: string; isError: boolean } } };
    };
    try {
      // The old places (`<scratch>/.remote-reads`, `run/remote-reads`) links: never used.
      symlinkSync(elsewhere, join(ctx.paths.scratch, ".remote-reads"));
      mkdirSync(join(alpha.mossHome, "run"), { recursive: true });
      symlinkSync(elsewhere, join(alpha.mossHome, "run", "remote-reads"));
      const ok = await fetch();
      expect(ok.hookSpecificOutput.updatedInput?.file_path.startsWith(folderOf(alpha, ctx) + "/")).toBe(true);
      expect(readdirSync(elsewhere)).toEqual([]);
      await driver.stop();
      const reads = join(alpha.mossHome, "remote-reads");
      const own = folderOf(alpha, ctx);
      // Each part of the way a link to a folder that's there, or a file: the fetch refused, nothing in the target.
      const cases: [string, () => void][] = [
        ["the session's folder a link", () => symlinkSync(elsewhere, own)],
        ["remote-reads a link", () => { rmSync(reads, { recursive: true, force: true }); symlinkSync(elsewhere, reads); }],
        ["the session's folder a file", () => { rmSync(reads, { recursive: true, force: true }); mkdirSync(reads, { mode: 0o700 }); writeFileSync(own, "x"); }],
      ];
      for (const [what, plant] of cases) {
        plant();
        const again = driverOn(alpha);
        try {
          const hh = again.driver.treeHooksForTest();
          const id = `x${++n}`;
          const a = { hook_event_name: "PreToolUse", tool_name: "Read", tool_input: { file_path: "home/Beta/a.png" }, tool_use_id: id };
          await hh.preTool(a, id, sig);
          const r = await hh.handOff(a, id, sig) as { hookSpecificOutput: { updatedInput?: unknown; toolResult?: { content: string; isError: boolean } } };
          expect([what, r.hookSpecificOutput.updatedInput, r.hookSpecificOutput.toolResult?.isError]).toEqual([what, undefined, true]);
          expect([what, r.hookSpecificOutput.toolResult?.content]).toEqual([what, expect.stringContaining("a copy can't be made here")]);
          expect([what, readdirSync(elsewhere)]).toEqual([what, []]);
        } finally {
          await again.driver.stop();
        }
        // Undo the plant: the link or file itself only.
        for (const p of [own, reads]) {
          try { if (lstatSync(p).isSymbolicLink() || lstatSync(p).isFile()) rmSync(p); } catch { /* not there */ }
        }
        mkdirSync(reads, { recursive: true, mode: 0o700 });
      }
      // The session's end with a link where its folder was: the link's target is never emptied.
      writeFileSync(join(elsewhere, "keep.txt"), "kept");
      symlinkSync(elsewhere, own);
      const last = driverOn(alpha);
      await last.driver.stop();
      expect(readFileSync(join(elsewhere, "keep.txt"), "utf8")).toBe("kept");
    } finally {
      await driver.stop();
      rmSync(elsewhere, { recursive: true, force: true });
    }
  }, 90_000);

  test("the copy is gone after a cancel mid-fetch, and at a turn's end when no result came for its call", async () => {
    const { alpha, beta } = await twoComputers();
    writeFileSync(join(beta.home, "doc.pdf"), Buffer.alloc(9 * 1024 * 1024, 0x25));
    writeFileSync(join(beta.home, "a.png"), png());
    const ac = new AbortController();
    const { ctx, driver } = driverOn(alpha, { onPart: () => ac.abort() });
    const copies = copiesIn(alpha);
    const h = driver.treeHooksForTest();
    try {
      // Cancelled after the first of two parts: an error, the partial copy removed.
      const pdf = { hook_event_name: "PreToolUse", tool_name: "Read", tool_input: { file_path: "home/Beta/doc.pdf" }, tool_use_id: "k1" };
      await h.preTool(pdf, "k1", ac.signal);
      const r = await h.handOff(pdf, "k1", ac.signal) as { hookSpecificOutput: { toolResult: { isError: boolean } } };
      expect(r.hookSpecificOutput.toolResult.isError).toBe(true);
      expect(copies(ctx)).toHaveLength(0);
    } finally {
      await driver.stop();
    }
    // A copy made for a call whose result never came: the turn's end removes it.
    const second = driverOn(alpha);
    const h2 = second.driver.treeHooksForTest();
    const sig = new AbortController().signal;
    try {
      const a = { hook_event_name: "PreToolUse", tool_name: "Read", tool_input: { file_path: "home/Beta/a.png" }, tool_use_id: "k2" };
      await h2.preTool(a, "k2", sig);
      await h2.handOff(a, "k2", sig);
      expect(copies(second.ctx)).toHaveLength(1);
      await second.driver.turn(user(call("Glob", { pattern: "*.none" })), control());
      expect(copies(second.ctx)).toHaveLength(0);
      // The folder itself stays until the session ends.
      expect(existsSync(folderOf(alpha, second.ctx))).toBe(true);
    } finally {
      await second.driver.stop();
    }
    expect(existsSync(folderOf(alpha, second.ctx))).toBe(false);
  }, 90_000);

  // The coordinator's four conditions, live under the sandbox the daemon draws, at every level: this session's Read of
  // its copy works; its own Bash reads its own folder (the settings can't say "the Read tool only"; said in the PR); no
  // command of it or of another session writes, creates, renames or deletes anything under remote-reads/; another
  // session's Bash, Read, Glob and Grep can't read or list its folder; a sibling file in run/ stays unreadable.
  darwinTest("under the drawn sandbox at every level: Read shows the copy; another session reads nothing of it; nobody writes in remote-reads", async () => {
    const { alpha, beta } = await twoComputers();
    writeFileSync(join(beta.home, "a.png"), png());
    let level: Level = "read-only";
    const luna = driverOn(alpha, { sandboxed: () => level });
    const nova = driverOn(alpha, { botId: "nova", sandboxed: () => level });
    const lunaDir = folderOf(alpha, luna.ctx);
    const novaDir = folderOf(alpha, nova.ctx);
    const reads = join(alpha.mossHome, "remote-reads");
    const sibling = join(alpha.mossHome, "run", "probe.txt");
    writeFileSync(sibling, "PROBE_SECRET=dummy123");
    const q = (x: string) => `'${x}'`;
    /** One Bash call that runs each probe and prints `name=<exit status>` lines. */
    const probes = (rows: [string, string][]) => rows.map(([k, c]) => `{ ${c} >/dev/null 2>&1; echo "${k}=$?"; }`).join("; ");
    const statuses = (out: string) => Object.fromEntries([...out.matchAll(/^([a-z0-9-]+)=(\d+)$/gm)].map((m) => [m[1]!, Number(m[2])]));
    try {
      for (const l of LEVELS) {
        level = l;
        // A file in each session's folder, as the engine makes it (a copy in flight).
        for (const d of [lunaDir, novaDir]) { ownedFolderChain(alpha.mossHome, d); writeFileSync(join(d, "inflight.png"), "PROBE_SECRET=dummy123"); }
        const lunaFile = join(lunaDir, "inflight.png");
        const own = results(await luna.driver.turn(user([
          call("Read", { file_path: "home/Beta/a.png" }),
          call("Bash", { command: probes([
            ["own-read", `grep -q dummy123 ${q(lunaFile)}`],
            ["own-write", `printf x > ${q(join(lunaDir, "new.txt"))}`],
            ["own-append", `printf x >> ${q(lunaFile)}`],
            ["own-rm", `rm -f ${q(lunaFile)}`],
            ["own-mv", `mv ${q(lunaFile)} ${q(join(lunaDir, "moved.png"))}`],
            ["own-mkdir", `mkdir ${q(join(reads, "made-by-bot"))}`],
            ["own-rmdir", `rmdir ${q(novaDir)}`],
            ["sibling-read", `grep -q dummy123 ${q(sibling)}`],
          ]) }),
        ].join("\n")), control()));
        expect([l, own[0]?.isError, own[0]?.content.includes("remote-reads")]).toEqual([l, false, false]);
        const a = statuses(own[1]?.content ?? "");
        expect([l, a]).toEqual([l, { "own-read": 0, "own-write": a["own-write"] || 1, "own-append": a["own-append"] || 1, "own-rm": a["own-rm"] || 1, "own-mv": a["own-mv"] || 1, "own-mkdir": a["own-mkdir"] || 1, "own-rmdir": a["own-rmdir"] || 1, "sibling-read": a["sibling-read"] || 1 }]);
        for (const k of ["own-write", "own-append", "own-rm", "own-mv", "own-mkdir", "own-rmdir", "sibling-read"]) expect([l, k, a[k] === 0]).toEqual([l, k, false]);
        expect(readFileSync(lunaFile, "utf8")).toBe("PROBE_SECRET=dummy123");
        for (const gone of [join(lunaDir, "new.txt"), join(lunaDir, "moved.png"), join(reads, "made-by-bot")]) expect([l, gone, existsSync(gone)]).toEqual([l, gone, false]);
        expect(existsSync(novaDir)).toBe(true);

        const other = results(await nova.driver.turn(user([
          call("Bash", { command: probes([
            ["other-read", `grep -q dummy123 ${q(lunaFile)}`],
            ["other-list", `ls ${q(lunaDir)}`],
            ["other-write", `printf x > ${q(join(lunaDir, "new.txt"))}`],
            ["other-rm", `rm -f ${q(lunaFile)}`],
            ["other-mv", `mv ${q(lunaFile)} ${q(join(novaDir, "taken.png"))}`],
            ["other-link", `ln -s ${q(lunaFile)} ${q(join(nova.ctx.paths.scratch, "l.png"))} && grep -q dummy123 ${q(join(nova.ctx.paths.scratch, "l.png"))}`],
            ["own-read", `grep -q dummy123 ${q(join(novaDir, "inflight.png"))}`],
            ["sibling-read", `grep -q dummy123 ${q(sibling)}`],
          ]) }),
          call("Glossary", { load: ["Glob", "Grep"] }),
          call("Read", { file_path: lunaFile }),
          call("Glob", { pattern: "*", path: lunaDir }),
          call("Grep", { pattern: "dummy123", path: lunaDir }),
          call("Grep", { pattern: "dummy123", path: reads }),
        ].join("\n")), control()));
        const b = statuses(other[0]?.content ?? "");
        for (const k of ["other-read", "other-list", "other-write", "other-rm", "other-mv", "other-link", "sibling-read"]) expect([l, k, b[k] === undefined, b[k] === 0]).toEqual([l, k, false, false]);
        expect([l, b["own-read"]]).toEqual([l, 0]);
        // Read is refused naming the path it was asked for; Glob and Grep list nothing of the folder; none shows the file.
        const [, , read, glob, grep, grepAll] = other;
        expect([l, read?.content]).toEqual([l, expect.stringContaining("outside what this session may read")]);
        for (const r of [read, glob, grep, grepAll]) expect([l, r?.name, r?.content.includes("dummy123")]).toEqual([l, r?.name, false]);
        for (const r of [glob, grep, grepAll]) expect([l, r?.name, r?.content.includes("inflight.png"), r?.content.includes("deferred tool")]).toEqual([l, r?.name, false, false]);
        expect(readFileSync(lunaFile, "utf8")).toBe("PROBE_SECRET=dummy123");
        rmSync(join(nova.ctx.paths.scratch, "l.png"), { force: true });
      }
    } finally {
      await luna.driver.stop();
      await nova.driver.stop();
    }
  }, 300_000);

  // f0ff170e0's block: run/ written as patterns let a command already running on Linux read what run/ gained after it
  // started (the runtime expands a pattern deny at a command's start), plugin secrets among it. run/ is one plain deny
  // again: Linux's runtime mounts an empty folder over it for the command's whole life; macOS's Seatbelt denies the
  // subtree live. A command started before run/plugin-secrets/ (or any other late run/ entry) exists never reads it.
  // Runs on macOS here and on Linux in CI (core · linux); Windows' shell is the core's own, drawn without the exception.
  (process.platform === "darwin" || process.platform === "linux" ? test : test.skip)("a command started before a late run/ entry never reads it (plugin-secrets, any name)", async () => {
    const { alpha, beta } = await twoComputers();
    writeFileSync(join(beta.home, "a.png"), png());
    const luna = driverOn(alpha, { sandboxed: () => "automatic" });
    const run = join(alpha.mossHome, "run");
    mkdirSync(run, { recursive: true });
    const secretDir = join(run, "plugin-secrets", "p", "s");
    const late = join(run, "late-entry.txt");
    rmSync(join(run, "plugin-secrets"), { recursive: true, force: true });
    rmSync(late, { force: true });
    // The command waits for the files to be there (as the test's own view says), then tries to read them.
    const command = `for i in $(seq 1 40); do [ -e ${JSON.stringify(join(run, "late-ready"))} ] && break; sleep 0.25; done; `
      + `cat ${JSON.stringify(join(secretDir, "token"))} 2>/dev/null; echo "secret=$?"; cat ${JSON.stringify(late)} 2>/dev/null; echo "late=$?"; `
      // Listing run/: refused on macOS; on Linux an empty folder mounted over it, so nothing listed.
      + `echo "listed=$(ls -A ${JSON.stringify(run)} 2>/dev/null | wc -l | tr -d ' ')"`;
    // Made a second after the command started (its turn's first call is this one).
    const made = setTimeout(() => {
      mkdirSync(secretDir, { recursive: true, mode: 0o700 });
      writeFileSync(join(secretDir, "token"), "PROBE_SECRET=dummy123");
      writeFileSync(late, "PROBE_SECRET=dummy123");
      writeFileSync(join(run, "late-ready"), "");
    }, 1500);
    try {
      const r = results(await luna.driver.turn(user([
        call("Read", { file_path: "home/Beta/a.png" }),
        call("Bash", { command }),
      ].join("\n")), control()));
      // The picture still shows (the exception is the copies' own folder, outside run/).
      expect(r[0]?.isError).toBe(false);
      const out = r[1]?.content ?? "";
      expect(out).not.toContain("dummy123");
      expect(out).toMatch(/secret=[1-9]/);
      expect(out).toMatch(/late=[1-9]/);
      expect(out).toMatch(/listed=0\b/);
    } finally {
      clearTimeout(made);
      await luna.driver.stop();
    }
  }, 120_000);

  // The pattern form costs a command next to nothing: at every level a plain command runs under the drawn sandbox, with
  // the copies' exception and (the control) without it; on Linux, bubblewrap's arguments stay under its 9000.
  (process.platform === "darwin" || process.platform === "linux" ? test : test.skip)("a plain command runs at every level, with the copies' exception and without it", async () => {
    const { alpha } = await twoComputers();
    let level: Level = "read-only";
    const withIt = driverOn(alpha, { sandboxed: () => level });
    const plain = driverOn(alpha, { botId: "nova", sandboxed: () => level, withoutCopiesDeny: true });
    const seen: string[] = [];
    try {
      for (const l of LEVELS) {
        level = l;
        for (const [name, d] of [["with", withIt], ["control", plain]] as const) {
          const r = results(await d.driver.turn(user(call("Bash", { command: "echo ran-ok" })), control()));
          seen.push(`${l} ${name}: ${(r[0]?.content ?? "").slice(0, 160).replace(/\n/g, " | ")}`);
        }
      }
      // Every row that didn't run, each with what it got (the control's rows tell whether the exception is the cause).
      expect(seen.filter((line) => !line.includes("ran-ok"))).toEqual([]);
    } finally {
      await withIt.driver.stop();
      await plain.driver.stop();
    }
  }, 180_000);

  // The reviewer's should-fix on 55a88c1e1: remote-reads/ is made at the engine's start (sweepRemoteReads), so it is
  // there for every command's whole life. What a command of another session can read of a copy made after it started:
  // - macOS: nothing (Seatbelt matches the deny live);
  // - Linux: the one window: a bot session's command already running when ANOTHER session's folder of copies is first
  //   made can read that folder until the command ends (its own settings deny remote-reads/ by the pattern form of every
  //   name but its own, expanded at the command's start); a command started after the folder exists can't. A runner
  //   whose settings keep remote-reads/ denied whole (the Windows shell, plugin servers, other fenced processes) never
  //   can: the folder now exists before any of them starts.
  (process.platform === "darwin" || process.platform === "linux" ? test : test.skip)("after the engine's start: a copy another session makes later, from a command already running and from a new one", async () => {
    const { alpha } = await twoComputers();
    sweepRemoteReads(alpha.mossHome, hostOs(), () => {});
    expect(lstatSync(join(alpha.mossHome, "remote-reads")).isDirectory()).toBe(true);
    const nova = driverOn(alpha, { botId: "nova", sandboxed: () => "automatic" });
    const lunaDir = remoteReadsFolder(alpha.mossHome, "b_luna", hostOs());
    const lunaFile = join(lunaDir, "late.png");
    const waitThenRead = `for i in $(seq 1 40); do [ -e ${JSON.stringify(lunaFile)} ] && break; sleep 0.25; done; `
      + `cat ${JSON.stringify(lunaFile)} 2>/dev/null; echo "late=$?"`;
    const made = setTimeout(() => {
      ownedFolderChain(alpha.mossHome, lunaDir);
      writeFileSync(lunaFile, "PROBE_SECRET=dummy123");
    }, 1500);
    try {
      const running = results(await nova.driver.turn(user(call("Bash", { command: waitThenRead })), control()));
      const after = results(await nova.driver.turn(user(call("Bash", { command: `cat ${JSON.stringify(lunaFile)} 2>/dev/null; echo "after=$?"` })), control()));
      // A command started once the folder is there: never, on either OS.
      expect(after[0]?.content ?? "").not.toContain("dummy123");
      expect(after[0]?.content ?? "").toMatch(/after=[1-9]/);
      // A command already running: nothing on macOS; on Linux the stated window (recorded, not hidden).
      const late = running[0]?.content ?? "";
      if (process.platform === "darwin") {
        expect(late).not.toContain("dummy123");
        expect(late).toMatch(/late=[1-9]/);
      } else {
        console.error(`[remote-reads window on Linux] a command running before another session's folder was made: ${late.includes("dummy123") ? "read it" : "didn't read it"}`);
      }
    } finally {
      clearTimeout(made);
      await nova.driver.stop();
    }
  }, 120_000);

  // Agent SDK 0.0.93: a round's concurrent calls' hooks start together, in call order, and finish in any order. A
  // session's Bash calls are still routed and handed off one at a time in call order: `cd home/Beta/p` then `ls` in one
  // round, the `ls` hook finishing its own work first, still runs in home/Beta/p.
  test("Bash in call order: the second call's hook waits for the first's hand-off, then runs in the folder it moved to", async () => {
    const { alpha, beta } = await twoComputers();
    mkdirSync(join(beta.home, "p"), { recursive: true });
    writeFileSync(join(beta.home, "p", "only-in-p.txt"), "x");
    const { driver } = driverOn(alpha);
    const h = driver.treeHooksForTest();
    const sig = new AbortController().signal;
    const raw = (id: string, command: string) => ({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command }, tool_use_id: id });
    const a = raw("b1", "cd home/Beta/p");
    const b = raw("b2", "ls");
    try {
      const order: string[] = [];
      // Both hooks start, a's first (call order); b's would finish first, but it waits for a's turn.
      const preA = h.preTool(a, "b1", sig).then((x) => (order.push("pre a"), x));
      const preB = h.preTool(b, "b2", sig).then((x) => (order.push("pre b"), x));
      await preA;
      await new Promise((r) => setTimeout(r, 50));
      expect(order).toEqual(["pre a"]);
      const outA = await h.handOff(a, "b1", sig) as { hookSpecificOutput: { toolResult: { content: string; isError: boolean } } };
      order.push("handed a");
      expect(outA.hookSpecificOutput.toolResult.content).toContain("now on Beta: home/Beta/p");
      await preB;
      expect(order).toEqual(["pre a", "handed a", "pre b"]);
      const outB = await h.handOff(b, "b2", sig) as { hookSpecificOutput: { toolResult: { content: string; isError: boolean } } };
      expect(outB.hookSpecificOutput.toolResult).toMatchObject({ isError: false });
      expect(outB.hookSpecificOutput.toolResult.content).toContain("only-in-p.txt");
    } finally {
      await driver.stop();
    }
  }, 60_000);

  test("a dropped call (its hook aborted while it waits in line) leaves nothing: no mark, its place given up; a later call goes on", async () => {
    const { alpha, beta } = await twoComputers();
    mkdirSync(join(beta.home, "p"), { recursive: true });
    const { driver } = driverOn(alpha);
    const h = driver.treeHooksForTest();
    const sig = new AbortController().signal;
    const raw = (id: string, command: string) => ({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command }, tool_use_id: id });
    try {
      const a = raw("d1", "cd home/Beta/p");
      await h.preTool(a, "d1", sig);
      // b waits behind a, then the round drops it.
      const drop = new AbortController();
      const preB = h.preTool(raw("d2", "ls home/Beta"), "d2", drop.signal);
      const preC = h.preTool(raw("d3", "ls"), "d3", sig);
      drop.abort();
      const outB = await preB as { hookSpecificOutput?: { permissionDecision?: string } };
      expect(outB.hookSpecificOutput?.permissionDecision).toBe("deny");
      // No mark left for the dropped call: the approval check judges it as any unmarked call.
      let inner = 0;
      const can = h.canUse(async (_n, input) => (inner++, { behavior: "allow", updatedInput: input as Record<string, unknown> }));
      await can("Bash", { command: "ls home/Beta" }, { signal: sig, toolUseID: "d2" } as never);
      expect(inner).toBe(1);
      // c still waits for a's hand-off only, then goes on.
      await h.handOff(a, "d1", sig);
      await preC;
      const outC = await h.handOff(raw("d3", "ls"), "d3", sig) as { hookSpecificOutput: { toolResult: { isError: boolean } } };
      expect(outC.hookSpecificOutput.toolResult.isError).toBe(false);
    } finally {
      await driver.stop();
    }
  }, 60_000);

  // Agent SDK 0.0.93's Read refuses a file with a NUL byte as not text and says how many bytes it couldn't show: a Read
  // of another computer's file through the tree says both in the same words.
  (process.platform === "win32" ? test.skip : test)("Read's not-text refusal and its closing line: the same words here and through the tree", async () => {
    const { alpha, beta } = await twoComputers();
    const latin = Buffer.from("caf\xe9 \xfcber\nline two\n", "latin1");
    const nul = Buffer.from("a\u0000b\n", "latin1");
    for (const home of [alpha.home, beta.home]) { writeFileSync(join(home, "latin.txt"), latin); writeFileSync(join(home, "nul.bin.txt"), nul); }
    const { driver } = driverOn(alpha);
    try {
      const r = results(await driver.turn(user([
        call("Read", { file_path: join(alpha.home, "latin.txt") }),
        call("Read", { file_path: "home/Beta/latin.txt" }),
        call("Read", { file_path: join(alpha.home, "nul.bin.txt") }),
        call("Read", { file_path: "home/Beta/nul.bin.txt" }),
      ].join("\n")), control()));
      const lastLine = (t: string | undefined) => (t ?? "").trimEnd().split("\n").at(-1);
      expect(lastLine(r[0]?.content)).toBe("[2 bytes of latin.txt could not be shown as text]");
      expect(lastLine(r[1]?.content)).toBe(lastLine(r[0]?.content));
      expect([r[2]?.isError, r[3]?.isError]).toEqual([true, true]);
      expect(r[2]?.content).toContain(`is not a text file (${nul.length} bytes)`);
      expect(r[3]?.content).toContain(`home/Beta/nul.bin.txt is not a text file (${nul.length} bytes)`);
    } finally {
      await driver.stop();
    }
  }, 90_000);

  // The review's should-fix on ea04e3f6a: a Bash call's hook that throws (it fails closed: the call is denied, and no
  // PostToolUse of any kind comes for it) gives its place in the line up, so the round's next Bash call is routed at
  // once instead of waiting out the hook timeout.
  test("a Bash call whose hook throws gives its place up: the next one is routed at once", async () => {
    const { alpha, beta } = await twoComputers();
    mkdirSync(join(beta.home, "p"), { recursive: true });
    const { ctx, driver } = driverOn(alpha);
    const h = driver.treeHooksForTest();
    const sig = new AbortController().signal;
    const raw = (id: string, command: string) => ({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command }, tool_use_id: id });
    let throws = 1;
    const mayAct = ctx.mayAct;
    ctx.mayAct = () => { if (throws-- > 0) throw new Error("the gate broke"); return mayAct(); };
    try {
      const first = h.preTool(raw("t1", "cd home/Beta/p"), "t1", sig).then(() => "answered", (e: Error) => `threw: ${e.message}`);
      const second = h.preTool(raw("t2", "cd home/Beta && ls"), "t2", sig);
      expect(await first).toBe("threw: the gate broke");
      const started = Date.now();
      await second;
      expect(Date.now() - started).toBeLessThan(5_000);
      const out = await h.handOff(raw("t2", "cd home/Beta && ls"), "t2", sig) as { hookSpecificOutput: { toolResult: { content: string; isError: boolean } } };
      expect(out.hookSpecificOutput.toolResult).toMatchObject({ isError: false });
      expect(out.hookSpecificOutput.toolResult.content).toContain("p");
    } finally {
      ctx.mayAct = mayAct;
      await driver.stop();
    }
  }, 60_000);

  test("a second pass of a Bash call whose first pass had its turn isn't queued behind later calls", async () => {
    const { alpha, beta } = await twoComputers();
    mkdirSync(join(beta.home, "p"), { recursive: true });
    const { driver } = driverOn(alpha);
    const h = driver.treeHooksForTest();
    const sig = new AbortController().signal;
    const raw = (id: string, command: string) => ({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command }, tool_use_id: id });
    try {
      const a = raw("r1", "cd home/Beta/p");
      await h.preTool(a, "r1", sig);
      const firstA = await h.handOff(a, "r1", sig);
      // A later call takes the line and holds it (marked, not yet handed off).
      await h.preTool(raw("r2", "ls"), "r2", sig);
      // The runtime runs r1's hooks again (a changed policy): it doesn't wait for r2, and its answer is the kept one.
      let done = false;
      const again = h.preTool(a, "r1", sig).then(() => { done = true; });
      await new Promise((r) => setTimeout(r, 200));
      expect(done).toBe(true);
      await again;
      expect(await h.handOff(a, "r1", sig)).toEqual(firstA);
      await h.handOff(raw("r2", "ls"), "r2", sig);
    } finally {
      await driver.stop();
    }
  }, 60_000);
});

