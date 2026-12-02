// The credential-file notice reaches the person as a readable line: fixed words in `text`, the file in `where.file`, whatever the file's name, through the
// real notice store (which cuts and cleans what it is given) and the protocol's own schema; the island says its own line for it.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EngineNotice } from "@waifucave/moss-protocol";
import { EngineNoticeStore, noticesPath } from "../../src/engine-notices/store";
import { ISLAND_LINES, noticeLine } from "../../src/engine-notices/island";
import { CREDENTIAL_NOTICE_KIND, CREDENTIAL_NOTICE_TEXT, undeniedCredentialNotice } from "../../src/fence/win-credential-notice";

describe("the notice for a credential file MOSS can't hold back", () => {
  test("its sentence is fixed words within the protocol's limit, with no file name in it; the file is `where.file`", () => {
    expect(CREDENTIAL_NOTICE_TEXT.length).toBeLessThanOrEqual(400);
    const n = undeniedCredentialNotice("C:\\npm\\prefix\\etc\\npmrc");
    expect(n).toEqual({ kind: "windows-credential-undenied", text: CREDENTIAL_NOTICE_TEXT, where: { file: "C:\\npm\\prefix\\etc\\npmrc" } });
    expect(CREDENTIAL_NOTICE_TEXT).not.toContain("npm");
  });

  test("through the store: stored, said once per file, valid for the protocol, and a long or odd file name changes nothing about the sentence", () => {
    const dir = mkdtempSync(join(tmpdir(), "moss-cred-notice-"));
    try {
      const store = new EngineNoticeStore({ home: dir, minIntervalMs: 0, log: () => {} });
      const long = `C:\\${"d".repeat(450)}\\etc\\npmrc`;
      for (const f of ["C:\\npm\\prefix\\etc\\npmrc", "C:\\npm\\prefix\\etc\\npmrc", long, "C:\\odd\u202e\\npmrc"]) store.add(undeniedCredentialNotice(f));
      const list = store.list().notices;
      expect(list).toHaveLength(3); // the same file twice is one notice (counted); each other file is its own
      for (const n of list) {
        expect(EngineNotice.safeParse(n).success).toBe(true);
        expect(n.kind).toBe(CREDENTIAL_NOTICE_KIND);
        expect(n.text).toBe(CREDENTIAL_NOTICE_TEXT);
        expect(n.where?.file?.length ?? 0).toBeGreaterThan(0);
        expect((n.where?.file ?? "").length).toBeLessThanOrEqual(300);
        expect(n.where?.file ?? "").not.toMatch(/\u202e/); // a bidirectional mark is cleaned from what a command chose
      }
      expect(list.find((n) => n.where?.file === "C:\\npm\\prefix\\etc\\npmrc")?.count).toBe(2);
      // On disk it is the same, read back by the next start.
      store.flush();
      const again = new EngineNoticeStore({ home: dir, minIntervalMs: 0, log: () => {} }).list().notices;
      expect(again).toHaveLength(3);
      expect(JSON.parse(readFileSync(noticesPath(dir), "utf8")).notices.every((n: { kind: string }) => n.kind === CREDENTIAL_NOTICE_KIND)).toBe(true);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test("the island says its own line for the kind (and the general one is for the kinds with none)", () => {
    expect(ISLAND_LINES[CREDENTIAL_NOTICE_KIND]).toBe("A credential file can't be held back. Open MOSS.");
    const dir = mkdtempSync(join(tmpdir(), "moss-cred-notice-"));
    try {
      const store = new EngineNoticeStore({ home: dir, minIntervalMs: 0, log: () => {} });
      store.add(undeniedCredentialNotice("C:\\x\\npmrc"));
      expect(noticeLine(store.list().notices, Date.now())?.text).toBe("A credential file can't be held back. Open MOSS.");
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
