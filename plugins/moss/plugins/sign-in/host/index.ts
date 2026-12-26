// MOSS's sign-in part (moss/sign-in), the host half: a thin wrapper over the web package's sign-in entry
// (`@waifucave/clover-web/signin`), which holds the browser reads, the jar handling and the lines. MOSS keeps only
// its side: the private point `moss.web.signin` it fills (only WebFetch reaches it, and only after a site refused
// without the person's sign-in), the runner passed as `outside` (programs its manifest names, run as the person
// outside the sandbox), yt-dlp's staged path, its words, and the announcement line into the conversation (without
// it, nothing is read). It has no tools and no commands.
//
// * `cookies({ url, what? })`: says so in the conversation first (a plain line naming what is fetched: video, post,
//   page or a video's captions), then reads the person's browser through MOSS's staged yt-dlp into a jar in this plugin's private temp
//   folder; keeps only that one site's cookies, removes the jar, and answers `{ jar }`, or `{ text }`.
// * `signIn({ url, browser?, what? })`: still refused with those cookies: opens the site's sign-in page in that
//   browser and answers `{ text }`.
//
// This plugin is the only part of MOSS's tree whose programs run outside the sandbox; WebFetch and WebSearch stay the
// tools of a plugin that runs none (the core judges the build's copy by the declaring plugin alone).
import type { HostPluginApi } from "@waifucave/moss-plugin-sdk";
import { openSiteSignIn, readSiteCookies, sweepJars, tempFiles, noteText as packageNoteText, type Announce, type Browser, type Files, type SignInMachine } from "@waifucave/clover-web/signin";
import type { SignInWhat } from "@waifucave/clover-web/media";

export { sweepJars, tempFiles };

/** MOSS's words in the sign-in entry's lines. */
const WORDS = { app: "MOSS", tool: "WebFetch" } as const;

/** What a handler uses of its context (`HandlerContext` in the plugin SDK). */
export interface SignInContext {
  readonly session?: string;
  readonly api: { readonly outside?: Pick<NonNullable<HostPluginApi["outside"]>, "run">; readonly conversation?: Pick<NonNullable<HostPluginApi["conversation"]>, "note"> };
}

/** Test seams: the platform, the clock, the temp folder. The runner and yt-dlp's path come from the call and the manifest. */
export interface Machine {
  platform: NodeJS.Platform;
  nowSec(): number;
  files: Files;
}

let machine: Machine = { platform: process.platform, nowSec: () => Math.floor(Date.now() / 1000), files: tempFiles() };
export function setMachineForTest(m: Machine | undefined): void {
  machine = m ?? { platform: process.platform, nowSec: () => Math.floor(Date.now() / 1000), files: tempFiles() };
}

export async function start(): Promise<void> {
  sweepJars();
}

/** yt-dlp's path from the tree's top folder, per platform (the manifest names it `staged:<this>`; moss/web's
 *  `ytDlpStaged` is the same and a row holds them together). */
export function ytDlpProgram(platform: NodeJS.Platform): string {
  return `staged:${platform === 'darwin' ? 'bin/yt-dlp/yt-dlp_macos' : `bin/yt-dlp/yt-dlp${platform === 'win32' ? '.exe' : ''}`}`;
}

/** The line the conversation gets first, before anything runs outside the sandbox (it can't name the browser yet). */
export function noteText(site: string, what: SignInWhat = 'video'): string {
  return packageNoteText(site, WORDS, what);
}

function outsideOf(ctx: SignInContext): SignInMachine["outside"] {
  const run = ctx.api.outside?.run;
  return run === undefined ? undefined : (program, args, opts) => run(program, args, opts);
}

function signInMachine(ctx: SignInContext): SignInMachine {
  return {
    platform: machine.platform,
    outside: outsideOf(ctx),
    files: machine.files,
    nowSec: machine.nowSec,
    ytDlp: ytDlpProgram(machine.platform),
    words: WORDS,
  };
}

/** The announcement into the session's conversation, or undefined when there is no conversation to say it in
 *  (the package then reads nothing and answers with its ran-past line). */
function announceOf(ctx: SignInContext): Announce | undefined {
  const note = ctx.api.conversation?.note;
  if (ctx.session === undefined || note === undefined) return undefined;
  const session = ctx.session;
  return async (text) => { await note(session, { label: "Sign-in", text }); };
}

const whatOfArg = (v: unknown): SignInWhat | undefined => (v === "video" || v === "post" || v === "page" || v === "captions" ? v : undefined);

export async function cookies(args: unknown, ctx: SignInContext): Promise<{ jar: string; browser: Browser } | { text: string }> {
  const a = (args ?? {}) as { url?: unknown; what?: unknown };
  return readSiteCookies(a.url, signInMachine(ctx), announceOf(ctx), whatOfArg(a.what));
}

export async function signIn(args: unknown, ctx: SignInContext): Promise<{ text: string }> {
  const a = (args ?? {}) as { url?: unknown; browser?: unknown; what?: unknown };
  return openSiteSignIn(a.url, a.browser, signInMachine(ctx), whatOfArg(a.what));
}
