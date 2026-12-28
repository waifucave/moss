// The Windows installers' own unpacking (packaging/windows/unpack-and-move.nsh) and the build's check that electron-builder's part is
// still the one it replaces.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { readUnpackPart, unpackPart, unpackPartProblem } from "./windows-unpack";

const ROOT = resolve(import.meta.dir, "..", "..");
const codeOf = (file: string) => readFileSync(join(ROOT, "packaging", "windows", file), "utf8").split("\n").map((l) => l.trim()).filter((l) => l !== "" && !l.startsWith(";"));

test("electron-builder's unpacking part, as both apps have it installed, is the one ours replaces", () => {
  for (const app of ["desktop", "moss"]) expect(unpackPartProblem(readUnpackPart(join(ROOT, "apps", app)))).toBeUndefined();
});

test("a changed or missing part stops the build and says what to do; its comments and indents don't count", () => {
  const theirs = readUnpackPart(join(ROOT, "apps", "desktop"));
  expect(unpackPartProblem(theirs.replace(/^ {2}/gm, "\t").replace("# Retry counter", "# Tries"))).toBeUndefined();
  const changed = unpackPartProblem(theirs.replace("Sleep 1000", "Sleep 2000"))!;
  expect(changed).toContain("another extractUsing7za than packaging/windows/unpack-and-move.nsh replaces");
  expect(changed).toContain("renew UNPACK_PART in scripts/release/windows-unpack.ts");
  expect(unpackPartProblem(theirs.replace(/extractUsing7za/g, "extractWith7z"))).toContain("has no extractUsing7za any more");
});

test("both installers use ours before the program is unpacked, and the compiler stops when it wasn't used", () => {
  for (const file of ["installer.nsh", "installer-moss.nsh"]) {
    const code = codeOf(file);
    const hook = code.slice(code.indexOf("!macro customCheckAppRunning"));
    expect(hook).toContain('!include "${MOSS_NSH_DIR}\\unpack-and-move.nsh"');
    expect(code).toContain("!ifndef MOSS_UNPACKS_BESIDE");
    // The checks start the 64-bit PowerShell where there is one.
    expect(hook).toContain('StrCpy $PowerShellPath "$WINDIR\\Sysnative\\WindowsPowerShell\\v1.0\\powershell.exe"');
    expect(code.join("\n")).not.toContain("$SYSDIR\\WindowsPowerShell");
  }
});

test("only MOSS restores the host files at the common end of extraction, before registration", () => {
  const unpack = codeOf("unpack-and-move.nsh");
  expect(unpack.slice(unpack.indexOf("DoneExtract7za:"))).toContain("!insertmacro mossHostFiles");
  expect(codeOf("installer.nsh")).not.toContain("!macro mossHostFiles");
  const moss = codeOf("installer-moss.nsh");
  expect(moss).toContain("!macro mossHostFiles");
  expect(moss).toContain('!include "${PROJECT_DIR}\\out\\host-copies.nsh"');
  expect(moss).toContain("!ifndef MOSS_HOST_FILES_HANDLED");
  expect(moss).not.toContain("!macro customFiles_x64");
});

test("ours moves, and keeps electron-builder's own copying for what can't be moved", () => {
  const ours = codeOf("unpack-and-move.nsh");
  expect(ours[0]).toBe("!macroundef extractUsing7za");
  expect(ours).toContain('Rename "$mossUnpack\\$mossName" "$OUTDIR\\$mossName"');
  const theirs = unpackPart(readUnpackPart(join(ROOT, "apps", "desktop")))!;
  const from = theirs.indexOf("LoopExtract7za:"), ownPart = theirs.slice(from, theirs.indexOf("!macroend"));
  const mine = ours.slice(ours.indexOf("LoopExtract7za:"));
  for (const line of ownPart) expect(mine).toContain(line.replace("$PLUGINSDIR\\7z-out", "$mossUnpack"));
});
