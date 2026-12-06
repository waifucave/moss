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
import { onDarwin } from "../helpers/darwin-only";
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
test.if(process.platform !== "win32")("a botless session's scratch entry is written only by that session: a bot's command can't create, change, rename or delete in it (it reads it, and writes another bot's scratch), and can't move it into its own scratch (the engine makes each entry's home/)", async () => {
  const unavailable = embeddedVersionCheck();
  if (unavailable !== undefined) throw new Error(`the embedded runtime is unavailable: ${unavailable.message}`);
  const os = onDarwin ? "macos" as const : "linux" as const; // runs on the Linux shards and on the macOS job (real Seatbelt)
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
  // What the row stands on: `scratch/_` is no write root of a bot (a session without a bot's scratch is written only by that session), another bot's
  // scratch is, and the early entry's home/ is a literal deny.
  const under = join(mossHome, "scratch", "_");
  expect((settings.filesystem?.allowWrite ?? []).filter((r) => r === under || r.startsWith(`${under}/`))).toEqual([]);
  expect(settings.filesystem?.allowWrite ?? []).toContain(other);
  expect(settings.filesystem?.denyWrite ?? []).toContain(join(early, "home"));
  const driver = new BotSessionDriver(ctx, {
    home: mossHome, spawn: (o, perCommand) => host.spawn(o, perCommand),
    canUseTool: () => async (_name, input) => ({ behavior: "allow", updatedInput: input as Record<string, unknown> }),
    sandbox: () => settings, stopGraceMs: 5_000, log: () => {},
  });
  stops.push(() => driver.stop());
  const moved = join(paths.scratch, "x");
  // Into the botless session's scratch (create, append, rename, delete, a new folder) every change is refused; reads are not; another bot's scratch is written.
  const writes = `echo mine > "${early}/mine.txt" 2>&1; echo "w=$?"; echo more >> "${early}/theirs.txt" 2>&1; echo "a=$?"; mv "${early}/theirs.txt" "${early}/renamed.txt" 2>&1; echo "m=$?"; rm "${early}/theirs.txt" 2>&1; echo "d=$?"; mkdir "${early}/sub" 2>&1; echo "k=$?"; cat "${early}/theirs.txt"; echo "r=$?"; echo hi > "${other}/new.txt"; echo "o=$?"`;
  const wrote = bashOut(await driver.turn(user(`CALL Bash ${JSON.stringify({ command: writes })}`), control()));
  console.log(`scratch-entries (${os}) writes: ${JSON.stringify(wrote)}`);
  for (const k of ["w", "a", "m", "d", "k"]) expect(wrote).toMatch(new RegExp(`${k}=[1-9]`));
  expect(wrote).toContain("r=0");
  expect(wrote).toContain("o=0");
  expect(existsSync(join(early, "mine.txt"))).toBe(false);
  expect(existsSync(join(early, "renamed.txt"))).toBe(false);
  expect(existsSync(join(early, "sub"))).toBe(false);
  expect(readFileSync(join(early, "theirs.txt"), "utf8")).toBe("theirs\n");
  expect(readFileSync(join(other, "new.txt"), "utf8")).toBe("hi\n");
  // The move: the entry stays where it is, with its `home/` (macOS refuses the rename outright; on Linux the folder holds a mount
  // point, so the rename is refused and `mv` falls back to copying what the bot may write in its own scratch). Nothing lies at the
  // old place's `home/` but the engine's folder.
  const out = bashOut(await driver.turn(user(`CALL Bash ${JSON.stringify({ command: `mv "${early}" "${moved}" 2>&1; echo "mv=$?"` })}`), control()));
  console.log(`scratch-entries (${os}) move: ${JSON.stringify(out)}`);
  if (os === "macos") { expect(out).toMatch(/mv=[1-9]/); expect(existsSync(moved)).toBe(false); }
  expect(existsSync(early)).toBe(true);
  expect(existsSync(join(early, "home"))).toBe(true);
  // A hard link made FROM the session's file to a name in the bot's own scratch, then an append through the new name: the link or the
  // append is refused, and the session's file is as it was (Linux: two bind mounts, EXDEV; macOS: Seatbelt's own answer, printed).
  const own = join(paths.scratch, "linked.txt");
  const linked = bashOut(await driver.turn(user(`CALL Bash ${JSON.stringify({ command: `ln "${early}/theirs.txt" "${own}" 2>&1; echo "l=$?"; echo evil >> "${own}" 2>&1; echo "e=$?"; cat "${early}/theirs.txt"; echo "r=$?"` })}`), control()));
  console.log(`scratch-entries (${os}) hard link: ${JSON.stringify(linked)}`);
  const code = (k: string) => Number(new RegExp(`${k}=(\\d+)`).exec(linked)?.[1] ?? "NaN");
  expect([code("l"), code("e")].some((c) => c !== 0)).toBe(true);
  expect(readFileSync(join(early, "theirs.txt"), "utf8")).toBe("theirs\n");
  expect(linked).toContain("r=0");
}, 120_000);
