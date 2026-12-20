import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stagePreview } from "./preview";

test("only the arm64 Mac Code installer takes the unchanged pinned archive and notices", async () => {
  const root = mkdtempSync(join(tmpdir(), "preview-stage-"));
  try {
    const daemon = join(root, "daemon");
    const archive = "test archive";
    const sha256 = createHash("sha256").update(archive).digest("hex");
    const pin = { url: "https://example.test/preview", platform: "darwin-arm64", unpack: "tar.gz", size: archive.length, sha256 };
    mkdirSync(join(root, "plugins/preview"), { recursive: true });
    cpSync(join(import.meta.dir, "preview"), join(root, "scripts/release/preview"), { recursive: true });
    writeFileSync(join(root, "plugins/preview/moss.json"), JSON.stringify({ downloads: { baguette: pin } }));
    const get = (async () => new Response(archive)) as unknown as typeof fetch;
    await stagePreview(root, daemon, "windows-x64", get);
    expect(existsSync(daemon)).toBe(false);
    await expect(stagePreview(root, daemon, pin.platform, (async () => new Response("wrong")) as unknown as typeof fetch)).rejects.toThrow("SHA-256");
    await stagePreview(root, daemon, pin.platform, get);
    expect(readFileSync(join(daemon, "preview", sha256 + ".tar.gz"), "utf8")).toBe(archive);
    for (const f of ["LICENSE", "LICENSE.idb", "THIRD-PARTY.md"]) expect(existsSync(join(daemon, "preview", f))).toBe(true);
    const config = (app: string) => readFileSync(join(import.meta.dir, "../../apps", app, "electron-builder.yml"), "utf8");
    expect(config("desktop")).toContain("from: out/daemon/preview");
    expect(config("moss")).not.toContain("daemon/preview");
  } finally { rmSync(root, { recursive: true, force: true }); }
});
