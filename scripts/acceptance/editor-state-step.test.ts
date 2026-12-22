import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKUP_MARK, FACTS_JS, filesHolding, portOf, STATE_KEY, STATE_SETTING, trustPageSays, widthKept } from "./editor-state-step";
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

test("a side bar width is kept within two pixels, not more", () => {
  expect(widthKept(380, 380)).toBe(true);
  expect(widthKept(380, 382)).toBe(true);
  expect(widthKept(380, 300)).toBe(false);
});

test("the person's setting and keybinding are not keys MOSS's look writes, and the chord has no default binding's shape", () => {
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
