import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKUP_MARK, FACTS_JS, filesHolding, notRun, portOf, STATE_KEY, STATE_SETTING, TRUST_LOOK_JS, trustPageSays, trustPageWords, trustWord, widthKept } from "./editor-state-step";
import { EDITOR_STATE_BACK_STEP, EDITOR_STATE_BACKUP_STEP, EDITOR_STATE_SET_STEP, EDITOR_STEPS } from "./editor-step";

test("the state rows are the editor unit's last three: set, back, then the backup read after the same restart", () => {
  expect(EDITOR_STEPS.slice(-3)).toEqual([EDITOR_STATE_SET_STEP, EDITOR_STATE_BACK_STEP, EDITOR_STATE_BACKUP_STEP]);
});

test("a panel frame's port is read from its loopback address only", () => {
  expect(portOf("http://127.0.0.1:51234/?folder=x")).toBe(51234);
  expect(portOf("http://localhost:51234/")).toBeUndefined();
  expect(portOf(undefined)).toBeUndefined();
  expect(portOf("")).toBeUndefined();
});

test("the trust page's header is read as restricted, trusted or unknown, Restricted Mode first", () => {
  expect(trustPageSays("You are in Restricted Mode")).toBe("restricted");
  expect(trustPageSays("In Restricted Mode, some features are disabled because this folder is not trusted.")).toBe("restricted");
  expect(trustPageSays("You trust this folder")).toBe("trusted");
  expect(trustPageSays("Trusted")).toBe("trusted");
  expect(trustPageSays("")).toBe("unknown");
});

/** An editor by a clock of its own: from `badgeAt` its status bar says Restricted Mode, from `pageAt` a trust page that is open says `header`. */
const editor = (o: { badgeAt?: number; pageAt?: number; header?: string }) => {
  let t = 0, page = false;
  const opened: number[] = [];
  return { opened, word: () => trustWord(async () => ({ badge: t >= (o.badgeAt ?? Infinity), header: page && t >= (o.pageAt ?? Infinity) ? o.header ?? "You are in Restricted Mode" : "" }),
    async () => { opened.push(t); page = true; t += 1_500; }, { quiet: 20_000, again: 20_000, bound: 60_000, now: () => t, sleep: async (ms) => { t += ms; } }), at: () => t };
};

test("the editor's first word on its trust is taken wherever it comes, as soon as it comes", async () => {
  const quick = editor({ badgeAt: 3_000 });
  expect(await quick.word()).toMatchObject({ says: "restricted", by: "status bar" });
  expect([quick.opened, quick.at()]).toEqual([[], 3_200]);
  // Nothing in the status bar, nothing on the page at first: still starting. Then the page speaks, or the status bar does.
  const late = editor({ pageAt: 41_000 });
  expect(await late.word()).toMatchObject({ says: "restricted", by: "trust page" });
  expect(late.at()).toBeLessThan(43_000);
  expect(await editor({ badgeAt: 41_000 }).word()).toMatchObject({ says: "restricted", by: "status bar" });
  expect(await editor({ pageAt: 0, header: "You trust this folder" }).word()).toMatchObject({ says: "trusted", by: "trust page" });
});

test("an editor that says nothing of its trust is never read as an answer", async () => {
  const mute = editor({});
  expect(await mute.word()).toBeUndefined();
  expect(mute.opened).toHaveLength(2);
});

test("a trust page that is open is read, with no palette asked for under it; one that isn't is opened first", async () => {
  const page = (open: boolean, header: string) => {
    let presses = 0;
    const words = trustPageWords(async () => ({ page: open, header: open ? header : "" }), async () => { presses++; open = true; },
      async (read) => { for (let i = 0; i < 3; i++) { const w = await read(); if (w !== undefined) return w; header = "You are in Restricted Mode"; } return "no words"; });
    return words.then((w) => [w, presses]);
  };
  expect(await page(true, "You are in Restricted Mode")).toEqual(["You are in Restricted Mode", 0]);
  expect(await page(false, "You trust this folder")).toEqual(["You trust this folder", 1]);
  // Open and still empty while the editor starts: waited for, not asked for again.
  expect(await page(true, "")).toEqual(["You are in Restricted Mode", 0]);
});

test("a row that needs an earlier one says that it didn't run, and why", () => {
  expect(notRun("the row that trusts the folder", "the editor said\n nothing")).toBe("not run: the row that trusts the folder failed before it (the editor said nothing)");
});

test("the trust page is looked at with valid JavaScript", () => {
  const read = (header: string | undefined) => JSON.parse(new Function("document", `return ${TRUST_LOOK_JS};`)({ querySelector: () => header === undefined ? null : { querySelector: () => ({ innerText: header }) } }));
  expect(read(undefined)).toEqual({ page: false, header: "" });
  expect(read(" You are in\n Restricted  Mode ")).toEqual({ page: true, header: "You are in Restricted Mode" });
});

test("a side bar width is kept within two pixels, not more", () => {
  expect(widthKept(380, 380)).toBe(true);
  expect(widthKept(380, 382)).toBe(true);
  expect(widthKept(380, 300)).toBe(false);
});

test("the person's setting isn't the minimap (held to on its own), and the chord has no default binding's shape", () => {
  expect(STATE_SETTING.key).not.toBe("editor.minimap.enabled");
  expect(STATE_KEY.key).toBe("ctrl+alt+shift+j");
});

test("a backup is found by its text under a folder, nested, and nothing else is", () => {
  const root = mkdtempSync(join(tmpdir(), "backups-"));
  try {
    mkdirSync(join(root, "ws1", "file"), { recursive: true });
    writeFileSync(join(root, "ws1", "file", "abc"), `meta\nfirst line ${BACKUP_MARK}`);
    writeFileSync(join(root, "ws1", "other"), "first line");
    expect(filesHolding(root, BACKUP_MARK)).toEqual([join(root, "ws1", "file", "abc")]);
    expect(filesHolding(join(root, "none"), BACKUP_MARK)).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("the page script the rows read facts with is valid JavaScript (a raw newline in one of its strings once made every read fail)", () => {
  expect(() => new Function(`return ${FACTS_JS};`)).not.toThrow();
});

test("the visible editor status line identifies Restricted Mode even without an item wrapper", () => {
  const read = new Function("document", `return ${FACTS_JS};`);
  const badge = (innerText: string, width: number) => JSON.parse(read({
    querySelector: (q: string) => q.endsWith(".statusbar") ? { innerText, getBoundingClientRect: () => ({ width, height: 22 }) } : null,
    querySelectorAll: () => [],
  })).restrictedBadge;
  expect(badge(" Restricted Mode\n 0 \nLayout: U.S.", 608)).toBe(true);
  expect(badge("Restricted Mode", 0)).toBe(false);
  expect(badge("Restricted Mode disabled", 608)).toBe(false);
});
