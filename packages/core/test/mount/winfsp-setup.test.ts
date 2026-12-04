// WinFsp's install by `sandbox setup` (mount/winfsp-setup.ts): the version read, the order of the checks, and what each
// outcome says. The live install runs on a Windows runner (native/mount/ci/windows/session0.ps1).
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ensureWinFsp, olderThan, WINFSP_CREDIT, WINFSP_PIN, WINFSP_REPOSITORY, winfspSetupLine, winfspStatus, winfspVersionOf } from "../../src/mount/winfsp-setup";

const MSI = new TextEncoder().encode("a stand-in for WinFsp's installer");
const PIN = { version: "2.2.26323", file: "winfsp-2.2.26323.msi", sha256: createHash("sha256").update(MSI).digest("hex") };

const REG = [
  "HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\{1111}",
  "    DisplayName    REG_SZ    Some Other Thing",
  "    DisplayVersion    REG_SZ    9.9.9",
  "",
  "HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\{2222}",
  "    DisplayName    REG_SZ    WinFsp 2025",
  "    DisplayVersion    REG_SZ    2.1.25156",
  "    Publisher    REG_SZ    Navimatics LLC",
  "",
].join("\r\n");

function fake(o: { present: boolean[]; reg?: string; msiCode?: number; bytes?: Uint8Array; msiThere?: boolean }) {
  const calls: string[][] = [];
  let i = 0;
  const deps = {
    dir: "C:\\Program Files\\MOSS Sandbox\\S-1-5-21-1",
    pin: PIN,
    installed: () => o.present[Math.min(i++, o.present.length - 1)]!,
    exists: () => o.msiThere ?? true,
    readFile: () => o.bytes ?? MSI,
    run: async (argv: readonly string[]) => {
      calls.push([...argv]);
      if (argv[0] === "reg") return { code: o.reg === undefined ? 1 : 0, out: o.reg ?? "" };
      return { code: o.msiCode ?? 0, out: "" };
    },
  };
  return { deps, calls };
}

describe("WinFsp's install by sandbox setup", () => {
  test("the version WinFsp's uninstall entry records is read; other entries are not taken for it", () => {
    expect(winfspVersionOf(REG)).toBe("2.1.25156");
    expect(winfspVersionOf(REG.replace("WinFsp 2025", "WinFspish"))).toBeUndefined();
    expect(winfspVersionOf("")).toBeUndefined();
  });

  test("versions compare part by part, as numbers", () => {
    expect(olderThan("2.1.25156", "2.2.26323")).toBe(true);
    expect(olderThan("2.2.26323", "2.2.26323")).toBe(false);
    expect(olderThan("2.10.1", "2.2.26323")).toBe(false);
    expect(olderThan("2.2", "2.2.1")).toBe(true);
  });

  test("absent: the pinned installer beside moss-core is checked and installed quietly", async () => {
    const { deps, calls } = fake({ present: [false, true] });
    const r = await ensureWinFsp(deps);
    expect(r).toEqual({ kind: "installed", version: PIN.version, restart: false });
    expect(calls).toEqual([["msiexec", "/i", `${deps.dir}\\${PIN.file}`, "/qn", "/norestart"]]);
    expect(winfspSetupLine(r)).toContain(WINFSP_CREDIT);
  });

  test("an older WinFsp is replaced by the pinned one; Windows asking for a restart still counts as installed", async () => {
    const { deps, calls } = fake({ present: [true, true], reg: REG, msiCode: 3010 });
    expect(await ensureWinFsp(deps)).toEqual({ kind: "installed", version: PIN.version, restart: true });
    expect(calls.filter((c) => c[0] === "msiexec").length).toBe(1);
  });

  test("the same or a newer WinFsp, or one whose version can't be read, is left as it is", async () => {
    for (const [reg, version] of [[REG.replace("2.1.25156", "2.2.26323"), "2.2.26323"], [REG.replace("2.1.25156", "2.3.1"), "2.3.1"], [undefined, undefined]] as const) {
      const { deps, calls } = fake({ present: [true], ...(reg !== undefined ? { reg } : {}) });
      expect(await ensureWinFsp(deps)).toEqual({ kind: "kept", version });
      expect(calls.some((c) => c[0] === "msiexec")).toBe(false);
    }
  });

  test("an installer that isn't the pinned one, or none, is never run; setup goes on with the sentence", async () => {
    const other = fake({ present: [false], bytes: new TextEncoder().encode("changed") });
    const r = await ensureWinFsp(other.deps);
    expect(r.kind).toBe("not-installed");
    expect(winfspSetupLine(r)).toContain("is not the pinned installer");
    expect(other.calls).toEqual([]);
    const none = fake({ present: [false], msiThere: false });
    expect((await ensureWinFsp(none.deps)).kind).toBe("not-installed");
    expect(none.calls).toEqual([]);
  });

  test("the person saying no at Windows' prompt, or a failed install: not installed, never a failure of setup", async () => {
    for (const code of [1602, 1603]) {
      const r = await ensureWinFsp(fake({ present: [false], msiCode: code }).deps);
      expect(r.kind).toBe("not-installed");
      expect(winfspSetupLine(r)).toContain(`msiexec exited ${code}`);
    }
    const thrown = await ensureWinFsp({ ...fake({ present: [false] }).deps, run: async () => { throw new Error("spawn failed"); } });
    expect(thrown).toEqual({ kind: "not-installed", why: "spawn failed" });
  });

  test("sandbox status: live folders available once WinFsp is there, and what to install when not", () => {
    expect(winfspStatus(() => true)).toEqual({ available: true, line: "Live folders are available: WinFsp is installed" });
    expect(winfspStatus(() => false).line).toContain("install it from https://winfsp.dev");
  });

  test("one pin: the CI rows' copy of WinFsp's version, address and SHA-256 is the product's", () => {
    const lib = readFileSync(join(import.meta.dir, "..", "..", "..", "..", "native", "mount", "ci", "windows", "lib.ps1"), "utf8");
    expect(lib).toContain(`$WinFspVersion = '${WINFSP_PIN.version}'`);
    expect(lib).toContain(`$WinFspUrl = '${WINFSP_PIN.url}'`);
    expect(lib).toContain(`$WinFspSha256 = '${WINFSP_PIN.sha256}'`);
    expect(WINFSP_PIN.url.endsWith(`/${WINFSP_PIN.file}`)).toBe(true);
    expect(WINFSP_REPOSITORY).toBe("https://github.com/winfsp/winfsp");
  });

  test("both apps' Settings show WinFsp's notice and repository in the pinned words", () => {
    const root = join(import.meta.dir, "..", "..", "..", "..");
    for (const f of ["apps/moss/src/window/settings/OpenSourceCard.tsx", "plugins/moss/plugins/settings/client/OpenSource.tsx"]) {
      const text = readFileSync(join(root, ...f.split("/")), "utf8");
      expect(text).toContain(`"${WINFSP_CREDIT}"`);
      expect(text).toContain(`"${WINFSP_REPOSITORY}"`);
    }
  });

  test("the docs page for working across computers credits WinFsp and links its repository", () => {
    const page = readFileSync(join(import.meta.dir, "..", "..", "..", "..", "services", "site", "content", "docs", "computers.md"), "utf8");
    expect(page).toContain(WINFSP_CREDIT);
    expect(page).toContain(`\`${WINFSP_REPOSITORY}\``);
  });
});
