// Another computer's file write at accept edits is judged by the level and the shell's roots (tree/holder.ts `#judge`): inside the folders a bot's own shell
// writes here with no card it runs; anywhere else it needs the user's signed answer (the same rule as a local bot's file tools). Other levels are unchanged.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Level } from "@waifucave/moss-protocol";
import { LocalHolder } from "../../src/tree/holder";
import { hostOs } from "../../src/tree/names";

const bases: string[] = [];
afterEach(() => { for (const r of bases.splice(0)) rmSync(r, { recursive: true, force: true }); });
const code = async (p: Promise<unknown>): Promise<string> => p.then(() => "ok", (e: unknown) => `${(e as { code?: string }).code}${(e as { detail?: { needsAnswer?: boolean } }).detail?.needsAnswer ? ":needs-answer" : ""}`);

function setup(own: Level) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "moss-peer-write-")));
  bases.push(base);
  const home = join(base, "me");
  mkdirSync(join(home, "Documents"), { recursive: true });
  mkdirSync(join(home, "Elsewhere"), { recursive: true });
  const h = new LocalHolder({
    clock: { now: () => Date.now() }, name: () => "Studio", home, os: hostOs(), botsRoot: join(home, ".moss", "bots"), level: () => own,
    peerEditRoots: (level) => (level === "accept-edits" ? [join(home, "Documents")] : []),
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
  test("the call's level counts too: this computer at automatic, the call at accept edits, is the same rule", async () => {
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
