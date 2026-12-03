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
import { ensureEntryHome } from "../../src/mount/scratch-entry";
import { makeEntryHome } from "../helpers/entry-home";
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
test.if(process.platform !== "win32")("a scratch/_ entry there at the bot's draw can't be moved into the bot's own scratch; a write to a file inside it still works, a new name there and one at the top of another bot\'s scratch are made (the engine makes each entry\'s home/) (real sandbox)", async () => {
  const unavailable = embeddedVersionCheck();
  if (unavailable !== undefined) throw new Error(`the embedded runtime is unavailable: ${unavailable.message}`);
  const os = process.platform === "linux" ? "linux" as const : "macos" as const;
  const root = realpathSync(mkdtempSync(join(tmpdir(), "scratch-entries-")));
  temps.push(root);
  const userHome = join(root, "person"), mossHome = join(root, "moss");
  mkdirSync(userHome, { recursive: true });
  // A botless session's scratch folder, there before the bot's draw, and another bot's scratch folder: both made as the engine
  // makes entries, with their `home/` (`ensureEntryHome`), so the deny on it always has the folder it names.
  const early = join(mossHome, "scratch", "_", "s_early");
  mkdirSync(early, { recursive: true });
  expect(ensureEntryHome(early)).toBe(process.platform === "linux" ? "made" : "skipped");
  makeEntryHome(early); // the engine makes it on Linux alone; the row needs the folder on every system
  writeFileSync(join(early, "theirs.txt"), "theirs\n");
  const other = join(mossHome, "scratch", "zed");
  mkdirSync(other, { recursive: true });
  expect(ensureEntryHome(other)).toBe(process.platform === "linux" ? "made" : "skipped");
  makeEntryHome(other);
  expect(ensureEntryHome(other)).toBe(process.platform === "linux" ? "present" : "skipped");
  const paths = botPaths(mossHome, "luna");
  mkdirSync(paths.scratch, { recursive: true });
  const fence = new MossFence({ home: userHome, mossHome, temp: join(root, "fence-temp"), bots: ["luna", "zed"] });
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
  // A new name AND an existing file inside the early entry, and a new file at the top of another bot's scratch (the owner's rule:
  // bots write each other's scratch), on both OSes: the entry holds its `home/`, so nothing about it is read-only.
  const writes = `echo mine > "${early}/mine.txt"; echo "w=$?"; echo more >> "${early}/theirs.txt"; echo "a=$?"; echo hi > "${other}/new.txt"; echo "o=$?"`;
  const wrote = bashOut(await driver.turn(user(`CALL Bash ${JSON.stringify({ command: writes })}`), control()));
  console.log(`scratch-entries (${os}) writes: ${JSON.stringify(wrote)}`);
  expect(wrote).toContain("w=0");
  expect(wrote).toContain("a=0");
  expect(wrote).toContain("o=0");
  expect(readFileSync(join(early, "mine.txt"), "utf8")).toBe("mine\n");
  expect(readFileSync(join(early, "theirs.txt"), "utf8")).toBe("theirs\nmore\n");
  expect(readFileSync(join(other, "new.txt"), "utf8")).toBe("hi\n");
  // The move: the entry stays where it is, with its `home/` (macOS refuses the rename outright; on Linux the folder holds a mount
  // point, so the rename is refused and `mv` falls back to copying what the bot may write in its own scratch). Nothing lies at the
  // old place's `home/` but the engine's folder.
  const out = bashOut(await driver.turn(user(`CALL Bash ${JSON.stringify({ command: `mv "${early}" "${moved}" 2>&1; echo "mv=$?"` })}`), control()));
  console.log(`scratch-entries (${os}) move: ${JSON.stringify(out)}`);
  if (os === "macos") { expect(out).toMatch(/mv=[1-9]/); expect(existsSync(moved)).toBe(false); }
  expect(existsSync(early)).toBe(true);
  expect(existsSync(join(early, "home"))).toBe(true);
}, 120_000);
