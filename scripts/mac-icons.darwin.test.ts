// The same Icon Composer document electron-builder gives actool, drawn with
// Xcode's own material renderer. No app, keychain, signing or simulator.
import { expect, test } from "bun:test";
import { Resvg } from "@resvg/resvg-js";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const styles = ["Default", "Dark", "TintedLight", "TintedDark", "ClearLight", "ClearDark"] as const;
const sizes = [1024, 128, 32] as const;
const sha = (data: Buffer) => createHash("sha256").update(data).digest("hex");

function draw(icon: string, app: string): Buffer {
  const xcode = execFileSync("xcode-select", ["-p"], { encoding: "utf8" }).trim();
  const tool = resolve(xcode, "../Applications/Icon Composer.app/Contents/Executables/ictool");
  expect(existsSync(tool)).toBe(true);
  const out = mkdtempSync(join(tmpdir(), "moss-icon-"));
  const parts: string[] = [];
  const full = new Set<string>();
  try {
    for (const [i, style] of styles.entries()) {
      const x = (i % 2) * 1240, y = Math.floor(i / 2) * 1120;
      const dark = style.endsWith("Dark");
      const ink = dark ? "#f8f6f1" : "#1c1917";
      parts.push(`<g transform="translate(${x} ${y})"><rect width="1240" height="1120" fill="${dark ? "#353333" : "#efece8"}"/>
        <text x="54" y="58" font-family="Helvetica" font-size="32" fill="${ink}">${app} · ${style} · 1024 px</text>`);
      for (const size of sizes) {
        const path = join(out, `${style}-${size}.png`);
        execFileSync(tool, [icon, "--export-image", "--platform", "macOS", "--rendition", style,
          "--width", String(size), "--height", String(size), "--scale", "1", "--output-file", path], { stdio: "pipe" });
        const bytes = readFileSync(path);
        expect([bytes.readUInt32BE(16), bytes.readUInt32BE(20)]).toEqual([size, size]);
        if (size === 1024) full.add(sha(bytes));
        const left = size === 1024 ? 12 : 1120 - size / 2, top = size === 1024 ? 72 : size === 128 ? 399 : 656;
        parts.push(`<image x="${left}" y="${top}" width="${size}" height="${size}" xlink:href="data:image/png;base64,${bytes.toString("base64")}"/>`);
        if (size !== 1024) parts.push(`<text x="1120" y="${top + size + 30}" text-anchor="middle" font-family="Helvetica" font-size="19" fill="${ink}">${size} px</text>`);
      }
      parts.push("</g>");
    }
    expect(full.size).toBe(styles.length);
    return new Resvg(`<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="2480" height="3360">${parts.join("")}</svg>`).render().asPng();
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

for (const [folder, name] of [["moss", "MOSS"], ["desktop", "MOSS Code"]] as const) {
  test(`${name} renders in six macOS appearances at three sizes`, () => {
    const bytes = draw(join(import.meta.dir, "..", "apps", folder, "build", "Icon.icon"), name);
    if (process.env.GITHUB_EVENT_NAME === "workflow_dispatch") {
      const file = folder === "moss" ? "moss-appearances.png" : "moss-code-appearances.png";
      const b64 = bytes.toString("base64");
      console.log(`@@BEGIN icons ${file} ${bytes.length} ${sha(bytes)}`);
      for (let i = 0; i < b64.length; i += 3000) console.log(`@@D ${b64.slice(i, i + 3000)}`);
      console.log(`@@END icons ${file}`);
    }
  }, 180_000);
}
