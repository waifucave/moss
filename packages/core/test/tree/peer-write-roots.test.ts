// Another computer's file write at accept edits is judged by the level and the shell's roots (tree/holder.ts `#judge`): inside the folders a bot's own shell
// writes here with no card it runs; anywhere else it needs the user's signed answer (the same rule as a local bot's file tools). Other levels are unchanged.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Level } from "@waifucave/moss-protocol";
import { LocalHolder } from "../../src/tree/holder";
import { hostOs } from "../../src/tree/names";

const bases: string[] = [];
afterEach(() => { for (const r of bases.splice(0)) rmSync(r, { recursive: true, force: true }); });
const code = async (p: Promise<unknown>): Promise<string> => p.then(() => "ok", (e: unknown) => `${(e as { code?: string }).code}${(e as { detail?: { needsAnswer?: boolean } }).detail?.needsAnswer ? ":needs-answer" : ""}`);

function setup(own: Level, reviewer?: () => Promise<"safe" | "risky" | "unavailable">) {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), "moss-peer-write-")));
  bases.push(base);
  const home = join(base, "me");
  mkdirSync(join(home, "Documents"), { recursive: true });
  mkdirSync(join(home, "Elsewhere"), { recursive: true });
  const h = new LocalHolder({
    clock: { now: () => Date.now() }, name: () => "Studio", home, os: hostOs(), botsRoot: join(home, ".moss", "bots"), level: () => own,
    peerEditRoots: (level) => (level === "accept-edits" ? [join(home, "Documents")] : []),
    ...(reviewer ? { reviewer: reviewer as never } : {}),
  });
  return { h, home, tree: (...p: string[]) => ["home/Studio", ...p].join("/") };
}
const P = { kind: "peer", device: "dev_a" } as const;
const text = (t: string) => ({ encoding: "utf8", text: t }) as const;

describe("a peer's write at accept edits", () => {
  test("inside the shell's folders it runs; outside it needs the user's answer", async () => {
    const { h, home, tree } = setup("accept-edits");
    expect(await code(h.write(tree("Documents", "a.txt"), text("x"), { as: P, level: "accept-edits" }))).toBe("ok");
    expect(existsSync(join(home, "Documents", "a.txt"))).toBe(true);
    expect(await code(h.write(tree("Elsewhere", "b.txt"), text("x"), { as: P, level: "accept-edits" }))).toBe("refused:needs-answer");
    expect(existsSync(join(home, "Elsewhere", "b.txt"))).toBe(false);
  });
  test("the call's level counts too: this environment at automatic, the call at accept edits, is the same rule", async () => {
    const { h, tree } = setup("automatic");
    expect(await code(h.write(tree("Elsewhere", "b.txt"), text("x"), { as: P, level: "accept-edits" }))).toBe("refused:needs-answer");
  });
  test("at automatic on both sides the level alone lets it through, as before", async () => {
    const { h, tree } = setup("automatic");
    expect(await code(h.write(tree("Elsewhere", "b.txt"), text("x"), { as: P, level: "automatic" }))).toBe("ok");
  });
  test("a `..` out of a root, and a root's sibling with the same prefix, are outside", async () => {
    const { h, home, tree } = setup("accept-edits");
    mkdirSync(join(home, "Documents2"));
    expect(await code(h.write(tree("Documents2", "c.txt"), text("x"), { as: P, level: "accept-edits" }))).toBe("refused:needs-answer");
    expect(await code(h.write(tree("Documents", "..", "Elsewhere", "d.txt"), text("x"), { as: P, level: "accept-edits" }))).not.toBe("ok");
  });
});

describe("every other change a peer makes is judged by the same rule, with its real paths", () => {
  const AE = { as: P, level: "accept-edits" } as const;
  const rows: [string, (h: ReturnType<typeof setup>) => Promise<unknown>, (h: ReturnType<typeof setup>) => Promise<unknown>][] = [
    ["mkdir", (x) => x.h.mkdir(x.tree("Documents", "new"), AE), (x) => x.h.mkdir(x.tree("Elsewhere", "new"), AE)],
    ["create", (x) => x.h.create(x.tree("Documents", "c.txt"), { ...AE, exclusive: true }), (x) => x.h.create(x.tree("Elsewhere", "c.txt"), { ...AE, exclusive: true })],
    ["writeAt", (x) => x.h.writeAt(x.tree("Documents", "seed.txt"), 0, text("y"), AE), (x) => x.h.writeAt(x.tree("Elsewhere", "seed.txt"), 0, text("y"), AE)],
    ["setattr", (x) => x.h.setattr(x.tree("Documents", "seed.txt"), { ...AE, executable: true }), (x) => x.h.setattr(x.tree("Elsewhere", "seed.txt"), { ...AE, executable: true })],
    ["symlink", (x) => x.h.symlink(x.tree("Documents", "ln"), "seed.txt", AE), (x) => x.h.symlink(x.tree("Elsewhere", "ln"), "seed.txt", AE)],
    ["move within the roots", (x) => x.h.move(x.tree("Documents", "seed.txt"), x.tree("Documents", "moved.txt"), AE), (x) => x.h.move(x.tree("Documents", "seed.txt"), x.tree("Elsewhere", "moved.txt"), AE)],
    ["move out from outside", (x) => x.h.move(x.tree("Documents", "seed.txt"), x.tree("Documents", "m2.txt"), AE), (x) => x.h.move(x.tree("Elsewhere", "seed.txt"), x.tree("Documents", "m2.txt"), AE)],
  ];
  for (const [name, inside, outside] of rows) {
    test(`${name}: inside the shell's folders it runs, with any end outside it needs the signed answer`, async () => {
      const x = setup("accept-edits");
      writeFileSync(join(x.home, "Documents", "seed.txt"), "s");
      writeFileSync(join(x.home, "Elsewhere", "seed.txt"), "s");
      expect(await code(inside(x) as Promise<unknown>)).toBe("ok");
      writeFileSync(join(x.home, "Documents", "seed.txt"), "s");
      expect(await code(outside(x) as Promise<unknown>)).toBe("refused:needs-answer");
    });
  }
  test("a link made inside the roots whose target lies outside them needs the signed answer; one whose target is inside runs", async () => {
    const x = setup("accept-edits");
    writeFileSync(join(x.home, "Elsewhere", "seed.txt"), "s");
    writeFileSync(join(x.home, "Documents", "seed.txt"), "s");
    expect(await code(x.h.symlink(x.tree("Documents", "ln-in"), "seed.txt", AE))).toBe("ok");
    expect(await code(x.h.symlink(x.tree("Documents", "ln-out"), "../Elsewhere/seed.txt", AE))).toBe("refused:needs-answer");
  });
  test("a reviewer's \"safe\" never passes a change outside the shell's folders at accept edits: it needs the person's signed answer, and the reviewer isn't asked", async () => {
    let asked = 0;
    const x = setup("accept-edits", async () => { asked++; return "safe"; });
    expect(await code(x.h.write(x.tree("Elsewhere", "r.txt"), text("x"), { as: P, level: "accept-edits" }))).toBe("refused:needs-answer");
    expect(await code(x.h.remove(x.tree("Documents", "nothing"), { as: P, level: "accept-edits" }))).not.toBe("ok");
    expect(asked).toBe(0);
  });
});
