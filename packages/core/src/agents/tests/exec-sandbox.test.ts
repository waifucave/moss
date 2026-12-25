// The command sandbox of a harness session's exec tools (`AgentManager.execSandboxOf`) is the one its own Bash draws: at the session's level,
// the stricter of its own and its computer's, never the computer's alone.
import { afterEach, expect, test } from "bun:test";
import { World } from "./world";

let world: World | undefined;
afterEach(async () => { await world?.close(); world = undefined; });

test("an agent started below its environment's level draws the exec sandbox at its own level, whatever the environment's level is now", async () => {
  // The session is held open (a `say` alone ends the turn, and a session whose turn ended can end before the row reads its sandbox).
  // No PATH folders from the machine running the test (its own PATH may name folders of the person's real home), as moss-code.test.ts's bot child.
  world = new World({ level: "automatic", script: [[{ say: "ready" }, { wait: true }]], pathFolders: () => [] });
  const r = await world.manager.start({ caller: { kind: "bot", bot: "alpha", session: "s_alpha", origin: "user", level: "read-only" }, backend: "fake", prompt: "x", root: "home/Studio/project1", title: "t" });
  const atAutomatic = world.manager.execSandboxOf(r.sessionId);
  expect(atAutomatic).toBeDefined();
  world.changeLevel("read-only");
  // Its own level was read-only all along, so the computer's level moving to read-only changes nothing it draws.
  expect(world.manager.execSandboxOf(r.sessionId)).toEqual(atAutomatic);
  expect(world.manager.execSandboxOf("no-such-session")).toBeUndefined();
  // Its own folder is a root of its own, as for its Bash.
  expect(world.manager.execRootsOf(r.sessionId).map((p) => p.split("/").at(-1))).toEqual(["project1"]);
  expect(world.manager.execRootsOf("no-such-session")).toEqual([]);
});
