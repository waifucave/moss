// The dev copy's side in both apps (`bun run dev:copy`, scripts/dev-copy.ts): MOSS Dev and MOSS Code Dev built from one pushed
// commit and run unpackaged next to the installed apps. The command sets `MOSS_DEV_COPY=1` and the mark (`MOSS_DEV_COPY_MARK`, the
// branch when the ref was one, and the short commit: "lane/x · abc1234"). An app reads them only unpackaged on the dev profile, so a
// packaged build never takes either: it then says what it is in its title and in one plain line at the window's bottom right. Its windows
// draw no island; its background host does, unless the installed MOSS's own runs (the engine goes by the same, packages/core/src/dev-copy.ts).
// No Electron import.
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

/** The dev copy's variable (packages/core/src/dev-copy.ts's `DEV_COPY_ENV`, which a test holds equal). */
export const DEV_COPY_ENV = "MOSS_DEV_COPY";
/** The window mark the dev copy hands its apps. */
export const DEV_COPY_MARK_ENV = "MOSS_DEV_COPY_MARK";

/** What a mark may hold: a branch name and a short commit, joined by " · ". */
const MARK = /^[A-Za-z0-9._/@+-]+( · [A-Za-z0-9._/@+-]+)*$/;
const MARK_MAX = 120;

export interface DevCopy {
  /** "lane/x · abc1234", or "abc1234" for a commit; undefined when the command gave none or one that isn't a mark. */
  mark?: string;
}

/** This run as the dev copy, or undefined: unpackaged, on the dev profile, with `MOSS_DEV_COPY=1`. */
export function devCopyOf(env: Record<string, string | undefined>, o: { packaged: boolean; profile: "dist" | "dev" }): DevCopy | undefined {
  if (o.packaged || o.profile !== "dev" || env[DEV_COPY_ENV] !== "1") return undefined;
  const mark = env[DEV_COPY_MARK_ENV];
  return mark !== undefined && mark.length <= MARK_MAX && MARK.test(mark) ? { mark } : {};
}

/** Whether the installed MOSS's background host runs (macOS): it draws an island and a pill of its own, so the dev copy keeps its own two away. Read only: the
 *  pid its host wrote under `~/.moss`, whether that process runs, and that its program is the installed host's. Its lock is never tried and nothing of it is
 *  touched. Nothing waits for it: `ps` is asked once for each pid. */
export async function lookForInstalledHost(o: { userHome?: string; image?: (pid: number) => Promise<string | undefined>; alive?: (pid: number) => boolean } = {}): Promise<boolean> {
  try {
    const pid = Number((await readFile(join(o.userHome ?? homedir(), ".moss", "run", "host.lock"), "utf8")).trim().split(/\s+/)[0]);
    if (!Number.isInteger(pid) || pid <= 1) return false;
    if (o.alive === undefined) process.kill(pid, 0); // (throws when nothing runs under it)
    else if (!o.alive(pid)) return false;
    if (installedSeen?.pid !== pid || o.image !== undefined) installedSeen = { pid, host: /\/MOSS Host\.app\/Contents\/MacOS\/[^/]+$/.test((await (o.image ?? imageOf)(pid)) ?? "") };
    return installedSeen.host;
  } catch { return false; }
}
let installedSeen: { pid: number; host: boolean } | undefined;
const imageOf = (pid: number): Promise<string> => new Promise((done, no) => { execFile("ps", ["-o", "comm=", "-p", String(pid)], { encoding: "utf8", timeout: 5_000 }, (err, out) => (err === null ? done(out.trim()) : no(err))); });
/** How often the dev copy looks whether the installed MOSS's host came or went. */
export const INSTALLED_HOST_LOOK_MS = 30_000;

/** Looks now and every `INSTALLED_HOST_LOOK_MS`: `heard` the first answer and each other one after it. The returned function ends it. */
export function followInstalledHost(heard: (up: boolean) => void, look: () => Promise<boolean> = lookForInstalledHost, every = INSTALLED_HOST_LOOK_MS): () => void {
  let was: boolean | undefined, over = false;
  const once = (): void => void look().then((up) => { if (over || up === was) return; was = up; heard(up); });
  once();
  const timer = setInterval(once, every);
  timer.unref();
  return () => { over = true; clearInterval(timer); };
}

/** The window's title: "MOSS Code Dev · lane/x · abc1234"; the product name alone without a dev copy's mark. */
export function devCopyTitle(productName: string, devCopy: DevCopy | undefined): string {
  return devCopy?.mark !== undefined ? `${productName} · ${devCopy.mark}` : productName;
}

/** The id of the line's element in the page. */
export const DEV_COPY_LINE_ID = "moss-dev-copy-line";

/** The page script that puts the title in one small plain line at the window's bottom right (the title bar draws no title on
 *  macOS): on top of the page and deaf to the mouse, put once. */
export function devCopyLineScript(text: string): string {
  return `(() => {
    if (document.getElementById(${JSON.stringify(DEV_COPY_LINE_ID)})) return;
    const e = document.createElement("div");
    e.id = ${JSON.stringify(DEV_COPY_LINE_ID)};
    e.textContent = ${JSON.stringify(text)};
    // Reserve a row outside the app, including Code's stage iframe.
    Object.assign(document.body.style, { boxSizing: "border-box", paddingBottom: "22px" });
    Object.assign(e.style, {
      position: "fixed", right: "16px", bottom: "5px", maxWidth: "calc(100% - 32px)",
      font: "11px/14px -apple-system, system-ui, sans-serif", color: "rgb(128 128 128)",
      whiteSpace: "nowrap", overflow: "hidden", pointerEvents: "none", userSelect: "none"
    });
    document.body.appendChild(e);
    const fit = () => {
      e.style.maskImage = e.scrollWidth > e.clientWidth ? "linear-gradient(to right, black calc(100% - 24px), transparent)" : "";
    };
    fit();
    new ResizeObserver(fit).observe(e);
  })()`;
}
