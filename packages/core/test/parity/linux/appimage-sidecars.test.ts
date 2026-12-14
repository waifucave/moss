// Linux: an AppImage's engine is copied out of the (temporary) mount to a file that stays, and `engine install` then runs
// from THAT copy: it finds the sidecars beside itself or refuses the bundle. So the copy takes the Linux sidecars with it.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { LINUX_ENGINE_SIDECARS, copyOutOfAppImage } from "../../../../app-release/src/engine-launch";
import { engineSidecars } from "../../../src/bundled-identities";

const root = mkdtempSync(join(tmpdir(), "moss-l13-appimage-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe.skipIf(process.platform === "win32")("copyOutOfAppImage", () => {
  test("the sidecars it copies are the engine's Linux set", () => {
    expect([...LINUX_ENGINE_SIDECARS] as string[]).toEqual(engineSidecars("linux").map((s) => s.file));
  });

  test("copies moss-core and the Linux sidecars beside it", () => {
    const mount = join(root, "mount", "resources", "daemon");
    mkdirSync(mount, { recursive: true });
    const sidecars = engineSidecars("linux").map((s) => s.file);
    for (const n of ["moss-core", ...sidecars]) writeFileSync(join(mount, n), `${n} v1\n`);
    const userHome = join(root, "user");
    const target = copyOutOfAppImage(join(mount, "moss-core"), { XDG_DATA_HOME: join(userHome, "data") }, userHome);
    const files = readdirSync(dirname(target)).sort();
    console.log(`[parity] copied out of the AppImage: ${files.join(",")}`);
    expect(readFileSync(target, "utf8")).toBe("moss-core v1\n");
    for (const n of sidecars) {
      expect(existsSync(join(dirname(target), n))).toBe(true);
      expect(readFileSync(join(dirname(target), n), "utf8")).toBe(`${n} v1\n`);
    }
    expect(files.filter((f) => f.includes(".new"))).toEqual([]);
  });

  test("a bundle with moss-screen copies it beside the engine; one without it copies the engine and the rest", () => {
    const withIt = join(root, "mount3", "resources", "daemon");
    mkdirSync(withIt, { recursive: true });
    for (const n of ["moss-core", "moss-link", "moss-plugin-bun", "moss-screen"]) writeFileSync(join(withIt, n), `${n} v1\n`);
    const userHome = join(root, "user3");
    const target = copyOutOfAppImage(join(withIt, "moss-core"), { XDG_DATA_HOME: join(userHome, "data") }, userHome);
    expect(readFileSync(join(dirname(target), "moss-screen"), "utf8")).toBe("moss-screen v1\n");
    const without = join(root, "mount4", "resources", "daemon");
    mkdirSync(without, { recursive: true });
    for (const n of ["moss-core", "moss-link", "moss-plugin-bun"]) writeFileSync(join(without, n), `${n} v1\n`);
    const home2 = join(root, "user4");
    const target2 = copyOutOfAppImage(join(without, "moss-core"), { XDG_DATA_HOME: join(home2, "data") }, home2);
    expect(readdirSync(dirname(target2)).sort()).toEqual(["moss-core", "moss-link", "moss-plugin-bun"]);
  });

  test("a changed sidecar is replaced at the next start; an AppImage without a sidecar copies the engine alone", () => {
    const mount = join(root, "mount2", "resources", "daemon");
    mkdirSync(mount, { recursive: true });
    for (const n of ["moss-core", "moss-link", "moss-plugin-bun"]) writeFileSync(join(mount, n), `${n} v1\n`);
    const userHome = join(root, "user2");
    const env = { XDG_DATA_HOME: join(userHome, "data") };
    const target = copyOutOfAppImage(join(mount, "moss-core"), env, userHome);
    writeFileSync(join(mount, "moss-link"), "moss-link v2\n");
    copyOutOfAppImage(join(mount, "moss-core"), env, userHome);
    expect(readFileSync(join(dirname(target), "moss-link"), "utf8")).toBe("moss-link v2\n");
    rmSync(join(mount, "moss-plugin-bun"));
    expect(() => copyOutOfAppImage(join(mount, "moss-core"), env, userHome)).not.toThrow();
  });
});
