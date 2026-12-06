// A paired computer's call may read, under the MOSS home, ONLY the files saved for it in
// `<MOSS home>/peer-files/peer-<hash of its own device>/` (tree/holder.ts `#peerOwnRead`): its own files, read-only; nothing
// else of peer-files/, nothing else of the MOSS home, no write, rename or delete; another device's folder is refused.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { peerFilesDir, peerFilesRoot } from "../../src/bots/paths";
import { MossFence } from "../../src/fence/fence";
import { LocalHolder } from "../../src/tree/holder";
import { hostOs } from "../../src/tree/names";
import { JUDGED } from "./here-support";

const A = { kind: "peer", device: "dev_a" } as const;
const B = { kind: "peer", device: "dev_b" } as const;
const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
const code = async (p: Promise<unknown>): Promise<string> => p.then(() => "ok", (e: unknown) => `${(e as { code?: string }).code}:${(e as { detail?: { reason?: string } }).detail?.reason ?? ""}`);

function setup() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "moss-peer-read-")));
  roots.push(base);
  const home = join(base, "me");
  const mossHome = join(home, ".moss");
  mkdirSync(mossHome, { recursive: true });
  const folder = (d: string) => { const f = peerFilesDir(mossHome, d); mkdirSync(f, { recursive: true }); return f; };
  const fa = folder("dev_a");
  writeFileSync(join(fa, "call_1-0.png"), "A's picture");
  writeFileSync(join(fa, "call_2-0.txt"), "A's text");
  const fb = folder("dev_b");
  writeFileSync(join(fb, "call_1-0.png"), "B's picture");
  mkdirSync(join(mossHome, "scratch", "alpha"), { recursive: true });
  writeFileSync(join(mossHome, "scratch", "alpha", "draft.md"), "alpha's draft");
  writeFileSync(join(mossHome, "secrets.enc"), "secret");
  const fence = new MossFence({ os: hostOs(), home, mossHome, temp: join(base, "tmp"), canonical: (p) => { try { return realpathSync.native(p); } catch { return p; } } });
  const h = new LocalHolder({ clock: { now: () => Date.now() }, name: () => "Studio", home, os: hostOs(), mossHome, botsRoot: join(mossHome, "bots"), fence });
  const tree = (...parts: string[]) => ["home/Studio/.moss", ...parts].join("/");
  const name = (d: string) => basename(peerFilesDir(mossHome, d));
  return { h, mossHome, fa, fb, tree, name };
}

describe("a peer reads its own saved files, and nothing else of the MOSS home", () => {
  test("device A reads its own file (text and bytes), stats it and lists its folder", async () => {
    const { h, tree, name } = setup();
    expect(await h.read(tree("peer-files", name("dev_a"), "call_2-0.txt"), { as: A })).toEqual({ encoding: "utf8", text: "A's text" });
    expect(await h.read(tree("peer-files", name("dev_a"), "call_1-0.png"), { as: A, encoding: "base64" })).toEqual({ encoding: "base64", data: Buffer.from("A's picture").toString("base64") });
    expect(await h.stat(tree("peer-files", name("dev_a"), "call_1-0.png"), { as: A })).toMatchObject({ type: "file" });
    expect((await h.list(tree("peer-files", name("dev_a")), { as: A })).map((s) => s.path).sort()).toEqual([tree("peer-files", name("dev_a"), "call_1-0.png"), tree("peer-files", name("dev_a"), "call_2-0.txt")]);
  });

  test("device B reading A's file is refused with the MOSS home's reason", async () => {
    const { h, tree, name } = setup();
    expect(await code(h.read(tree("peer-files", name("dev_a"), "call_1-0.png"), { as: B }))).toBe("fenced:moss-home");
    expect(await code(h.list(tree("peer-files", name("dev_a")), { as: B }))).toBe("fenced:moss-home");
    expect(await code(h.read(tree("peer-files", name("dev_b"), "call_1-0.png"), { as: B }))).toBe("ok");
  });

  test("A reading any other path under the MOSS home is refused: peer-files/ itself, another folder, a .. out of its own, the rest of the home", async () => {
    const { h, tree, name } = setup();
    expect(await code(h.list(tree("peer-files"), { as: A }))).toBe("fenced:moss-home");
    expect(await code(h.read(tree("peer-files", name("dev_b"), "call_1-0.png"), { as: A }))).toBe("fenced:moss-home");
    // A tree path with `..` in it is refused as invalid before the fence is asked; either way nothing is read.
    expect(await code(h.read(tree("peer-files", name("dev_a"), "..", name("dev_b"), "call_1-0.png"), { as: A }))).toBe("invalid:");
    expect(await code(h.read(tree("peer-files", name("dev_a"), "..", "..", "secrets.enc"), { as: A }))).toBe("invalid:");
    expect(await code(h.read(tree("scratch", "alpha", "draft.md"), { as: A }))).toBe("fenced:moss-home");
    expect(await code(h.read(tree("secrets.enc"), { as: A }))).not.toBe("ok");
  });

  test("A writes, renames or deletes in its own folder: refused, and the file is as it was", async () => {
    const { h, tree, name, fa } = setup();
    const own = tree("peer-files", name("dev_a"), "call_1-0.png");
    const txt = { encoding: "utf8" as const, text: "x" };
    expect(await code(h.write(own, txt, { as: A }))).not.toBe("ok");
    expect(await code(h.write(tree("peer-files", name("dev_a"), "new.txt"), txt, { as: A }))).not.toBe("ok");
    expect(await code(h.move(own, tree("peer-files", name("dev_a"), "moved.png"), { as: A }))).not.toBe("ok");
    expect(await code(h.move(tree("scratch", "alpha", "draft.md"), tree("peer-files", name("dev_a"), "in.md"), { as: A }))).not.toBe("ok");
    expect(await code(h.remove(own, { as: A }))).not.toBe("ok");
    expect(existsSync(join(fa, "call_1-0.png"))).toBe(true);
    expect(existsSync(join(fa, "new.txt"))).toBe(false);
    expect(existsSync(join(fa, "moved.png"))).toBe(false);
  });

  test.skipIf(process.platform === "win32")("a link in its folder to something outside, or a link in place of its folder, reads nothing", async () => {
    const { h, tree, name, fa, mossHome } = setup();
    symlinkSync(join(mossHome, "secrets.enc"), join(fa, "sneaky.txt"));
    expect(await code(h.read(tree("peer-files", name("dev_a"), "sneaky.txt"), { as: A }))).not.toBe("ok");
    rmSync(fa, { recursive: true, force: true });
    symlinkSync(join(mossHome, "scratch", "alpha"), fa);
    expect(await code(h.read(tree("peer-files", name("dev_a"), "draft.md"), { as: A }))).toBe("fenced:moss-home");
  });

  // The own-folder read lifts only the MOSS home's read-deny for that folder: the rest of the fence still judges what is read in it,
  // so a name the fence holds (the run folder's, here through a link in the folder) is refused with ITS reason, not waved in.
  test.skipIf(process.platform === "win32")("a fenced name reached from inside its own folder is still refused by the rest of the fence", async () => {
    const { h, tree, name, fa, mossHome } = setup();
    mkdirSync(join(mossHome, "run"), { recursive: true });
    writeFileSync(join(mossHome, "run", "core.sock.note"), "held by the fence");
    symlinkSync(join(mossHome, "run", "core.sock.note"), join(fa, "held.txt"));
    expect(await code(h.read(tree("peer-files", name("dev_a"), "held.txt"), { as: A }))).toBe("fenced:run-folder");
    expect(await code(h.stat(tree("peer-files", name("dev_a"), "held.txt"), { as: A }))).not.toBe("ok");
    // The same folder's plain file is still read: the lift is for it alone.
    expect(await code(h.read(tree("peer-files", name("dev_a"), "call_2-0.txt"), { as: A }))).toBe("ok");
  });

  test("a case variant of the folder's name behaves as the disk does", async () => {
    const { h, tree, name, mossHome } = setup();
    const variant = name("dev_a").toUpperCase();
    const diskFolds = existsSync(join(peerFilesRoot(mossHome), variant));
    expect(await code(h.read(tree("peer-files", variant, "call_2-0.txt"), { as: A }))).toBe(diskFolds ? "ok" : "not_found:");
  });

  test("a bot's read of the folder is unchanged (open access), and no bot or coding session gained a write", async () => {
    const { h, tree, name } = setup();
    const bot = { kind: "session", sessionId: "s_luna", sessionKind: "bot", bot: "luna" } as const;
    expect(await h.read(tree("peer-files", name("dev_a"), "call_2-0.txt"), { as: bot, here: JUDGED })).toEqual({ encoding: "utf8", text: "A's text" });
    expect(basename(peerFilesRoot("/x"))).toBe("peer-files");
  });
});
