// The binaries MOSS ships beside its core, and the code identities they are signed under: one source, shared by the
// core's runtime checks (`registry/plugin-run.ts`'s `pluginBun`) and lane M's packaging and signing (#244), so the
// requirement the core checks and the signature the release makes can't drift apart.
import { WINFSP_PIN } from "./mount/winfsp-pin"; // a file of constants that imports nothing itself
/** The Apple developer team MOSS's apps and shipped binaries are signed by (`apple/Winter/project.yml`'s
 *  `DEVELOPMENT_TEAM`). This module imports only the WinFsp pin's constants (a file that imports nothing), so scripts and the guard's checks read it anywhere. */
export const MOSS_TEAM_ID = "37N77U9RSZ";

/** The bundle identifiers of the product's three programs per profile (spec revision 19, §3.1, item 120): MOSS Code
 *  (today's app: `apps/desktop/electron-builder.yml`'s `appId`, and the dev app `bun run dev:app` signs), MOSS, and the
 *  background host (a nested helper with one fixed identifier, the same in both apps). The same table as the protocol's
 *  `PROGRAM_IDENTIFIERS` (a test holds them equal); kept here because this module imports nothing. */
export const MOSS_PROGRAM_IDENTIFIERS = {
  code: { dist: "com.waifucave.moss.code", dev: "com.waifucave.moss.code.dev" },
  moss: { dist: "com.waifucave.moss", dev: "com.waifucave.moss.dev" },
  host: { dist: "com.waifucave.moss.host", dev: "com.waifucave.moss.host.dev" },
} as const;
export type MossProgramName = keyof typeof MOSS_PROGRAM_IDENTIFIERS;

/** MOSS Code's bundle identifier per profile (the packaged app and the dev app). */
export const MOSS_APP_IDENTIFIER = MOSS_PROGRAM_IDENTIFIERS.code;

/** A Developer ID Application leaf: Apple's Developer ID intermediate (OID 1.2.840.113635.100.6.2.6) under the anchor,
 *  and the leaf's Developer ID Application extension (1.2.840.113635.100.6.1.13). An Apple Development certificate of
 *  the same team has neither. */
export const DEVELOPER_ID_CLAUSES = "certificate 1[field.1.2.840.113635.100.6.2.6] and certificate leaf[field.1.2.840.113635.100.6.1.13]";

/** The code requirement the process on the other end of an `app` connection must satisfy on macOS to be `program` (the
 *  caller check, `platform/peer-signature.ts`; MOSS Code by default): that program's identifier for the profile, Apple's
 *  chain, MOSS's team, and for dist a Developer ID leaf (`developerId`, on by default for dist). Dev keeps Apple's chain
 *  and the team, which an Apple Development identity of the team meets. Unsigned, ad hoc or another team's code never
 *  passes. */
export function appRequirement(profile: "dist" | "dev", team: string = MOSS_TEAM_ID, developerId: boolean = profile === "dist", program: MossProgramName = "code"): string {
  if (!/^[A-Z0-9]{10}$/.test(team)) throw new Error(`not a team identifier: ${team}`);
  return `identifier "${MOSS_PROGRAM_IDENTIFIERS[program][profile]}" and anchor apple generic${developerId ? ` and ${DEVELOPER_ID_CLAUSES}` : ""} and certificate leaf[subject.OU] = "${team}"`;
}

/** The Bun plugin code runs on (#234's check 5, K1): its own binary, never the core's, so no Keychain item's access
 *  list (which names `moss-core` alone) lets plugin code in. */
export const PLUGIN_BUN_FILE = "moss-plugin-bun";
export const PLUGIN_BUN_IDENTIFIER = { dist: "com.waifucave.moss.core.plugin-bun", dev: "com.waifucave.moss.core.plugin-bun.dev" } as const;

/** The process holder (lane A's seam, lane M's startup check), beside the core. */
export const PROCESS_HOLDER_FILE = "moss-process-holder";
export const PROCESS_HOLDER_IDENTIFIER = { dist: "com.waifucave.moss.core.process-holder", dev: "com.waifucave.moss.core.process-holder.dev" } as const;

/** The link sidecar (native/link), beside the core: the engine hands it the device key and starts it itself. Signed under its
 *  own identifier by the release build (`scripts/release/lib.ts`'s `RESOURCE_BINARIES`, which a test holds to this). */
export const LINK_FILE = "moss-link";
export const LINK_IDENTIFIER = { dist: "com.waifucave.moss.core.link", dev: "com.waifucave.moss.core.link.dev" } as const;

/** The cross-computer mount helper on macOS (native/mount/macos, lane FS): beside the core, the engine starts it for a
 *  session's live folder of another computer (`mount/helper-starter.ts`). Signed under its own identifier by the release
 *  build (`RESOURCE_BINARIES`). On Linux the launcher is the installed package's own root-owned copy, never one beside a
 *  copied engine, so it is not a Linux sidecar here. */
export const MOUNT_FILE = "moss-mount";
export const MOUNT_IDENTIFIER = { dist: "com.waifucave.moss.core.mount", dev: "com.waifucave.moss.core.mount.dev" } as const;

/** The screen helper's app on macOS (native/screen/macos: the Swift helper `moss-screen`, wrapped as an app by `scripts/bundled-binaries.ts`):
 *  a folder beside the core, `<engine's real folder>/MOSS Screen.app/Contents/MacOS/moss-screen`, which the engine starts through its spawn
 *  trampoline (`screen/binary.ts`'s `SCREEN_APP_NAME`, which a test holds to this name). The one place the two macOS screen grants live. The same
 *  folder name in both profiles; the app is signed as a bundle under this identifier by the release build (`RESOURCE_BINARIES`).
 *  On Linux (native/screen/linux, the X11 helper) it is a plain file beside the core, `<engine's real folder>/moss-screen`; on Windows (native/screen/windows) `moss-screen.exe` beside the core. */
export const SCREEN_APP_FILE = "MOSS Screen.app";
/** The Linux helper's file name (a plain file beside the core). */
export const SCREEN_LINUX_FILE = "moss-screen";
/** The Windows helper's file name (a plain file beside the core; `screen/binary.ts`'s `screenBinaryName`, which a test holds to this). */
export const SCREEN_WIN_FILE = "moss-screen.exe";
/** The permission window's program inside that app (macOS): not MOSS Screen itself, so that macOS never asks to quit it when MOSS Screen's permissions change. */
export const GUIDE_FILE = "Contents/Helpers/moss-guide";
export const GUIDE_IDENTIFIER = { dist: "com.waifucave.moss.guide", dev: "com.waifucave.moss.guide.dev" } as const;
export const SCREEN_IDENTIFIER = { dist: "com.waifucave.moss.screen", dev: "com.waifucave.moss.screen.dev" } as const;

/** The terminal's pseudo-console helper on Windows (native/conpty), beside the core: the engine starts the terminal panel's
 *  shell through it (`tree/conpty.ts`). Windows only; the identifier is the set's shape, no macOS build carries it. */
export const CONPTY_FILE = "moss-conpty";
export const CONPTY_IDENTIFIER = { dist: "com.waifucave.moss.core.conpty", dev: "com.waifucave.moss.core.conpty.dev" } as const;

/** The Windows sandbox's launcher beside the core (`fence/windows-launcher.ts`'s `srtWinPath` looks for it there; the first-run setup copies
 *  it, and WinFsp's installer, from beside the running engine to the protected folder). Windows only; no signature of ours is checked on it
 *  (its own pin is: `launcherProblem`), so the identifier is the set's shape. */
export const SRT_WIN_FILE = "srt-win";
export const SRT_WIN_IDENTIFIER = { dist: "com.waifucave.moss.core.srt-win", dev: "com.waifucave.moss.core.srt-win.dev" } as const;
/** WinFsp's installer as the Windows packages carry it (`mount/winfsp-pin.ts`'s one pinned file), beside the core; the first-run setup
 *  copies it to the protected folder. Not our signature to check: the identifier is the set's shape. */
export const WINFSP_IDENTIFIER = { dist: "com.waifucave.moss.core.winfsp", dev: "com.waifucave.moss.core.winfsp.dev" } as const;

/** One entry of the set beside the engine: a file, or (`folder`, macOS's only) a signed app bundle placed as a folder. */
export interface SidecarSpec { file: string; identifier: { readonly dist: string; readonly dev: string }; optional?: true; folder?: true }

/** The files a MOSS app bundle ships in its `daemon/` folder besides `moss-core`, each with the identifier it is signed
 *  under (dist, dev): the set the engine copy places beside the engine (`update/engine-copy.ts`) and the set
 *  `scripts/try/verify.sh` holds a build's `Resources/daemon/` to. The process holder is macOS's alone, the terminal's
 *  pseudo-console helper Windows'. `.exe` names on Windows. A file that is in the bundle and not here is a file the copy would not place: the verify check says so. */
export function engineSidecars(platform: NodeJS.Platform = process.platform): SidecarSpec[] {
  const exe = platform === "win32" ? ".exe" : "";
  return [
    { file: `${PLUGIN_BUN_FILE}${exe}`, identifier: PLUGIN_BUN_IDENTIFIER },
    { file: `${LINK_FILE}${exe}`, identifier: LINK_IDENTIFIER },
    ...(platform === "darwin" ? [{ file: PROCESS_HOLDER_FILE, identifier: PROCESS_HOLDER_IDENTIFIER }] : []),
    // OPTIONAL for a copy (a dev build or a quick install has none: that Mac has no live folders of other computers, and
    // the engine says so); a release build can't be made without it (scripts/release/build.ts).
    ...(platform === "darwin" ? [{ file: MOUNT_FILE, identifier: MOUNT_IDENTIFIER, optional: true as const }] : []),
    // OPTIONAL, and a FOLDER (a signed app placed as one, swapped with the set): a dev build or a quick install may carry none, and the screen calls
    // then say the helper is unavailable; a release build can't be made without it (scripts/release/build.ts).
    ...(platform === "darwin" ? [{ file: SCREEN_APP_FILE, identifier: SCREEN_IDENTIFIER, optional: true as const, folder: true as const }] : []),
    // OPTIONAL, a plain file (Linux x64 packages carry it; an arm64 package or a quick install may not): the screen calls say the helper is
    // unavailable without it.
    ...(platform === "linux" ? [{ file: SCREEN_LINUX_FILE, identifier: SCREEN_IDENTIFIER, optional: true as const }] : []),
    // OPTIONAL: carried when the bundle has it, never a reason to refuse one without it (a bundle built before it existed, a
    // quick install, a dev build). The terminal runs its shell on pipes without it.
    ...(platform === "win32" ? [{ file: `${CONPTY_FILE}.exe`, identifier: CONPTY_IDENTIFIER, optional: true as const }] : []),
    // OPTIONAL, a plain file (native/screen/windows; the Windows release carries it, publisher-signed): the screen calls say the helper is
    // unavailable without it.
    ...(platform === "win32" ? [{ file: SCREEN_WIN_FILE, identifier: SCREEN_IDENTIFIER, optional: true as const }] : []),
    // OPTIONAL, and all looked for BESIDE THE RUNNING ENGINE, which on a real install is the home's copy (`<home>/bin/daemon/`): the
    // sandbox's launcher (`srtWinPath`, the first-run setup), the mount helper (`windowsHelperPath`) and WinFsp's installer (the
    // first-run setup copies it on). The Windows release carries all three; a dev or quick build lacks them and is still a whole engine.
    ...(platform === "win32"
      ? [
          { file: `${SRT_WIN_FILE}.exe`, identifier: SRT_WIN_IDENTIFIER, optional: true as const },
          { file: `${MOUNT_FILE}.exe`, identifier: MOUNT_IDENTIFIER, optional: true as const },
          { file: WINFSP_PIN.file, identifier: WINFSP_IDENTIFIER, optional: true as const },
        ]
      : []),
  ];
}

/** Whether `file` is a sidecar an engine copy carries when present and does without when absent (`engineSidecars`' `optional`). */
export function isOptionalSidecar(file: string, platform: NodeJS.Platform = process.platform): boolean {
  return engineSidecars(platform).some((s) => s.file === file && s.optional === true);
}

/** The designated requirement a shipped plugin Bun must satisfy on macOS: Apple's anchor, MOSS's team, its own
 *  identifier. Nothing but a binary MOSS's team signed under that identifier passes it. */
export function pluginBunRequirement(team: string = MOSS_TEAM_ID): string {
  if (!/^[A-Z0-9]{10}$/.test(team)) throw new Error(`not a team identifier: ${team}`);
  return `anchor apple generic and identifier "${PLUGIN_BUN_IDENTIFIER.dist}" and certificate leaf[subject.OU] = "${team}"`;
}
