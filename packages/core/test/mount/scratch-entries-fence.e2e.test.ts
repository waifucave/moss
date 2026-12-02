// CONDITION 30, WHAT IS FENCED TODAY (protocol `mount.ts`): an open-access bot writes INSIDE a botless session's scratch
// folder (`scratch/_/<id>`, the owner's rule: bots read and write each other's scratch), but a `scratch/_` entry that
// exists when the bot's sandbox is drawn can't be moved away: its `home/` is a literal write deny, and the runtime's
// ancestor fence on it refuses renaming the folder above. (One made AFTER the draw has only the pattern, whose fence
// covers `scratch/_` itself: that is the named macOS gate, waiting on a runtime field.) On the REAL sandbox: Seatbelt on
// macOS, bubblewrap on Linux, a bot session driven by MOSS's own driver on an embedded Worker, the person's drawn
// settings as the daemon draws them; temp homes only.
import { afterAll, afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TurnControl, TurnInput } from "../../src/contracts/session-host";
import type { BotSessionContext, EffectiveBot } from "../../src/bots/service";
import { botPaths } from "../../src/bots/paths";
import { MossFence } from "../../src/fence/fence";
import { botSandboxSettings } from "../../src/fence/sandbox-settings";
import { createEmbeddedSessionHost, embeddedVersionCheck, EMBEDDED_SHUTDOWN_BUDGET_MS } from "../../src/runtime-sdk/embedded";
import { BotSessionDriver } from "../../src/runtime-sdk/turn-loop/driver";

const temps: string[] = [];
const stops: (() => Promise<void>)[] = [];
afterEach(async () => { for (const s of stops.splice(0).reverse()) await s().catch(() => {}); });
afterAll(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });

const control = (): TurnControl => ({ origin: "user", signal: new AbortController().signal, onFold: () => () => {}, record: () => {} }) as unknown as TurnControl;
const user = (text: string): TurnInput => ({ from: "user", text, device: "d_1", sentAt: Date.now(), clientMessageId: crypto.randomUUID() });
const bashOut = (end: { text?: string }) => (JSON.parse(end.text ?? "[]") as { name: string | null; content: string }[]).filter((r) => r.name === "Bash").map((r) => r.content).join("\n");

// Every OS with a sandbox the runtime draws from these settings (Windows' boundary is the volume's DACL).
test.if(process.platform !== "win32")("a scratch/_ entry there at the bot's draw can't be moved into the bot's own scratch; a write to a file inside it still works, a new name there is made on macOS and held on Linux (real sandbox)", async () => {
  const unavailable = embeddedVersionCheck();
  if (unavailable !== undefined) throw new Error(`the embedded runtime is unavailable: ${unavailable.message}`);
  const os = process.platform === "linux" ? "linux" as const : "macos" as const;
  const root = realpathSync(mkdtempSync(join(tmpdir(), "scratch-entries-")));
  temps.push(root);
  const userHome = join(root, "person"), mossHome = join(root, "moss");
  mkdirSync(userHome, { recursive: true });
  // A botless session's scratch folder, there before the bot's draw.
  const early = join(mossHome, "scratch", "_", "s_early");
  mkdirSync(early, { recursive: true });
  writeFileSync(join(early, "theirs.txt"), "theirs\n");
  const paths = botPaths(mossHome, "luna");
  mkdirSync(paths.scratch, { recursive: true });
  const fence = new MossFence({ home: userHome, mossHome, temp: join(root, "fence-temp"), bots: ["luna"] });
  const host = createEmbeddedSessionHost({ home: mossHome });
  stops.push(() => host.shutdown(EMBEDDED_SHUTDOWN_BUDGET_MS));
  const b: EffectiveBot = { id: "luna", name: "luna", instructions: "You are luna.", model: "winter-test/calls", modelFrom: "user", userLayer: [] };
  const ctx: BotSessionContext = {
    botId: "luna", sessionId: "b_luna", kind: "bot", computer: "Studio", paths,
    caller: { kind: "session", sessionId: "b_luna", sessionKind: "bot", bot: "luna" },
    current: () => b, memoryBlock: () => "<memory>\nnothing yet\n</memory>", mayAct: () => true, whenMayAct: async () => {}, cacheCold: () => false,
  };
  const settings = botSandboxSettings(fence.forCaller(ctx.caller).policy(), { mossHome, userHome, level: "accept-edits", ownFolders: [paths.scratch, paths.root], os });
  // What the row stands on: `scratch/_` is among the bot's write roots, and the early entry's home/ is a literal deny.
  expect(settings.filesystem?.allowWrite ?? []).toContain(join(mossHome, "scratch", "_"));
  expect(settings.filesystem?.denyWrite ?? []).toContain(join(early, "home"));
  const driver = new BotSessionDriver(ctx, {
    home: mossHome, spawn: (o, perCommand) => host.spawn(o, perCommand),
    canUseTool: () => async (_name, input) => ({ behavior: "allow", updatedInput: input as Record<string, unknown> }),
    sandbox: () => settings, stopGraceMs: 5_000, log: () => {},
  });
  stops.push(() => driver.stop());
  const moved = join(paths.scratch, "x");
  // A new name AND an existing file inside the early entry, then the move.
  const command = `echo mine > "${early}/mine.txt"; echo "w=$?"; echo more >> "${early}/theirs.txt"; echo "a=$?"; mv "${early}" "${moved}" 2>&1; echo "mv=$?"`;
  const out = bashOut(await driver.turn(user(`CALL Bash ${JSON.stringify({ command })}`), control()));
  console.log(`scratch-entries (${os}): ${JSON.stringify(out)}`);
  // What the REAL sandboxes answer (the first run of the Linux half, runtime 0.0.102): the move is refused on both, and an
  // existing file inside the entry is still written. A NEW name there is made on macOS (Seatbelt's deny is the literal
  // `home/` alone); on Linux the entry has no `home/` yet, so the runtime holds the nearest existing folder as a "naming
  // folder": read-only for new names, its present children bound back writable ("nothing new appears there").
  expect(out).toContain("a=0");
  expect(out).toMatch(/mv=[1-9]/);
  expect(out).toContain(os === "linux" ? "w=1" : "w=0");
  if (os === "linux") expect(out).toContain("Read-only file system");
  expect(existsSync(join(early, "mine.txt"))).toBe(os !== "linux");
  expect(readFileSync(join(early, "theirs.txt"), "utf8")).toBe("theirs\nmore\n");
  // The folder stays where it is. macOS refuses the rename outright (nothing at `moved`); on Linux the rename is refused (it is a
  // mount point: EBUSY) and `mv` falls back to copying, then fails to remove the source (EROFS): the source is whole, and a COPY
  // may lie in the bot's own scratch (its own folder; nothing of the early entry is lost or taken over).
  expect(existsSync(early)).toBe(true);
  if (os === "macos") expect(existsSync(moved)).toBe(false);
  else expect(readFileSync(join(early, "theirs.txt"), "utf8")).toBe("theirs\nmore\n");
}, 120_000);
