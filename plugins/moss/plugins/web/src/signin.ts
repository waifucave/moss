// WebFetch's way to the person's sign-in: the private point `moss.web.signin`, which only this plugin's tree may fill
// (MOSS's own `moss/sign-in`). Only this plugin calls it, and only after a site refused a video, its page, its captions
// or a post without the person's sign-in. A session, the palette or another plugin can't reach it: a point's handler is called
// by its declarer alone, unlike a command, which anyone may run.
//
// The cookies come back as that one site's Netscape jar; this side writes them to a jar in its own temp folder for the
// one retry and removes it after (`ytdlp.ts`). No line here, and no error it gives, carries a cookie.
import type { HostPluginApi } from "@waifucave/moss-plugin-sdk";
import { classifyHostnameLexically, isDomainBlocked, mergeDomainLists, unfetchableUrlReason, upgradeToHttps } from "@waifucave/clover-web";
import { WeChatSession, cookieHeader, cookiesFor, parseJar, tempFiles } from "@waifucave/clover-web/signin";
import { YUANBAO_HOME, USER_INFO_URL, INVALID_HEADER_VALUE_RE, fail, notAvailableYet, type CookieFetch, type SignInSeam, type SignInWhat, type SiteCookies } from "@waifucave/clover-web/media";

/** The point the sign-in child fills (`moss.json`'s `host.declares`, `private`). */
export const SIGN_IN_POINT = "moss.web.signin";

/** How long the cookie step may take: a Keychain prompt waits for the person. */
export const SIGN_IN_CALL_MS = 4 * 60_000;
/** The largest jar taken back: one site's cookies are a few kilobytes. */
export const SIGN_IN_JAR_MAX = 256 * 1024;
const TEXT_MAX = 1_000;

const hostOf = (url: string): string => {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
};

/** Why the child couldn't be asked, in words with nothing of what it holds: its error's own message only when short. */
function unreachable(url: string, err: unknown): string {
  const code = (err as { code?: unknown } | null)?.code;
  // A session's calls end with its call: a download that ran on past it can't ask (nor say so in the conversation).
  if (code === "closed") return `${hostOf(url)} refused this video without the person's sign-in. This download ran on past its call, so their browser wasn't read: call WebFetch again with the same address to use it.`;
  const why = code === "not_installed" || code === "plugin_stopped" ? "MOSS's sign-in part isn't running" : "MOSS's sign-in part didn't answer";
  return `${hostOf(url)} refused this video without the person's sign-in, and ${why}, so their browser's cookies weren't read.`;
}

/** The host's fetch for a request that carries the person's cookies (a post reader's one retry): the same guard every
 *  address passes — https upgrade, the unfetchable list, the blocked domains (the shipped list plus the person's) —
 *  checked before any request, then the fetch as given (the plugin's declared-host fetch, which sends the Cookie
 *  header it is given; the engine's public fetch still drops it and is never used here). A refusal names only the
 *  host, never a header value. */
export function guardedCookieFetch(
  fetchFn: (url: string, init?: RequestInit) => Promise<Response>,
  blocked: () => readonly string[],
): CookieFetch {
  return async (url, init) => {
    let u: URL;
    try {
      u = upgradeToHttps(new URL(url));
    } catch {
      throw new Error("the address for the request with the person's cookies isn't a web address");
    }
    const why = unfetchableUrlReason(u);
    if (why !== undefined) throw new Error(`the address for the request with the person's cookies can't be fetched: ${why}`);
    // A literal private address (127.0.0.1 and kin) passes the lexical unfetchable list; the classifier refuses it here.
    const verdict = classifyHostnameLexically(u.hostname);
    if (verdict !== undefined && !verdict.public) throw new Error(`the address for the request with the person's cookies can't be fetched: ${verdict.reason}`);
    if (isDomainBlocked(u.hostname, mergeDomainLists(blocked()))) {
      throw new Error(`${u.hostname} is on the list of domains MOSS never fetches`);
    }
    return fetchFn(u.toString(), init);
  };
}

/** The sign-in seam over the point: `cookies` and `signIn` ask the first entry that fills it, naming what is fetched
 *  (`what`: video, post, page or captions) in the first line the person is told. `cookieFetch`, when the host hands one, rides
 *  on the seam for a post reader's retry. */
export function pointSignIn(points: Pick<HostPluginApi["points"], "entries" | "call">, cookieFetch?: CookieFetch): SignInSeam {
  const entry = async () => (await points.entries(SIGN_IN_POINT))[0];
  const text = (v: unknown): string | undefined => (typeof v === "string" && v.trim() !== "" ? v.slice(0, TEXT_MAX) : undefined);
  const seam: SignInSeam = {
    ...notAvailableYet("MOSS"),
    refusedText: (host) => `${host} needs the person's sign-in for this video, and it couldn't be used.`,
    ...(cookieFetch === undefined ? {} : { cookieFetch }),
    async cookies(url: string, what?: SignInWhat): Promise<SiteCookies> {
      try {
        const e = await entry();
        if (e === undefined) return { kind: "stopped", text: unreachable(url, { code: "not_installed" }) };
        const r = await points.call<{ jar?: unknown; browser?: unknown; text?: unknown }>(SIGN_IN_POINT, { pluginId: e.pluginId, entryId: e.entryId }, "cookies", what === undefined ? { url } : { url, what }, { timeoutMs: SIGN_IN_CALL_MS });
        if (typeof r?.jar === "string" && r.jar.length > 0 && r.jar.length <= SIGN_IN_JAR_MAX) {
          return { kind: "jar", jar: r.jar, ...(typeof r.browser === "string" && /^[a-z]{1,16}$/.test(r.browser) ? { browser: r.browser } : {}) };
        }
        return { kind: "stopped", text: text(r?.text) ?? unreachable(url, undefined) };
      } catch (err) {
        return { kind: "stopped", text: unreachable(url, err) };
      }
    },
    async signIn(url: string, browser?: string): Promise<string> {
      try {
        const e = await entry();
        if (e === undefined) return unreachable(url, { code: "not_installed" });
        const r = await points.call<{ text?: unknown }>(SIGN_IN_POINT, { pluginId: e.pluginId, entryId: e.entryId }, "signIn", browser === undefined ? { url } : { url, browser }, { timeoutMs: 60_000 });
        return text(r?.text) ?? unreachable(url, undefined);
      } catch (err) {
        return unreachable(url, err);
      }
    },
  };
  if (cookieFetch !== undefined) seam.wechat = channelsSession(seam, cookieFetch);
  return seam;
}

// Only the private child can read the browser. Give the package a single
// in-memory candidate to validate and renew, with no local browser runner.
function channelsSession(seam: SignInSeam, send: CookieFetch): SignInSeam["wechat"] {
  const fetch: CookieFetch = async (url, init) => {
    try {
      if (new URL(url).origin === new URL(YUANBAO_HOME).origin) return await send(url, { ...init, redirect: "error" });
    } catch {
      // Transport errors can quote request headers.
    }
    throw new Error("Could not reach yuanbao.tencent.com.");
  };
  const nowSec = () => Math.floor(Date.now() / 1000);
  const acquire = async () => {
    const reply = await seam.cookies!(YUANBAO_HOME, "video");
    if (reply.kind === "stopped") return fail("auth_required", "none", reply.text);
    const usable = cookiesFor(parseJar(reply.jar), USER_INFO_URL, nowSec())
      .filter(c => !INVALID_HEADER_VALUE_RE.test(c.value));
    if (usable.length) {
      const session = new WeChatSession({
        fetch, configured: () => cookieHeader(usable), nowSec,
        platform: process.platform, files: tempFiles(), ytDlp: "",
      });
      const result = await session.acquire(false);
      if (result.ok) return { ...result, cred: { ...result.cred, origin: `browser:${reply.browser ?? "default"}` as const } };
    }
    return fail("auth_required", "none", await seam.signIn!(YUANBAO_HOME, reply.browser));
  };
  let pending: ReturnType<typeof acquire> | undefined;
  return {
    readsBrowser: true, fetch, hasConfigured: () => false, forget() {},
    async acquire(allowed) {
      if (!allowed) return fail("auth_required", "none", "WeChat Channels needs a yuanbao.tencent.com sign-in.");
      pending ??= acquire().finally(() => { pending = undefined; });
      return pending;
    },
  };
}
