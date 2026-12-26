// moss/sign-in on fakes: a fake `outside.run` that stands in for yt-dlp, plutil and the openers (nothing outside the
// test runs, no browser, profile or Keychain is read), a fake conversation note, and a temp folder of the test's own.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validateManifest } from "@waifucave/moss-plugin-sdk";
import { cookies, setMachineForTest, signIn, sweepJars, tempFiles, ytDlpProgram, type SignInContext } from "../host/index";
import type { SignInWords } from "@waifucave/clover-web/signin";
import { browserOrder, CHROMIUM, exportCookies, readFailure, type Browser, type Outside } from "@waifucave/clover-web/signin";
import { parseJar, siteCookies, toJar } from "@waifucave/clover-web/signin";
import { refusedSite } from "@waifucave/clover-web/signin";

/** A dummy cookie value for the site asked about, and one for another site in the same jar. */
const WORDS: SignInWords = { app: "MOSS", tool: "WebFetch" };
const DUMMY = "PROBE_COOKIE_dummy123";
const OTHER = "OTHER_SITE_dummy456";
const YT = "https://www.youtube.com/watch?v=abc123";
const JAR = [
  "# Netscape HTTP Cookie File",
  `.youtube.com\tTRUE\t/\tTRUE\t0\tSID\t${DUMMY}`,
  `#HttpOnly_accounts.youtube.com\tFALSE\t/\tTRUE\t0\tLSID\tls-${DUMMY}`,
  `.google.com\tTRUE\t/\tTRUE\t0\tNID\t${OTHER}`,
  `.bank.example\tTRUE\t/\tTRUE\t0\tsession\t${OTHER}`,
  `.youtube.com\tTRUE\t/\tTRUE\t1\tOLD\texpired`,
].join("\n");

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sign-in-test-"));
});
afterEach(() => {
  setMachineForTest(undefined);
  rmSync(root, { recursive: true, force: true });
});

type Step = { program: string; args: readonly string[] };
/** A fake `outside.run`: yt-dlp writes `jars[browser]` to its `--cookies` file, or says what `said[browser]` holds;
 *  a browser in neither has no store here. */
function fakeOutside(o: { def?: string; jars?: Partial<Record<Browser, string>>; said?: Partial<Record<Browser, string>> } = {}) {
  const steps: Step[] = [];
  const events: string[] = [];
  const outside: Outside = async (program, args) => {
    steps.push({ program, args });
    if (program === "plutil") {
      events.push("plutil");
      if (o.def === undefined) return { code: 1, stdout: "", stderr: "file does not exist" };
      return { code: 0, stdout: JSON.stringify({ LSHandlers: [{ LSHandlerURLScheme: "https", LSHandlerRoleAll: o.def }] }), stderr: "" };
    }
    if (program === "reg" || program === "xdg-settings") {
      events.push(program);
      return { code: 1, stdout: "", stderr: "" };
    }
    if (program.startsWith("staged:")) {
      const b = args[args.indexOf("--cookies-from-browser") + 1] as Browser;
      events.push(`read:${b}`);
      const jar = o.jars?.[b];
      if (jar !== undefined) {
        writeFileSync(args[args.indexOf("--cookies") + 1]!, jar);
        return { code: 2, stdout: "", stderr: "yt-dlp: error: You must provide at least one URL." };
      }
      return { code: 1, stdout: "", stderr: o.said?.[b] ?? `ERROR: could not find ${b} cookies database in "/somewhere"` };
    }
    events.push(`${program}:${args.join(" ")}`);
    return { code: 0, stdout: "", stderr: "" };
  };
  return { outside, steps, events };
}
const machine = (platform: NodeJS.Platform) => setMachineForTest({ platform, nowSec: () => 1_000_000, files: tempFiles(root) });
const ctxOf = (outside: Outside, events: string[], session: string | null = "s1") => {
  const notes: string[] = [];
  const ctx: SignInContext = {
    ...(session === null ? {} : { session }),
    api: {
      outside: { run: (p, a, opts) => outside(p, a ?? [], opts) },
      conversation: { note: async (_s, n) => { events.push("note"); notes.push(n.text); } },
    },
  };
  return { ctx, notes };
};

describe("which browsers are read: at most one that may ask for the Keychain", () => {
  test("the default browser when yt-dlp reads it; Safari, Firefox or not known: Firefox, then the Chrome family", () => {
    expect(browserOrder("chrome")).toEqual(["chrome"]);
    expect(browserOrder("edge")).toEqual(["edge"]);
    expect(browserOrder("firefox")).toEqual(["firefox"]);
    for (const d of ["safari", undefined] as const) expect(browserOrder(d)).toEqual(["firefox", ...CHROMIUM]);
    expect(browserOrder("safari")).not.toContain("safari" as never);
  });

  test("it stops at the first Chrome-family browser that is there, whatever came of reading it", async () => {
    machine("darwin");
    const { outside, events } = fakeOutside({ said: { brave: "ERROR: Failed to decrypt with the Keychain: user canceled" }, jars: { edge: JAR } });
    const got = await exportCookies(YT, { platform: "darwin", outside, files: tempFiles(root), nowSec: 1_000_000, order: browserOrder("safari"), ytDlp: ytDlpProgram("darwin"), words: WORDS });
    expect(events).toEqual(["read:firefox", "read:chrome", "read:brave"]);
    expect(got).toEqual({ kind: "failed", text: "Brave's cookies couldn't be read: the system's question to let MOSS read them was declined." });
  });

  test("Firefox with nothing for the site goes on to the first Chrome-family browser that is there, and no further", async () => {
    const { outside, events } = fakeOutside({ jars: { firefox: "# Netscape HTTP Cookie File\n.other.example\tTRUE\t/\tFALSE\t0\ta\tb\n", chrome: JAR, brave: JAR } });
    const got = await exportCookies(YT, { platform: "linux", outside, files: tempFiles(root), nowSec: 1_000_000, order: browserOrder(undefined), ytDlp: ytDlpProgram("linux"), words: WORDS });
    expect(events).toEqual(["read:firefox", "read:chrome"]);
    expect(got.kind).toBe("jar");
  });

  test("yt-dlp is MOSS's staged copy, named as the manifest names it, per platform", () => {
    const m = JSON.parse(readFileSync(join(import.meta.dir, "..", "moss.json"), "utf8")) as { host: { outside: { programs: string[] } } };
    for (const p of ["darwin", "linux", "win32"] as const) expect(m.host.outside.programs).toContain(ytDlpProgram(p));
    expect(ytDlpProgram("darwin")).toBe("staged:bin/yt-dlp/yt-dlp_macos");
  });
});

describe("the one site's cookies", () => {
  test("only the asked site's cookies leave, expired ones dropped, written back as a jar yt-dlp reads", () => {
    const mine = siteCookies(parseJar(JAR), YT, 1_000_000);
    expect(mine.map((c) => c.name).sort()).toEqual(["LSID", "SID"]);
    const jar = toJar(mine);
    expect(jar).toContain(DUMMY);
    expect(jar).not.toContain(OTHER);
    expect(jar).toContain("#HttpOnly_accounts.youtube.com\tFALSE");
    expect(parseJar(jar).map((c) => c.name).sort()).toEqual(["LSID", "SID"]);
    expect(siteCookies(parseJar(".com\tTRUE\t/\tFALSE\t0\tx\ty\n.co.uk\tTRUE\t/\tFALSE\t0\tx\ty\n"), "https://bbc.co.uk/v", 0)).toEqual([]);
    // A short or old address takes the site's own cookies: youtu.be is YouTube's, twitter.com is X's.
    expect(siteCookies(parseJar(JAR), "https://youtu.be/abc123", 1_000_000).map((c) => c.name).sort()).toEqual(["LSID", "SID"]);
    expect(siteCookies(parseJar(`.x.com\tTRUE\t/\tTRUE\t0\tauth_token\t${DUMMY}\n`), "https://twitter.com/a/status/1", 0)).toHaveLength(1);
  });
});

describe("cookies(): a plain line first, the jar gone after, never another site's cookies", () => {
  test("the note comes before any browser is read; the answer holds only the site's cookies; no jar is left", async () => {
    machine("darwin");
    const { outside, events } = fakeOutside({ def: "com.google.chrome", jars: { chrome: JAR } });
    const { ctx, notes } = ctxOf(outside, events);
    const r = await cookies({ url: YT }, ctx);
    // The note before any call outside the sandbox: before the default browser is looked up, before any read.
    expect(events).toEqual(["note", "plutil", "read:chrome"]);
    expect(notes[0]).toBe("youtube.com refused this video without your sign-in. MOSS reads this one site's cookies from your browser and doesn't keep them; your computer may ask once for access to the browser's saved keys.");
    expect("jar" in r && r.jar.includes(DUMMY)).toBe(true);
    expect(JSON.stringify(r)).not.toContain(OTHER);
    expect(readdirSync(root)).toEqual([]);
    expect(notes.join("\n")).not.toContain(DUMMY);
  });

  test("captions the site held back, in a browser with no sign-in for it: the lines name the captions, and no page is opened", async () => {
    machine("darwin");
    const { outside, events } = fakeOutside({ def: "org.mozilla.firefox", jars: { firefox: "# Netscape HTTP Cookie File\n.other.example\tTRUE\t/\tFALSE\t0\ta\tb\n" } });
    const { ctx, notes } = ctxOf(outside, events);
    const r = await cookies({ url: YT, what: "captions" }, ctx);
    expect(notes[0]).toContain("youtube.com refused this video's captions without your sign-in.");
    expect("text" in r && r.text).toContain("Firefox has none for it");
    expect(events.filter((e) => e.startsWith("open:"))).toEqual([]);
  });

  test("a post is announced as a post before anything is read", async () => {
    machine("darwin");
    const redditJar = `# Netscape HTTP Cookie File\n.reddit.com\tTRUE\t/\tFALSE\t0\tsession\t${DUMMY}\n.other.example\tTRUE\t/\tFALSE\t0\ts\t${OTHER}\n`;
    const { outside, events } = fakeOutside({ def: "com.google.chrome", jars: { chrome: redditJar } });
    const { ctx, notes } = ctxOf(outside, events);
    const r = await cookies({ url: "https://www.reddit.com/r/example/comments/abc123/a_title/", what: "post" }, ctx);
    expect(events).toEqual(["note", "plutil", "read:chrome"]);
    expect(notes[0]).toContain("reddit.com refused this post without your sign-in.");
    expect("jar" in r && r.jar.includes(DUMMY)).toBe(true);
    expect(JSON.stringify(r)).not.toContain(OTHER);
  });

  test("with no conversation to say it in, nothing is read", async () => {
    machine("darwin");
    const { outside, events } = fakeOutside({ def: "com.google.chrome", jars: { chrome: JAR } });
    const { ctx } = ctxOf(outside, events, null);
    const r = await cookies({ url: YT }, ctx);
    expect(events).toEqual([]); // nothing ran outside the sandbox
    expect("text" in r && r.text).toContain("call WebFetch again");
  });

  test("a failed read answers a plain line, never yt-dlp's own words, and leaves no jar", async () => {
    machine("darwin");
    const secret = `Traceback ... ${DUMMY} ... Keychain password prompt denied`;
    const { outside, events } = fakeOutside({ def: "com.google.chrome", said: { chrome: secret } });
    const { ctx } = ctxOf(outside, events);
    const r = await cookies({ url: YT }, ctx);
    expect(r).toEqual({ text: "Chrome's cookies couldn't be read: the system's question to let MOSS read them was declined." });
    expect(readdirSync(root)).toEqual([]);
  });

  test("Windows app-bound encryption gives the plain line", async () => {
    machine("win32");
    expect(readFailure("chrome", "win32", "ERROR: Failed to decrypt cookie (v20 app-bound encryption)", false)).toContain("app-bound encryption");
    const { outside, events } = fakeOutside({ said: { firefox: "ERROR: could not find firefox cookies database", chrome: "ERROR: failed to decrypt: v20 cookies are app-bound" } });
    const { ctx } = ctxOf(outside, events);
    const r = await cookies({ url: YT }, ctx);
    expect("text" in r && r.text).toContain("Chrome on Windows locks its cookies to itself (app-bound encryption)");
    expect(events.filter((e) => e.startsWith("read:"))).toEqual(["read:firefox", "read:chrome"]);
  });

  test("Safari as the default: Firefox and the Chrome family are tried, Safari never", async () => {
    machine("darwin");
    const { outside, events, steps } = fakeOutside({ def: "com.apple.safari" });
    const { ctx } = ctxOf(outside, events);
    const r = await cookies({ url: YT }, ctx);
    expect(steps.some((s) => s.args.includes("safari"))).toBe(false);
    expect("text" in r && r.text).toContain("Safari, whose cookies MOSS doesn't read");
  });

  test("whatever the default browser, no program is asked for Safari's store or for Full Disk Access, and the note that announces the key question comes first", async () => {
    for (const def of ["com.apple.safari", "com.google.chrome", "org.mozilla.firefox", undefined]) {
      machine("darwin");
      const { outside, events, steps } = fakeOutside({ def, jars: { chrome: JAR, firefox: JAR } });
      const { ctx, notes } = ctxOf(outside, events);
      await cookies({ url: YT }, ctx);
      expect(events[0]).toBe("note");
      expect(notes[0]).toContain("your computer may ask once for access to the browser's saved keys");
      const asked = steps.map((s) => `${s.program} ${s.args.join(" ")}`.toLowerCase()).join("\n");
      expect(asked).not.toContain("safari");
      expect(asked).not.toContain("full disk");
      expect(asked).not.toContain("privacy");
    }
  });

  test("a browser MOSS reads with no sign-in for the site: the site's sign-in page opens in it, and the answer says to call again", async () => {
    machine("darwin");
    const { outside, events } = fakeOutside({ def: "com.apple.safari", jars: { firefox: "# Netscape HTTP Cookie File\n.other.example\tTRUE\t/\tFALSE\t0\ta\tb\n" } });
    const { ctx } = ctxOf(outside, events);
    const r = await cookies({ url: YT }, ctx);
    expect(events.filter((e) => !e.startsWith("read:"))).toEqual(["note", "plutil", `open:-b org.mozilla.firefox ${refusedSite(YT).signInUrl}`]);
    expect("text" in r && r.text).toContain("Firefox has none for it. MOSS opened YouTube's sign-in page");
    expect("text" in r && r.text).toContain("then call WebFetch again with the same address");
    expect(readdirSync(root)).toEqual([]);
  });

  test("a jar a stopped host half left behind is removed at start", () => {
    const left = mkdtempSync(join(root, "jar-"));
    writeFileSync(join(left, "cookies.txt"), DUMMY);
    sweepJars(root);
    expect(existsSync(left)).toBe(false);
  });
});

describe("signIn(): the site's sign-in page in the person's browser", () => {
  test("opens the known sign-in page and says to call again; an unknown site's home page", async () => {
    machine("darwin");
    const { outside, events } = fakeOutside();
    const { ctx } = ctxOf(outside, events);
    const r = await signIn({ url: YT }, ctx);
    expect(events).toEqual(["plutil", `open:${refusedSite(YT).signInUrl}`]);
    expect(r.text).toContain("sign in there, then call WebFetch again");
    // The browser the cookies came from, when it isn't the default, on a Mac.
    events.length = 0;
    await signIn({ url: YT, browser: "chrome" }, ctx);
    expect(events).toEqual(["plutil", `open:-b com.google.chrome ${refusedSite(YT).signInUrl}`]);
    events.length = 0;
    await signIn({ url: YT, browser: "/Applications/Evil.app" }, ctx);
    expect(events).toEqual(["plutil", `open:${refusedSite(YT).signInUrl}`]);
    expect(refusedSite("http://video.example/v/1").signInUrl).toBe("https://video.example/");
  });
});

describe("the manifest", () => {
  test("a child of MOSS's own tree may name programs outside its sandbox; it has no tools and fills web's private point", () => {
    const m = JSON.parse(readFileSync(join(import.meta.dir, "..", "moss.json"), "utf8")) as Record<string, unknown> & { contributes: Record<string, unknown> };
    const errors = (bundled: boolean) => validateManifest(m, { parent: { id: "moss", namespace: "moss" }, folderName: "sign-in", bundled }).issues.filter((i) => i.severity === "error").map((i) => i.code);
    expect(errors(true)).toEqual([]);
    expect(errors(false)).toContain("outside_top_only");
    expect(Object.keys(m.contributes)).toEqual(["moss.web.signin"]);
    expect(m["tools"]).toBeUndefined();
    const web = JSON.parse(readFileSync(join(import.meta.dir, "..", "..", "web", "moss.json"), "utf8")) as { host: { declares: Record<string, { private?: boolean }> } };
    expect(web.host.declares["moss.web.signin"]?.private).toBe(true);
  });
});
