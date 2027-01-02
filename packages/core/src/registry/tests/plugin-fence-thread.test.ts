// A plugin process's sandbox profile, worked out on a thread of its own (`plugin-fence-thread.ts`): the same text as on this one, whatever the engine alone
// knows, and the engine goes on meanwhile.
import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { liveMounts } from "../../fence/live-mounts";
import { pluginFenceProfile, setPluginFenceReadDenies, type PluginFenceInput } from "../plugin-fence";
import { pluginFenceProfileApart, setProfileThreadForTests } from "../plugin-fence-thread";

const undo: (() => void)[] = [];
afterEach(() => {
  for (const u of undo.splice(0)) u();
  setPluginFenceReadDenies(undefined);
  setProfileThreadForTests();
});

/** A person's home with the places a profile looks at, some of them links into a dotfiles folder. */
function home(): { user: string; moss: string; input: PluginFenceInput } {
  const user = realpathSync(mkdtempSync(join(tmpdir(), "moss-fence-apart-"))), moss = join(user, ".moss");
  for (const d of ["bundled/moss", "plugin-data/office", "run/plugin-tmp/own_office", "bots/wren/memory"]) mkdirSync(join(moss, d), { recursive: true });
  for (const d of ["dotfiles", ".config/git", "Decks"]) mkdirSync(join(user, d), { recursive: true });
  writeFileSync(join(user, "dotfiles", "zshrc"), "");
  symlinkSync(join(user, "dotfiles", "zshrc"), join(user, ".zshrc"));
  writeFileSync(join(user, ".gitconfig"), `[core]\n  hooksPath = ${join(user, "hooks")}\n`);
  return {
    user, moss,
    input: { mossHome: moss, userHome: user, read: [join(moss, "bundled/moss")], write: [join(moss, "plugin-data/office"), join(moss, "run/plugin-tmp/own_office")], exec: "plugin", execs: [process.execPath], fork: false, network: { proxyPort: 4321 } },
  };
}

test("it is the profile this thread works out, for each kind of process, and again after the disk, the environment or a read rule changed", async () => {
  const { user, moss, input } = home();
  const programs: PluginFenceInput = { ...input, exec: "any", tools: true, picked: [join(user, "Decks")], sockets: [join(moss, "run/helper.sock")], projects: [join(user, "Decks")], projectWrite: true };
  for (const i of [input, { ...input, noNativeCode: true }, programs]) expect(await pluginFenceProfileApart(i)).toBe(pluginFenceProfile(i));
  const first = pluginFenceProfile(programs);
  // What only the engine knows, all of it changed after the thread has begun.
  const zdot = process.env.ZDOTDIR;
  undo.push(() => { if (zdot === undefined) delete process.env.ZDOTDIR; else process.env.ZDOTDIR = zdot; });
  process.env.ZDOTDIR = join(user, "zsh");
  setPluginFenceReadDenies(() => [join(user, "Diary")]);
  const point = join(moss, "scratch/wren/home/Studio");
  liveMounts.add({ point, computer: "Studio", session: "s1" });
  undo.push(() => liveMounts.remove(point));
  writeFileSync(join(user, "dotfiles", "zprofile"), "");
  symlinkSync(join(user, "dotfiles", "zprofile"), join(user, ".zprofile"));
  const now = pluginFenceProfile(programs);
  expect(now).not.toBe(first);
  for (const word of [join(user, "zsh"), join(user, "Diary"), join(user, "dotfiles", "zprofile")]) expect([word, now.includes(word)]).toEqual([word, true]);
  expect(await pluginFenceProfileApart(programs)).toBe(now);
  // And nothing of the engine's own was changed by it.
  expect([process.env.ZDOTDIR, process.env.HOME !== undefined, liveMounts.points()]).toEqual([join(user, "zsh"), true, [point]]);
}, 30_000);

/** A thread in the place of the real one. */
function stand(body: string, answerMs = 10_000): void {
  const entry = join(mkdtempSync(join(tmpdir(), "moss-fence-thread-")), "thread.ts");
  writeFileSync(entry, body);
  setProfileThreadForTests({ entry, answerMs });
}

test("the engine goes on while the disk is waited for, and several are answered each with its own", async () => {
  const { input } = home();
  stand(`self.onmessage = (e) => { Bun.sleepSync(300); self.postMessage({ profile: e.data.profile, text: e.data.fence.userHome }); }; self.postMessage({ ready: true });`);
  let turns = 0;
  const timer = setInterval(() => { turns++; }, 5);
  try {
    const answers = await Promise.all(["/a", "/b", "/c"].map((userHome) => pluginFenceProfileApart({ ...input, userHome })));
    expect(answers).toEqual(["/a", "/b", "/c"]);
    expect(turns).toBeGreaterThan(5);
  } finally { clearInterval(timer); }
}, 20_000);

test("a thread that never answers fails that start with the reason, and the next one gets a fresh thread", async () => {
  const { input } = home();
  stand(`self.onmessage = (e) => { if (e.data.fence.userHome === "/stuck") return; self.postMessage({ profile: e.data.profile, text: "fine" }); }; self.postMessage({ ready: true });`, 500);
  await expect(pluginFenceProfileApart({ ...input, userHome: "/stuck" })).rejects.toThrow("wasn't worked out within 0.5 seconds");
  expect(await pluginFenceProfileApart(input)).toBe("fine");
}, 20_000);

test("what goes wrong in it is the start's reason; a build without the thread works it out here and says so", async () => {
  const { input } = home();
  stand(`self.onmessage = (e) => self.postMessage({ profile: e.data.profile, error: "no such folder" }); self.postMessage({ ready: true });`);
  await expect(pluginFenceProfileApart(input)).rejects.toThrow("no such folder");
  setProfileThreadForTests({ entry: join(tmpdir(), "no-such-thread.ts"), answerMs: 10_000 });
  const said = spyOn(console, "error").mockImplementation(() => {});
  try {
    expect(await pluginFenceProfileApart(input)).toBe(pluginFenceProfile(input));
    expect(said.mock.calls.filter((c) => String(c[0]).includes("a build fault")).length).toBe(1);
  } finally { said.mockRestore(); }
}, 20_000);
