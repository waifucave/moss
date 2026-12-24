// What the person does to a coding session's folders, and what its agent hears of it. The folder's files are kept before each message and can go
// back (`session.goBack`). The folders given beside its own (`session.addFolder`): the agent is told of them once, one that takes a
// list of folders is opened again with it, and a folder is held to what the session's own is.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DurableSessionHost } from "../../sessions/durable-host";
import { waitFor, World, type WorldOptions } from "./world";

setDefaultTimeout(60_000);

let world: World | undefined;
afterEach(async () => {
  await world?.close();
  world = undefined;
});

async function coding(o: WorldOptions = {}) {
  const w = (world = new World({ durableHost: true, script: [[{ say: "One." }], [{ say: "Two." }], [{ say: "Three." }], [{ say: "Four." }]], ...o }));
  const host = w.host as unknown as DurableSessionHost;
  const { sessionId: id } = await w.manager.start({ caller: { kind: "user", device: "d".repeat(16), clientMessageId: "m1", sentAt: w.clock.now() }, backend: "fake", prompt: "Begin.", root: "home/Studio/project1" });
  const idle = () => waitFor(() => (host.get(id)?.status === "idle" ? true : undefined), "idle");
  await idle();
  const say = async (text: string) => { const n = w.report("prompt").length; await host.sendUser(id, { text, device: "dev-desk", sentAt: w.clock.now(), clientMessageId: `c-${text}` }); await waitFor(() => (w.report("prompt").length > n ? true : undefined), "the prompt"); await idle(); return String(w.report("prompt").at(-1)!["text"]); };
  for (const f of ["site", "docs"]) mkdirSync(join(w.userHome, f), { recursive: true });
  const real = (f: string) => realpathSync.native(join(w.userHome, f));
  return { w, id, say, real };
}

test("a folder added is told to the agent once, and one that takes a list has it from its next turn", async () => {
  const { w, id, say, real } = await coding({ says: { folders: true } });
  expect((await w.manager.offers(id)).folders).toEqual([]);
  await w.manager.setFolder(id, "home/Studio/site", true);
  expect((await w.manager.offers(id)).folders).toEqual(["home/Studio/site"]);
  expect(await say("the site too")).toContain(`- ${real("site")}`);
  expect(w.report("session").at(-1)).toMatchObject({ folders: [real("site")] });
  expect(await say("and now")).not.toContain(real("site"));
  await w.manager.setFolder(id, "home/Studio/site", false);
  expect(await say("only here")).toContain("took back");
  expect(w.report("session").at(-1)!["folders"]).toBeUndefined();
});

test("an agent that takes no list is told all the same", async () => {
  const { w, id, say, real } = await coding();
  await w.manager.setFolder(id, "home/Studio/docs", true);
  expect(await say("the docs too")).toContain(`- ${real("docs")}`);
  expect(w.report("session").every((s) => s["folders"] === undefined)).toBe(true);
});

test("a folder that is gone is left out of what the agent is told", async () => {
  const { w, id, say, real } = await coding();
  await w.manager.setFolder(id, "home/Studio/docs", true);
  await w.manager.setFolder(id, "home/Studio/site", true);
  const docs = real("docs");
  rmSync(docs, { recursive: true });
  const heard = await say("go on");
  expect(heard).toContain(real("site"));
  expect(heard).not.toContain(docs);
});

test("the session's own folder, one it has, a file, a missing one and MOSS's own are refused", async () => {
  const { w, id } = await coding();
  await w.manager.setFolder(id, "home/Studio/site", true);
  mkdirSync(join(w.userHome, "site", "inner"));
  writeFileSync(join(w.userHome, "note.txt"), "x");
  const add = (f: string) => w.manager.setFolder(id, `home/Studio/${f}`, true);
  await expect(add("project1")).rejects.toThrow("already");
  await expect(add("site/inner")).rejects.toThrow("already");
  await expect(add("note.txt")).rejects.toThrow("is a file");
  await expect(add("nowhere")).rejects.toThrow("isn't there");
  await expect(w.manager.setFolder(id, "home/Studio/docs", false)).rejects.toThrow("doesn't have that folder");
  expect((await w.manager.offers(id)).folders).toEqual(["home/Studio/site"]);
});

test("a bot's agent takes none", async () => {
  const w = (world = new World({ durableHost: true }));
  const { sessionId } = await w.delegate();
  expect((await w.manager.offers(sessionId)).folders).toBeUndefined();
  await expect(w.manager.setFolder(sessionId, "home/Studio/project1", true)).rejects.toThrow("your own sessions");
});

test("the files are kept before each message of the person's, and the agent is told once that they went back", async () => {
  const { w, id, say, real } = await coding();
  const dir = real("project1");
  execFileSync("git", ["init", "-q"], { cwd: dir });
  await say("change it");
  writeFileSync(join(dir, "made.txt"), "x");
  await say("and more");
  const points = w.manager.points!;
  expect((await points.list(id, dir))!.map((p) => p.text)).toEqual(["and more", "change it"]);
  const first = (await points.list(id, dir))!.at(-1)!.id;
  await points.back(id, dir, first, (await points.look(id, dir, first)).now);
  expect(existsSync(join(dir, "made.txt"))).toBe(false);
  expect(await say("go on")).toContain("back to how they were");
  expect(await say("and on")).not.toContain("back to how they were");
});

const STYLES = { list: () => [{ name: "default", description: "" }, { name: "learning", description: "Leaves some to do." }], resolve: (n: string) => (n === "learning" ? { body: "Leave a few small pieces to the person." } : n === "default" ? { body: "" } : null) };

test("the answer style goes into the system prompt of an agent that takes words there, and is said once", async () => {
  const { w, id, say } = await coding({ outputStyles: STYLES });
  expect((await w.manager.offers(id)).style).toMatchObject({ now: "default" });
  await w.manager.setStyle(id, "learning");
  expect((await w.manager.offers(id)).style).toMatchObject({ now: "learning" });
  const heard = await say("go on");
  const system = JSON.stringify(w.report("session").at(-1)!["meta"] ?? null);
  // Where it has no such door, its words come with the prompt.
  expect(heard.includes("small pieces") || system.includes("small pieces")).toBe(true);
  expect(heard).toContain("The person chose");
  expect(await say("and on")).not.toContain("The person chose");
  await w.manager.setStyle(id, "default");
  expect(await say("as before")).toContain("usual way");
  await expect(w.manager.setStyle(id, "nowhere")).rejects.toThrow("no such answer style");
});

test("a session of another agent doesn't change its folder", async () => {
  const { w, id } = await coding();
  expect((await w.manager.offers(id)).changesFolder).toBeUndefined();
  await expect(w.manager.changeFolder(id, "home/Studio/site")).rejects.toThrow("MOSS's own agent");
  await expect(w.manager.changeFolder("s_nobody", "home/Studio/site")).rejects.toThrow("no session");
  expect(w.host.get(id)?.root).toBe("home/Studio/project1");
});
