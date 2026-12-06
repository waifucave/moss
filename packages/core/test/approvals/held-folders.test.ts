// The person's held folders, ONE place (lane PW): what the broker's card, ComputerV2's download destinations and the
// deny rules MOSS writes into a coding agent's settings all judge by. Confirms the two "not confirmed" lines of the
// security review: a download's deny-write list and an agent's own deny rules now carry the PATH folders and tool homes.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { heldDenies, personHeldFolders, FIXED_PATH_FOLDERS } from "../../src/approvals/held-folders";
import { planDownload } from "../../src/computer-use/browser/download-paths";
import { writerDenials } from "../../src/agents/sandbox/writers";

const temps: string[] = [];
afterAll(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });

describe.skipIf(process.platform === "win32")("held folders on macOS and Linux", () => {
  const os = process.platform === "darwin" ? "macos" as const : "linux" as const;
  const world = () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "lane-pw-held-")));
    temps.push(home);
    const proj = join(home, "proj");
    const projBin = join(proj, "tools", "bin");
    const jdk = join(home, "jdk");
    for (const d of [projBin, jdk, join(home, "bin")]) mkdirSync(d, { recursive: true });
    return { home, proj, projBin, jdk, env: { PATH: `${projBin}:/usr/bin:${home}:/`, JAVA_HOME: jdk } };
  };

  test("the PATH as given, the fixed folders and the home's own PATH folders always, the tool homes the environment names", () => {
    const w = world();
    const held = personHeldFolders(os, w.home, w.env);
    for (const f of [w.projBin, "/usr/bin", ...FIXED_PATH_FOLDERS, join(w.home, "bin"), join(w.home, ".cargo", "bin")]) expect(held.pathFolders).toContain(f);
    expect(held.toolHomes).toContain(w.jdk);
  });

  test("a deny list never holds a volume's root, the home or a folder above the session's root; a root that IS one stays", () => {
    const w = world();
    const held = personHeldFolders(os, w.home, w.env);
    const denies = heldDenies(held, os, w.home, [w.proj]);
    expect(denies).toContain(w.projBin);
    expect(denies).toContain(w.jdk);
    expect(denies).not.toContain("/");
    expect(denies).not.toContain(w.home);
    expect(heldDenies({ pathFolders: [w.proj, w.home], toolHomes: [] }, os, w.home, [join(w.proj, "sub")])).toEqual([]);
    expect(heldDenies({ pathFolders: [w.proj], toolHomes: [] }, os, w.home, [w.proj])).toEqual([w.proj]);
  });

  test("ComputerV2: a download into a PATH folder or tool home inside the session's folder is refused, by name, in any case on macOS", () => {
    const w = world();
    const held = heldDenies(personHeldFolders(os, w.home, w.env), os, w.home, [w.proj]);
    const roots = { cwd: w.proj, tmpDir: join(w.home, "tmp"), home: join(w.home, ".moss"), denyWrite: [], held };
    expect(() => planDownload("tools/bin/git", "x", roots)).toThrow(/a folder your shells run programs from \(on your PATH\) or a tool's own folder/);
    expect(() => planDownload("src/", "x", roots)).not.toThrow();
    // The working directory the home: `BIN/x` is `~/bin/x` on a case-insensitive disk (the security reviewer's should-fix 6).
    const atHome = { ...roots, cwd: w.home, held: heldDenies(personHeldFolders(os, w.home, w.env), os, w.home, [w.home]) };
    expect(() => planDownload("bin/x", "x", atHome)).toThrow(/run programs from/);
    if (process.platform === "darwin") expect(() => planDownload("BIN/x", "x", atHome)).toThrow(/run programs from/);
    expect(() => planDownload("jdk/x", "x", atHome)).toThrow(/a tool's own folder/);
  });

  test("an agent's own deny rules (writerDenials: Claude Code's settings, Codex's profile) carry the PATH folders and tool homes", () => {
    const w = world();
    const { denyWrite } = writerDenials({ allowWrite: [w.proj], denyWrite: [], denyRead: [] } as never, { root: w.proj, home: w.home, env: w.env });
    expect(denyWrite).toContain(w.projBin);
    expect(denyWrite).toContain(w.jdk);
    expect(denyWrite).not.toContain(w.proj);
  });
});
