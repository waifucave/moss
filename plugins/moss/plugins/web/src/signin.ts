// WebFetch's way to the person's sign-in: the private point `moss.web.signin`, which only this plugin's tree may fill
// (MOSS's own `moss/sign-in`). Only this plugin calls it, and only from a download that a site refused without the
// person's sign-in (`ytdlp.ts`). A session, the palette or another plugin can't reach it: a point's handler is called
// by its declarer alone, unlike a command, which anyone may run.
//
// The cookies come back as that one site's Netscape jar; this side writes them to a jar in its own temp folder for the
// one retry and removes it after (`ytdlp.ts`). No line here, and no error it gives, carries a cookie.
import type { HostPluginApi } from "@waifucave/moss-plugin-sdk";
import { NOT_AVAILABLE_YET, type SignInSeam, type SiteCookies } from "./extract/seam";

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
  const why = code === "not_installed" || code === "plugin_stopped" ? "MOSS's sign-in part isn't running" : "MOSS's sign-in part didn't answer";
  return `${hostOf(url)} needs the person's sign-in for this video, and ${why}, so their browser's cookies weren't read.`;
}

/** The sign-in seam over the point: `cookies` and `signIn` ask the first entry that fills it. */
export function pointSignIn(points: Pick<HostPluginApi["points"], "entries" | "call">): SignInSeam {
  const entry = async () => (await points.entries(SIGN_IN_POINT))[0];
  const text = (v: unknown): string | undefined => (typeof v === "string" && v.trim() !== "" ? v.slice(0, TEXT_MAX) : undefined);
  return {
    ...NOT_AVAILABLE_YET,
    refusedText: (host) => `${host} needs the person's sign-in for this video, and it couldn't be used.`,
    async cookies(url: string): Promise<SiteCookies> {
      try {
        const e = await entry();
        if (e === undefined) return { kind: "stopped", text: unreachable(url, { code: "not_installed" }) };
        const r = await points.call<{ jar?: unknown; text?: unknown }>(SIGN_IN_POINT, { pluginId: e.pluginId, entryId: e.entryId }, "cookies", { url }, { timeoutMs: SIGN_IN_CALL_MS });
        if (typeof r?.jar === "string" && r.jar.length > 0 && r.jar.length <= SIGN_IN_JAR_MAX) return { kind: "jar", jar: r.jar };
        return { kind: "stopped", text: text(r?.text) ?? unreachable(url, undefined) };
      } catch (err) {
        return { kind: "stopped", text: unreachable(url, err) };
      }
    },
    async signIn(url: string): Promise<string> {
      try {
        const e = await entry();
        if (e === undefined) return unreachable(url, { code: "not_installed" });
        const r = await points.call<{ text?: unknown }>(SIGN_IN_POINT, { pluginId: e.pluginId, entryId: e.entryId }, "signIn", { url }, { timeoutMs: 60_000 });
        return text(r?.text) ?? unreachable(url, undefined);
      } catch (err) {
        return unreachable(url, err);
      }
    },
  };
}
