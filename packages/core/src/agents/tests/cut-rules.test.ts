// A coding session in a project whose settings were cut as they were saved, and can't be read: its rules in that file may be missing, so
// the session says so before its first turn.
import { afterEach, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { addLocalDir } from "../../settings";
import { acpRecordEvent } from "../../sessions/wire";
import { cutSaveNotes, finishCutSavesLater } from "../../sessions/atomic-file";
import { waitFor, World } from "./world";

let world: World | undefined;
afterEach(async () => { await world?.close(); world = undefined; });

test("the session names the file whose rules may be missing", async () => {
  const w = world = new World({ durableHost: true });
  const path = join(w.project, ".moss", "settings.local.json");
  mkdirSync(join(w.project, ".moss"), { recursive: true });
  writeFileSync(path, `${JSON.stringify({ permissions: { deny: ["Bash(rm:*)"], additionalDirectories: ["/kept"] } }, null, 2)}\n`);
  // The power goes part way through a save of it, and the file can't be written afterwards.
  const real = fs.writeSync;
  let gone = false;
  const spy = spyOn(fs, "writeSync").mockImplementation(((fd: number, data: Uint8Array, at: number, length: number, position?: number) => {
    if (gone) throw new Error("the power went");
    if (position === undefined) return real(fd, data, at, length);
    gone = true;
    real(fd, data, at, length - 6, position);
    throw new Error("the power went");
  }) as typeof fs.writeSync);
  try { expect(() => addLocalDir(w.project, "/more", w.mossHome)).toThrow("the power went"); } finally { spy.mockRestore(); }
  // What is left is then changed, and is no JSON either way: nothing can be finished, and no rule can be read.
  writeFileSync(path, "{ half a file");
  await finishCutSavesLater(cutSaveNotes(w.mossHome), { again: [] });

  const { sessionId } = await w.manager.start({ caller: { kind: "user", device: "d".repeat(16), clientMessageId: "m1", sentAt: w.clock.now() }, backend: "fake", prompt: "Go.", root: "home/Studio/project1" });
  const notices = () => w.host.history(sessionId).flatMap((r) => (r.type === "driver" && r.event.type === "agent_notice" ? [String((r.event as { text?: string }).text)] : []));
  await waitFor(() => w.host.history(sessionId).some((r) => r.type === "turn_ended"), "the first turn");
  expect(notices().filter((t) => t.includes(path) && t.includes("may not apply"))).toHaveLength(1);
  const shown = w.host.history(sessionId).flatMap((r) => r.type === "driver" && r.event.type === "agent_notice" ? [acpRecordEvent(r.event)] : []);
  expect(shown).toContainEqual(expect.objectContaining({ type: "continuity_warning", warning: "project_rules_unfinished", text: expect.stringContaining(path) }));
}, 30_000);
