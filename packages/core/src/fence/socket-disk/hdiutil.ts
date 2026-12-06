// The real disk calls (macOS `hdiutil`), the only place that makes them. Nothing constructs this when the switch is off (`MOSS_SOCKET_DISK=0`, or a unit-test process; daemon wiring), and the
// rows that use it run only on a GitHub-hosted runner (test/fence/socket-disk.darwin.test.ts refuses anywhere else). Every call runs with a clean environment, a time
// limit and no terminal, and an attach is never given a way to ask the person anything (`-nobrowse`, no `-autoopen`, stdin closed).
import { DiskError, type DiskOps } from "./disks";

const HDIUTIL = "/usr/bin/hdiutil";
const LAUNCHCTL = "/bin/launchctl";
const CALL_MS = 60_000;
/** `hdiutil info` only reads; it gets a shorter limit. */
const INFO_MS = 20_000;

interface Ran { code: number; out: string }

async function run(argv: string[], ms = CALL_MS, keep = 300): Promise<Ran> {
  // Each call is a process group of its own: the signal that stops the engine (a SIGTERM to its whole group, as a launcher or a harness sends) must not end a detach that the stop itself started, or the disk stays attached.
  const p = Bun.spawn(argv, { env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", LANG: "C" }, stdin: "ignore", stdout: "pipe", stderr: "pipe", detached: true });
  const timer = setTimeout(() => p.kill(), ms);
  try {
    const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
    return { code: await p.exited, out: (keep > 300 ? `${out}` : `${out}${err}`.replace(/\s+/g, " ").trim()).slice(0, keep) };
  } finally { clearTimeout(timer); }
}

/** hdiutil's own "try again" words on a loaded machine (a runner gave `Resource temporarily unavailable`). */
const TRANSIENT = /temporarily unavailable|resource busy|try again|timed out|EAGAIN/i;

export function hdiutilOps(): DiskOps {
  return {
    async guiSession() {
      // The person's own session is the `gui/<uid>` domain (platform/login/live.ts picks the same way); with none (an SSH-only login) an attach is not proven.
      return (await run([LAUNCHCTL, "print", `gui/${process.getuid?.() ?? 0}`], 10_000)).code === 0;
    },
    async create(image, sizeMb, volname) {
      const base = image.replace(/\.sparseimage$/, "");
      const r = await run([HDIUTIL, "create", "-quiet", "-size", `${sizeMb}m`, "-type", "SPARSE", "-fs", "HFS+J", "-volname", volname, base]);
      if (r.code !== 0) throw new DiskError(`making the disk image failed (hdiutil ${r.code}: ${r.out})`, TRANSIENT.test(r.out));
    },
    async attach(image, mountPoint) {
      const r = await run([HDIUTIL, "attach", "-nobrowse", "-noautoopen", "-owners", "on", "-mountpoint", mountPoint, image]);
      if (r.code !== 0) throw new DiskError(`attaching the disk failed (hdiutil ${r.code}: ${r.out})`, TRANSIENT.test(r.out));
    },
    async detach(mountPoint, force) {
      const r = await run([HDIUTIL, "detach", ...(force ? ["-force"] : []), mountPoint]);
      if (r.code !== 0) throw new DiskError(`detaching the disk failed (hdiutil ${r.code}: ${r.out})`, TRANSIENT.test(r.out));
    },
    async attached() {
      // The same time limit and clean environment as every other call (the plist is kept as it is, up to 4 MB, and only its stdout).
      const r = await run([HDIUTIL, "info", "-plist"], INFO_MS, 4_000_000);
      if (r.code !== 0) throw new DiskError(`listing the attached disks failed (hdiutil ${r.code})`, TRANSIENT.test(r.out));
      return parseInfo(r.out);
    },
  };
}

/** The image files and mount points in `hdiutil info -plist` (each image's `image-path`, and the `mount-point` of its volume). */
export function parseInfo(plist: string): { image: string; mountPoint: string }[] {
  const out: { image: string; mountPoint: string }[] = [];
  for (const block of plist.split("<key>image-path</key>").slice(1)) {
    const image = /<string>([^<]*)<\/string>/.exec(block)?.[1];
    const mount = /<key>mount-point<\/key>\s*<string>([^<]*)<\/string>/.exec(block)?.[1];
    if (image !== undefined && mount !== undefined) out.push({ image: unxml(image), mountPoint: unxml(mount) });
  }
  return out;
}
const unxml = (s: string): string => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
