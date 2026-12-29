import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { replaceImage } from "../src/appimage-update";

test("a missing download or a full destination disk leaves the previous AppImage runnable", () => {
  const dir = mkdtempSync(join(tmpdir(), "image-update-"));
  try {
    const app = join(dir, "My MOSS.AppImage"), cache = join(dir, "cache");
    mkdirSync(cache);
    const fresh = join(cache, "MOSS-2.0.0-x86_64.AppImage");
    writeFileSync(app, "old");
    expect(() => replaceImage(app, fresh)).toThrow();
    expect(readFileSync(app, "utf8")).toBe("old");
    writeFileSync(fresh, "new");
    expect(() => replaceImage(app, fresh, (_, to) => {
      writeFileSync(to, "partial");
      throw new Error("ENOSPC");
    })).toThrow("ENOSPC");
    expect(readFileSync(app, "utf8")).toBe("old");
    expect(readdirSync(dir).sort()).toEqual(["My MOSS.AppImage", "cache"]);
    replaceImage(app, fresh);
    expect(readFileSync(app, "utf8")).toBe("new");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
