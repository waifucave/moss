// What the person gives a coding session whose agent runs on another environment (`session.addFolder`, `session.setStyle`): Studio starts and
// keeps the session, Laptop runs its agent and has the folders and the styles. A real manager and a real session host on each side.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import type { DurableSessionHost } from "../../sessions/durable-host";
import { closePair, make, STUDIO } from "./pair";
import { waitFor } from "./world";

setDefaultTimeout(60_000);
afterEach(closePair);

const STYLES = { list: () => [{ name: "default", description: "" }, { name: "learning", description: "Leaves some to do." }], resolve: (n: string) => (n === "learning" ? { body: "Leave a few small pieces to the person." } : null) };

async function away() {
  const p = make({ a: { durableHost: true }, b: { durableHost: true, says: { folders: true }, outputStyles: STYLES as never, script: [[{ say: "One." }], [{ say: "Two." }], [{ say: "Three." }]] } });
  const host = p.a.host as unknown as DurableSessionHost;
  const { sessionId: id } = await p.a.manager.start({ caller: { kind: "user", device: STUDIO, clientMessageId: "m0" }, backend: "fake", computer: "Laptop", root: "home/Laptop/project1", prompt: "Begin.", title: "Fix it" });
  const idle = () => waitFor(() => (host.get(id)?.status === "idle" ? true : undefined), "idle");
  await waitFor(() => (p.b.report("prompt").length > 0 ? true : undefined), "the first prompt");
  await idle();
  const say = async (text: string) => {
    const n = p.b.report("prompt").length;
    await host.sendUser(id, { text, device: STUDIO, sentAt: p.a.clock.now(), clientMessageId: `c-${text}` });
    await waitFor(() => (p.b.report("prompt").length > n ? true : undefined), text);
    await idle();
    return JSON.stringify(p.b.report("prompt").at(-1));
  };
  mkdirSync(join(p.b.userHome, "site"), { recursive: true });
  return { p, id, say, site: realpathSync.native(join(p.b.userHome, "site")), offers: () => p.a.manager.offers(id) };
}

test("a folder of the environment its agent runs on is given and taken back there, told to the agent once, and kept with the session", async () => {
  const s = await away();
  expect(await s.offers()).toMatchObject({ folders: [], joins: false, compacts: false });
  await s.p.a.manager.setFolder(s.id, "home/Laptop/site", true);
  expect((await s.offers()).folders).toEqual(["home/Laptop/site"]);
  expect(await s.say("the site too")).toContain(`- ${s.site}`);
  expect(s.p.b.report("session").at(-1)).toMatchObject({ folders: [s.site] });
  expect(await s.say("and now")).not.toContain(s.site);
  await expect(s.p.a.manager.setFolder(s.id, "home/Laptop/nowhere", true)).rejects.toThrow("isn't there");
  await s.p.a.manager.setFolder(s.id, "home/Laptop/site", false);
  expect((await s.offers()).folders).toEqual([]);
});

test("its answer styles are that environment's, and the one chosen is said to the agent there", async () => {
  const s = await away();
  expect((await s.offers()).style).toMatchObject({ now: "default", list: [{ name: "default" }, { name: "learning" }] });
  await s.p.a.manager.setStyle(s.id, "learning");
  expect((await s.offers()).style).toMatchObject({ now: "learning" });
  expect(await s.say("go on")).toContain("The person chose");
  await expect(s.p.a.manager.setStyle(s.id, "nowhere")).rejects.toThrow("no such answer style");
});

test("an agent that decides itself when its conversation is made short takes no such limit, here or there", async () => {
  const s = await away();
  expect((await s.offers()).compactAt).toBeUndefined();
  await expect(s.p.a.manager.setCompactAt(s.id, 500_000)).rejects.toThrow("decides that itself");
});
