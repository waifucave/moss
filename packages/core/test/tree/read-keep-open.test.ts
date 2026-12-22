// A peer's read leaves its file open for the next piece of a large read (`#takeKept` / `#putKept` in holder.ts): the walk
// and the open are reused, the fence (the person's read rules, the level) is asked for every piece as always. The open
// is kept only while the path still names the file that was opened, for a second after its last use, for at most 64
// files of one computer, and never past a name changed through the holder, a link down or the fence's change signal.
// On a throwaway home; every OS (the `tree` jobs run this folder). On Windows nothing is kept open: a held handle refuses
// a rename over it, so there the reads take the plain path and the counts stay 0.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Caller } from "@waifucave/moss-protocol";
import { MossFence } from "../../src/fence/fence";
import { personReadRules } from "../../src/fence/person-reads";
import { LocalHolder, type HolderCall } from "../../src/tree/holder";
import { hostOs } from "../../src/tree/names";

const temps: string[] = [];
const holders: LocalHolder[] = [];
afterAll(() => {
  for (const h of holders.splice(0)) h.closeKept();
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const A = "home/Studio/work/a.txt";
/** On Windows nothing is kept open (a held handle refuses a rename over it), so no read counts as opened or reused. */
const WIN = hostOs() === "windows";
const opens = (h: LocalHolder, want: { opened?: number; reused?: number }): void => {
  if (WIN) expect(h.readOpens).toEqual({ opened: 0, reused: 0 });
  else expect(h.readOpens).toMatchObject(want);
};
const refusal = (p: Promise<unknown>) => p.then(() => undefined, (e: unknown) => e as { code?: string; message?: string });

function setup(o: { rules?: () => string[]; keepOpenMs?: number } = {}) {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), "moss-keep-open-")));
  temps.push(base);
  const home = join(base, "u");
  const mossHome = join(home, ".moss");
  mkdirSync(join(home, "work"), { recursive: true });
  mkdirSync(join(mossHome, "bots"), { recursive: true });
  writeFileSync(join(home, "work", "a.txt"), "aaaaaaaa");
  const fence = new MossFence({ home, mossHome });
  const h = new LocalHolder({
    clock: { now: () => Date.now() }, name: () => "Studio", home, os: hostOs(), mossHome, botsRoot: join(mossHome, "bots"), fence,
    level: () => "automatic", fileIdKey: new Uint8Array(32).fill(7),
    ...(o.keepOpenMs === undefined ? {} : { keepOpenMs: o.keepOpenMs }),
    ...(o.rules ? { personReads: () => personReadRules({ user: o.rules!(), userHome: home, sdkHome: join(mossHome, "sdk") }) } : {}),
  });
  holders.push(h);
  const g = h.mountGrants.add({ device: "dev_a", session: "s_a", real: realpathSync.native(join(home, "work")), folder: "home/Studio/work", level: "automatic" });
  const as: Caller = { kind: "peer", device: "dev_a", sessionId: "s_a" };
  const change: HolderCall = { as, level: "automatic", grant: g.id };
  const read: HolderCall & { encoding: "utf8" } = { as, encoding: "utf8" };
  const text = async (path = A, call: HolderCall = read): Promise<string> => {
    const d = await h.read(path, { ...call, encoding: "utf8" });
    return d.encoding === "utf8" ? d.text : "";
  };
  return { h, home, change, read, text };
}

describe("a peer's read leaves its file open for the next piece, and only while the path still names that file", () => {
  test("two reads of one file in a row open it once", async () => {
    const { h, text } = setup();
    expect(await text()).toBe("aaaaaaaa");
    expect(await text()).toBe("aaaaaaaa");
    console.log(`read keep-open: 2 reads, opened ${h.readOpens.opened}, reused ${h.readOpens.reused}`);
    opens(h, { opened: 1, reused: 1 });
  });

  test("a piece of a read (offset, length) reads through the kept open", async () => {
    const { h, read } = setup();
    const a = await h.read(A, { ...read, offset: 0, length: 3 });
    const b = await h.read(A, { ...read, offset: 3, length: 3 });
    expect([a, b]).toEqual([{ encoding: "utf8", text: "aaa" }, { encoding: "utf8", text: "aaa" }]);
    opens(h, { opened: 1, reused: 1 });
  });

  test("a file renamed over under the same path, or deleted and made again, is read as the new file", async () => {
    const { h, home, text } = setup();
    expect(await text()).toBe("aaaaaaaa");
    writeFileSync(join(home, "work", "a.new"), "bbbbbbbb");
    renameSync(join(home, "work", "a.new"), join(home, "work", "a.txt"));
    expect(await text()).toBe("bbbbbbbb");
    unlinkSync(join(home, "work", "a.txt"));
    writeFileSync(join(home, "work", "a.txt"), "cccccccc");
    expect(await text()).toBe("cccccccc");
    opens(h, { opened: 3, reused: 0 });
  });

  test("a read after the file was left alone for longer than the keep-open time opens it again", async () => {
    const { h, text } = setup({ keepOpenMs: 50 });
    await text();
    await new Promise((r) => setTimeout(r, 250));
    await text();
    opens(h, { opened: 2, reused: 0 });
  });

  test("a name changed through the holder closes the kept open", async () => {
    const { h, change, text } = setup({ keepOpenMs: 60_000 });
    await text();
    await h.create("home/Studio/work/n.txt", { ...change, exclusive: false }).catch(() => undefined);
    await text();
    opens(h, { opened: 2, reused: 0 });
  });

  test("a link down closes that environment's kept opens, and the engine's stop every one", async () => {
    const { h, text } = setup({ keepOpenMs: 60_000 });
    await text();
    h.closeKept("dev_b");
    await text();
    opens(h, { opened: 1, reused: 1 });
    h.closeKept("dev_a");
    await text();
    h.closeKept();
    await text();
    opens(h, { opened: 3, reused: 1 });
  });

  test("another session of the same environment does not use the open kept for the first", async () => {
    const { h, text } = setup({ keepOpenMs: 60_000 });
    await text();
    await text(A, { as: { kind: "peer", device: "dev_a", sessionId: "s_b" } });
    opens(h, { opened: 2, reused: 0 });
  });

  test("at most 64 files are kept open for one environment, the oldest closed first", async () => {
    const { h, home, text } = setup({ keepOpenMs: 60_000 });
    for (let i = 0; i < 65; i++) writeFileSync(join(home, "work", `f${i}.txt`), `f${i}`);
    for (let i = 0; i < 65; i++) await text(`home/Studio/work/f${i}.txt`);
    opens(h, { opened: 65, reused: 0 });
    await text("home/Studio/work/f64.txt");
    opens(h, { reused: 1 });
    await text("home/Studio/work/f0.txt");
    opens(h, { reused: 1 });
    opens(h, { opened: 66 });
  });

  test("the person's read rules are asked for every piece: a rule added between two reads refuses the second, and it closes the open", async () => {
    let rules: string[] = [];
    const { h, text } = setup({ rules: () => rules, keepOpenMs: 60_000 });
    expect(await text()).toBe("aaaaaaaa");
    expect(await text()).toBe("aaaaaaaa");
    opens(h, { opened: 1, reused: 1 });
    rules = ["Read(~/work/**)"];
    const e = await refusal(text());
    console.log(`read keep-open: after a read rule was added, the next read: ${e?.code}`);
    expect(e?.code).toBe("fenced");
    rules = [];
    expect(await text()).toBe("aaaaaaaa");
    opens(h, { opened: 2, reused: 1 });
  });
});

describe("another program can rename and delete a file a peer just read (on Windows nothing is held open; elsewhere the cache holds it)", () => {
  test("another program renames and deletes the file; the next read sees the change", async () => {
    const { h, home, text } = setup({ keepOpenMs: 60_000 });
    const file = join(home, "work", "a.txt");
    expect(await text()).toBe("aaaaaaaa");
    opens(h, { opened: 1 });
    // Held open now; a plain rename and a plain delete from this process (another program) are not refused.
    renameSync(file, join(home, "work", "moved.txt"));
    expect((await refusal(text()))?.code).toBe("not_found");
    renameSync(join(home, "work", "moved.txt"), file);
    expect(await text()).toBe("aaaaaaaa");
    expect(await text()).toBe("aaaaaaaa");
    if (!WIN) expect(h.readOpens.reused).toBeGreaterThanOrEqual(1);
    unlinkSync(file);
    expect((await refusal(text()))?.code).toBe("not_found");
    writeFileSync(file, "dddddddd");
    expect(await text()).toBe("dddddddd");
  });
});
