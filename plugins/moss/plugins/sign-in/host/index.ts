// MOSS's sign-in part for video sites (moss/sign-in), the host half. It has no tools and no commands: it fills one
// private point that moss/web declares (`moss.web.signin`), so only WebFetch reaches it, and only after a video site
// refused a download without the person's sign-in (never before: web's `ytdlp.ts` asks it from the refusal alone).
//
// * `cookies({ url })`: says so in the conversation first (a plain line), then reads the person's browser through
//   MOSS's own staged yt-dlp, run as the person outside the sandbox (`host.outside.programs`, `staged:`), into a jar in
//   this plugin's private temp folder; keeps only that one site's cookies, removes the jar, and answers `{ jar }` with
//   them, or `{ text }`, a plain line. yt-dlp's own output is never handed on. Which browser: the default when yt-dlp
//   reads it and it isn't Safari; otherwise Firefox (no Keychain), then the first Chrome-family browser that is there.
//   At most one read may ask for the Keychain.
//   A browser MOSS reads that has no sign-in for the site gets the site's own sign-in page opened in it instead, and the
//   answer says to call WebFetch again once they have signed in.
// * `signIn({ url, browser })`: still refused with those cookies: opens the site's sign-in page in that browser (the
//   default when it is the default) and answers `{ text }`: sign in there, then call WebFetch again.
//
// This plugin is the only part of MOSS's tree whose programs run outside the sandbox; WebFetch and WebSearch stay the
// tools of a plugin that runs none (the core judges the build's copy by the declaring plugin alone).
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HostPluginApi } from "@waifucave/moss-plugin-sdk";
import { browserLabel, browserOrder, CHROMIUM, defaultBrowser, exportCookies, openInBrowser, READ_BROWSERS, type Browser, type Files, type Outside } from "../src/browsers";
import { refusedSite, siteHost } from "../src/sites";

/** What a handler uses of its context (`HandlerContext` in the plugin SDK). */
export interface SignInContext {
  readonly session?: string;
  readonly api: { readonly outside?: Pick<NonNullable<HostPluginApi["outside"]>, "run">; readonly conversation?: Pick<NonNullable<HostPluginApi["conversation"]>, "note"> };
}

/** Test seams: the platform, the clock, the temp folder. */
export interface Machine {
  platform: NodeJS.Platform;
  nowSec(): number;
  files: Files;
}

const JAR_PREFIX = "jar-";

/** This plugin's temp folder (the engine's per-plugin TMPDIR). */
export function tempFiles(root: string = tmpdir()): Files {
  return {
    privateDir: () => mkdtempSync(join(root, JAR_PREFIX)),
    read: (path) => {
      try {
        return readFileSync(path, "utf8");
      } catch {
        return undefined;
      }
    },
    remove: (dir) => rmSync(dir, { recursive: true, force: true }),
  };
}

let machine: Machine = { platform: process.platform, nowSec: () => Math.floor(Date.now() / 1000), files: tempFiles() };
export function setMachineForTest(m: Machine | undefined): void {
  machine = m ?? { platform: process.platform, nowSec: () => Math.floor(Date.now() / 1000), files: tempFiles() };
}

/** A jar a host half before this one left behind (it stopped mid-read): removed before anything runs. */
export function sweepJars(root: string = tmpdir()): void {
  let names: string[];
  try {
    names = readdirSync(root);
  } catch {
    return;
  }
  for (const n of names) if (n.startsWith(JAR_PREFIX)) rmSync(join(root, n), { recursive: true, force: true });
}

export async function start(): Promise<void> {
  sweepJars();
}

const httpsUrl = (v: unknown): URL | undefined => {
  if (typeof v !== "string") return undefined;
  try {
    const u = new URL(v);
    return u.protocol === "https:" || u.protocol === "http:" ? u : undefined;
  } catch {
    return undefined;
  }
};

function outsideOf(ctx: SignInContext): Outside | undefined {
  const run = ctx.api.outside?.run;
  return run === undefined ? undefined : (program, args, opts) => run(program, args, opts);
}

/** The line the conversation gets before any browser is read. */
export function noteText(site: string, platform: NodeJS.Platform, order: readonly Browser[]): string {
  const chromium = order.find((b) => CHROMIUM.includes(b));
  const ask = platform === "darwin" && chromium !== undefined ? ` If ${browserLabel(chromium)} is the one read, your Mac may ask once to let MOSS read its cookies.` : "";
  return `${site} refused this video without your sign-in, so MOSS is reading ${site}'s cookies from your browser for this one download. Only that site's cookies are used, and they aren't kept.${ask}`;
}

/** Opens the site's sign-in page (in `browser` when it is one MOSS reads and not the default, on a Mac) and says so:
 *  `why` opens the answer. */
async function openSignIn(url: string, ctx: SignInContext, why: string, browser: Browser | undefined, isDefault: boolean): Promise<{ text: string }> {
  const s = refusedSite(url);
  const outside = outsideOf(ctx);
  const opened = outside !== undefined && (await openInBrowser(s.signInUrl, machine.platform, outside, isDefault ? undefined : browser));
  const where = browser === undefined ? "their browser" : browserLabel(browser);
  const inIt = !isDefault && browser !== undefined && machine.platform !== "darwin" ? ` (sign in with ${where}, the browser MOSS reads; their default browser may have opened it)` : "";
  return {
    text: opened
      ? `${why} MOSS opened ${s.platform}'s sign-in page (${s.signInUrl}) in ${where}${inIt}: ask them to sign in there, then call WebFetch again with the same address.`
      : `${why} Ask them to sign in to ${s.platform} in ${where} (${s.signInUrl}), then call WebFetch again with the same address.`,
  };
}

/** Whether `b` is the person's default browser. */
const isDefaultOf = (def: Browser | "safari" | undefined, b: Browser | undefined): boolean => b === undefined || def === b;

export async function cookies(args: unknown, ctx: SignInContext): Promise<{ jar: string; browser: Browser } | { text: string }> {
  const u = httpsUrl((args as { url?: unknown } | null)?.url);
  if (u === undefined) return { text: "MOSS's sign-in part was asked about an address it can't read." };
  const site = siteHost(u.toString());
  const outside = outsideOf(ctx);
  if (outside === undefined) return { text: `MOSS can't read the person's browser here, so ${site} couldn't be given their sign-in.` };
  const def = await defaultBrowser(machine.platform, outside);
  const order = browserOrder(def);
  // A plain line in the conversation comes first, before any browser is read; with no conversation to say it in (the
  // download ran on past its call), nothing is read.
  const note = ctx.api.conversation?.note;
  if (ctx.session === undefined || note === undefined) return { text: ranPast(site) };
  try {
    await note(ctx.session, { label: "Sign-in", text: noteText(site, machine.platform, order) });
  } catch {
    return { text: `${site} needs the person's sign-in for this video, and MOSS couldn't say so in the conversation first, so their browser wasn't read.` };
  }
  const got = await exportCookies(u.toString(), { platform: machine.platform, outside, files: machine.files, nowSec: machine.nowSec(), order });
  if (got.kind === "jar") return { jar: got.jar, browser: got.browser };
  if (got.kind === "failed") return { text: got.text };
  if (got.browser === undefined) {
    const safari = def === "safari" ? " Their default browser is Safari, whose cookies MOSS doesn't read;" : "";
    return { text: `${site} needs the person's sign-in for this video.${safari} MOSS found no browser here it reads (Firefox, Chrome, Brave, Edge, Chromium, Vivaldi, Opera or Whale): once they sign in to ${site} in one of them, call WebFetch again with the same address.` };
  }
  // Not signed in there: the sign-in page, in the browser MOSS read.
  return openSignIn(u.toString(), ctx, `${site} needs the person's sign-in for this video, and ${browserLabel(got.browser)} has none for it.`, got.browser, isDefaultOf(def, got.browser));
}

/** The answer when the download had run on past its call (a session's API ends with its call). */
export const ranPast = (site: string): string =>
  `${site} needs the person's sign-in for this video. This download ran on past its call, so MOSS couldn't say so in the conversation first and didn't read their browser: call WebFetch again with the same address to use it.`;

export async function signIn(args: unknown, ctx: SignInContext): Promise<{ text: string }> {
  const a = (args ?? {}) as { url?: unknown; browser?: unknown };
  const u = httpsUrl(a.url);
  if (u === undefined) return { text: "MOSS's sign-in part was asked about an address it can't read." };
  const browser = typeof a.browser === "string" && (READ_BROWSERS as readonly string[]).includes(a.browser) ? (a.browser as Browser) : undefined;
  const outside = outsideOf(ctx);
  const def = outside === undefined ? undefined : await defaultBrowser(machine.platform, outside);
  return openSignIn(u.toString(), ctx, `${refusedSite(u.toString()).host} still refused this video with the person's cookies.`, browser, isDefaultOf(def, browser));
}
