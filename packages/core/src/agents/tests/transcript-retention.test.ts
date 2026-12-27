import { expect, test } from "bun:test";
import { mkdtemp, mkdir, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SessionView } from "@waifucave/moss-protocol";
import { trimTranscripts } from "../transcript-retention";

async function home() {
  const root = await mkdtemp(join(tmpdir(), "bot-agents-"));
  const top = join(root, "bots", "alpha", "agents");
  const sessions = new Map<string, SessionView>();
  const add = async (id: string, at: number, patch: Partial<SessionView> = {}) => {
    sessions.set(id, { id, bot: "alpha", kind: "agent", computer: "Studio", status: "idle", startedAt: 0, updatedAt: at, ...patch });
    await mkdir(join(top, id), { recursive: true });
    await writeFile(join(top, id, "acp.ndjson"), "data");
  };
  const host = { get: (id: string) => sessions.get(id), keptHere: (id: string) => id !== "copy" };
  return { root, top, add, host, sessions, names: async () => (await readdir(top)).sort() };
}

test("the oldest finished logs leave first, by count and by size", async () => {
  const w = await home();
  await w.add("first", 3);
  await w.add("second", 1, { status: "failed" });
  await w.add("third", 2, { status: "stopped" });
  await trimTranscripts(w.root, "alpha", w.host, { count: 2, bytes: 100 });
  expect(await w.names()).toEqual(["first", "third"]);
  await trimTranscripts(w.root, "alpha", w.host, { count: 2, bytes: 4 });
  expect(await w.names()).toEqual(["first"]);
  expect(w.sessions.size).toBe(3);
});

test("work in progress, the person's kept records and folders with other files stay", async () => {
  const w = await home();
  await w.add("live", 1, { status: "prompting" });
  await w.add("task", 1, { waiting: { tasks: 1, children: 0 } });
  await w.add("pin", 1, { pinned: true });
  await w.add("reply", 1, { pins: 2 });
  await w.add("label", 1, { label: "Keep" });
  await w.add("archived", 1, { archived: true });
  await w.add("copy", 1);
  await w.add("extra", 1);
  await writeFile(join(w.top, "extra", "note.md"), "mine");
  const keep = await w.names();
  await w.add("old", 2);
  await trimTranscripts(w.root, "alpha", w.host, { count: 0, bytes: 0 });
  expect(await w.names()).toEqual(keep);
  expect((await readdir(join(w.top, "extra"))).sort()).toEqual(["acp.ndjson", "note.md"]);
});
