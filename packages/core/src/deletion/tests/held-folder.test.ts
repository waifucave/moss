// A chat's own folder and a bot's scratch folder are where their agents and commands run, and Windows keeps a folder as long as a program runs in
// it. A deletion waits a moment for that; what still can't go is said to be left and goes at the next start.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { boot, removeTemps, tempDir } from "../../bots/tests/fixtures";
import { botPaths } from "../../bots/paths";
import { chatFolderOf } from "../../bots/staged-files";
import { FakeClock } from "../../contracts/fakes/clock";
import { FakeSessionDriver } from "../../contracts/fakes/session-host";
import type { CardOpener } from "../../devices/rpc";
import { heldSteps } from "../../platform/rename-retry";
import { deleteBot } from "../bot-rpc";
import { LeftBehind, removeWhatIsLeft } from "../session-files";
import { deleteSession } from "../session-rpc";

setDefaultTimeout(60_000);
const cleanups: (() => unknown)[] = [];
afterEach(async () => { for (const c of cleanups.splice(0).reverse()) await c(); removeTemps(); });

/** Something keeps the folder from being removed, until it is let go: on Windows a program that runs in it, elsewhere a folder that may not be changed. */
function hold(folder: string): () => Promise<void> {
  let letGo: () => Promise<void>;
  if (process.platform === "win32") {
    const p = Bun.spawn([process.execPath, "-e", "await Bun.sleep(50_000)"], { cwd: folder, stdin: "ignore", stdout: "ignore", stderr: "ignore" });
    letGo = async () => { p.kill(); await p.exited; };
  } else {
    chmodSync(folder, 0o500);
    letGo = async () => { if (existsSync(folder)) chmodSync(folder, 0o700); };
  }
  cleanups.push(letGo);
  return letGo;
}

async function world() {
  const home = tempDir();
  const b = await boot({ home, clock: new FakeClock(), plugins: [], botSource: "records", modelOffer: () => "offered" });
  cleanups.push(() => b.shutdown());
  const logged: string[] = [];
  const deps = (budgetMs: number) => ({ home, openCard: (async () => ({ allowed: Promise.resolve(false) })) as CardOpener, log: (l: string) => logged.push(l), files: { held: heldSteps({ platform: "win32", budgetMs }) } });
  const all = b.side.methods({ localDevice: "studio0000000000000" });
  const call = (name: string, params: unknown) => all[name]!(params, { caller: { kind: "user", client: "cli" } } as never);
  /** A chat with a folder of its own, or a bot with files in its scratch folder. */
  const make = async (what: "chat" | "bot") => {
    let folder: string;
    if (what === "chat") {
      b.host.open({ id: "agent_chat", kind: "coding", computer: "Studio", backend: "moss-code", root: "home/Studio/project" }, new FakeSessionDriver());
      folder = chatFolderOf(home, "agent_chat");
      cleanups.push(() => { if (existsSync(folder)) throw new Error("the test left a chat's folder"); });
    } else {
      await call("bot.create", { name: "Nova" });
      folder = botPaths(home, "nova").scratch;
    }
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "list.txt"), "one");
    const remove = (budgetMs: number): Promise<unknown> => what === "chat"
      ? deleteSession({ ...deps(budgetMs), host: b.host }, "agent_chat")
      : deleteBot({ ...deps(budgetMs), bots: { nameOf: (id) => b.bots.deletableName(id), deleteBot: (id, before) => b.bots.deleteBot(id, before), sessionRemoved: () => {} } }, "nova");
    return { folder, remove };
  };
  return { home, logged, deps, call, make };
}

for (const what of ["chat", "bot"] as const) {
  test(`a ${what}'s folder goes once the program in it has ended, and nothing is said to be left`, async () => {
    const w = await world();
    const { folder, remove } = await w.make(what);
    const letGo = hold(folder);
    setTimeout(() => void letGo(), 800);
    await remove(20_000);
    expect(existsSync(folder)).toBe(false);
    expect(w.logged).toEqual([]);
  });

  test(`a ${what}'s folder that stays open is said to be left, with the reason in the log, and goes when it is tried again`, async () => {
    const w = await world();
    const { folder, remove } = await w.make(what);
    const letGo = hold(folder);
    await expect(remove(100)).rejects.toBeInstanceOf(LeftBehind);
    expect(existsSync(folder)).toBe(true);
    expect(w.logged.join("\n")).toMatch(/a file beside it wasn't removed \(E[A-Z]+\)/);
    await letGo();
    await removeWhatIsLeft({ home: w.home, held: heldSteps({ platform: "win32", budgetMs: 20_000 }) }, [what === "chat" ? "agent_chat" : "b_nova"]);
    expect(existsSync(folder)).toBe(false);
  });
}

test("a bot's conversation deleted alone: the bot stays, with its scratch folder", async () => {
  const w = await world();
  const { folder } = await w.make("bot");
  await w.call("session.delete", { id: "b_nova", confirm: true });
  expect(existsSync(join(folder, "list.txt"))).toBe(true);
});
