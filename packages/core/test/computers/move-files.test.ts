// A session comes back to an environment that still has its earlier files. Exercise the receiving half on disk.
import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MoveHalves } from "../../src/agents/move-halves";
import { chatFolderOf } from "../../src/bots/staged-files";
import { outdirPath } from "../../src/sessions/outdir";
import { hostOs } from "../../src/tree/names";
import { holdOpen } from "../tree/held-open";

const homes: string[] = [];
afterEach(() => {
  for (const dir of homes.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

async function returning(names: string[]) {
  const userHome = realpathSync.native(mkdtempSync(join(tmpdir(), "moss return ü ")));
  homes.push(userHome);
  const mossHome = join(userHome, ".moss"), session = "chat_1";
  const folder = chatFolderOf(mossHome, session), outputs = outdirPath(mossHome, session);
  mkdirSync(folder, { recursive: true });
  mkdirSync(outputs, { recursive: true });
  writeFileSync(join(folder, "old.txt"), "old chat");
  const receiver = new MoveHalves({
    userHome, mossHome, os: hostOs(), self: () => "Desk", reads: () => undefined,
    startRoot: async () => folder, memory: async () => ({ projects: join(mossHome, "projects"), temp: userHome }),
  });
  const data = Buffer.from("new");
  const move = await receiver.begin({ session, chat: true, files: names.map((name) => ({ kind: "session", rel: `outputs/${name}`, size: data.length, mode: 0o600 })) });
  await receiver.write({ ...move, pieces: names.map((_, file) => ({ file, data: data.toString("base64"), hash: createHash("sha256").update(data).digest("hex") })) });
  return { receiver, move, folder, outputs };
}

test("a returning session never borrows a neighbouring file for a backup, whether kept or taken back", async () => {
  for (const keep of [false, true]) {
    const { receiver, move, outputs, folder } = await returning(["plan.txt"]);
    writeFileSync(join(outputs, "plan.txt"), "old");
    writeFileSync(join(outputs, "plan.txt.moving"), "other");
    await receiver.place(move);
    if (keep) await receiver.keep(move);
    else await receiver.drop(move);
    expect(readdirSync(outputs).sort()).toEqual(["plan.txt", "plan.txt.moving"]);
    expect(readFileSync(join(outputs, "plan.txt.moving"), "utf8")).toBe("other");
    expect(readFileSync(join(outputs, "plan.txt"), "utf8")).toBe(keep ? "new" : "old");
    if (!keep) expect(readFileSync(join(folder, "old.txt"), "utf8")).toBe("old chat");
  }
});

test("a long output name can come back without losing the previous copy on cancel", async () => {
  const name = "a".repeat(248) + ".txt";
  const { receiver, move, outputs } = await returning([name]);
  writeFileSync(join(outputs, name), "old");
  await receiver.place(move);
  await receiver.drop(move);
  expect(readFileSync(join(outputs, name), "utf8")).toBe("old");
});

test("an output that can't be replaced (held open on Windows, a folder elsewhere) stops the move and leaves the earlier files in place", async () => {
  const { receiver, move, outputs, folder } = await returning(["first.txt", "held.txt"]);
  const file = join(outputs, "held.txt");
  if (process.platform !== "win32") mkdirSync(file);
  const contents = process.platform === "win32" ? file : join(file, "inside");
  writeFileSync(contents, "held");
  writeFileSync(join(outputs, "first.txt"), "first");
  const held = process.platform === "win32" ? await holdOpen(file) : undefined;
  try {
    await expect(receiver.place(move)).rejects.toThrow("held.txt");
    await receiver.drop(move);
    expect(readFileSync(contents, "utf8")).toBe("held");
    expect(readFileSync(join(outputs, "first.txt"), "utf8")).toBe("first");
    expect(readFileSync(join(folder, "old.txt"), "utf8")).toBe("old chat");
  } finally {
    // Writing the newline only asks PowerShell to close the file. Wait for the handle before removing the test home.
    if (held) { held.letGo(); await held.exited; }
  }
}, 60_000);
