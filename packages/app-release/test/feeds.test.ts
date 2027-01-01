// The two apps' updaters read the same release, each its OWN update files (lane PK; spec item 120): MOSS Code's as
// electron-builder names them, MOSS's with `moss-` in front. Fixtures only: a fake executor stands in for GitHub, with a
// throwaway key; nothing here reaches the network.
import { describe, expect, test } from "bun:test";
import type { RequestOptions } from "node:http";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { generateFeedKey, MOSS_APP_FEED_PREFIX, signFeed } from "@waifucave/moss-update-feed";
import { FeedRefused, feedFileOf, RELEASE_LIST_PAGES, unknownReleaseYml, VerifiedGitHubProvider, VerifiedMossGitHubProvider, verifyingExecutor } from "../src/updater";

const feed = (app: "MOSS-Code" | "MOSS") => `version: 1.2.3\nfiles:\n  - url: ${app}-1.2.3-mac.zip\n    sha512: abc\n    size: 10\npath: ${app}-1.2.3-mac.zip\nsha512: abc\nreleaseDate: '2026-11-18T00:00:00.000Z'\n`;
const DL = "/waifucave/moss/releases/download/v1.2.3";
const ATOM = '<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><entry><id>1</id><link rel="alternate" type="text/html" href="https://github.com/waifucave/moss/releases/tag/v1.2.3"/><title>v1.2.3</title><content>notes</content></entry></feed>';

function fakeExecutor(files: Record<string, string>) {
  const asked: string[] = [];
  return {
    asked,
    async request(options: RequestOptions, _token?: unknown): Promise<string> {
      const path = options.path ?? "";
      asked.push(path);
      if (!(path in files)) throw Object.assign(new Error(`404 ${path}`), { statusCode: 404 });
      return files[path]!;
    },
  };
}

/** One release holding both apps' update files, each signed under its own name with `key`. */
function release(key: string): Record<string, string> {
  const enc = (t: string) => new TextEncoder().encode(t);
  return {
    "/waifucave/moss/releases.atom": ATOM,
    "/waifucave/moss/releases/latest": JSON.stringify({ tag_name: "v1.2.3" }),
    [`${DL}/latest-mac.yml`]: feed("MOSS-Code"),
    [`${DL}/latest-mac.yml.sig`]: signFeed("latest-mac.yml", enc(feed("MOSS-Code")), key),
    [`${DL}/moss-latest-mac.yml`]: feed("MOSS"),
    [`${DL}/moss-latest-mac.yml.sig`]: signFeed("moss-latest-mac.yml", enc(feed("MOSS")), key),
  };
}

function provider(cls: typeof VerifiedGitHubProvider | typeof VerifiedMossGitHubProvider, files: Record<string, string>, publicKey: string, prefix: "" | "moss-") {
  const ex = fakeExecutor(files);
  const p = new cls(
    { provider: "github", owner: "waifucave", repo: "moss" } as never,
    { channel: null, allowPrerelease: false, currentVersion: "1.0.0", fullChangelog: false } as never,
    { executor: ex, platform: "darwin", isUseMultipleRangeRequest: false } as never,
  );
  (p as unknown as { executor: unknown }).executor = verifyingExecutor(ex, publicKey, prefix);
  return { ex, p };
}

describe("one release, two apps' feeds", () => {
  test("MOSS's updater reads moss-latest-mac.yml of the release and its own artifact; MOSS Code's reads latest-mac.yml", async () => {
    const key = generateFeedKey();
    const moss = provider(VerifiedMossGitHubProvider, release(key.privateKey), key.publicKey, MOSS_APP_FEED_PREFIX);
    const info = await moss.p.getLatestVersion();
    expect(info.version).toBe("1.2.3");
    expect(info.path).toBe("MOSS-1.2.3-mac.zip");
    expect(moss.ex.asked).toContain(`${DL}/moss-latest-mac.yml.sig`);
    expect(moss.ex.asked).not.toContain(`${DL}/latest-mac.yml`);
    const code = provider(VerifiedGitHubProvider, release(key.privateKey), key.publicKey, "");
    expect((await code.p.getLatestVersion()).path).toBe("MOSS-Code-1.2.3-mac.zip");
    expect(code.ex.asked).not.toContain(`${DL}/moss-latest-mac.yml`);
  });

  test("MOSS's updater refuses MOSS Code's update file, and MOSS Code's refuses MOSS's", async () => {
    const key = generateFeedKey();
    // MOSS Code's file and signature served under MOSS's name: the signature is over the name, so it never verifies.
    const swapped = release(key.privateKey);
    swapped[`${DL}/moss-latest-mac.yml`] = swapped[`${DL}/latest-mac.yml`]!;
    swapped[`${DL}/moss-latest-mac.yml.sig`] = swapped[`${DL}/latest-mac.yml.sig`]!;
    await expect(provider(VerifiedMossGitHubProvider, swapped, key.publicKey, MOSS_APP_FEED_PREFIX).p.getLatestVersion()).rejects.toThrow(/refused: bad signature/);
    const back = release(key.privateKey);
    back[`${DL}/latest-mac.yml`] = back[`${DL}/moss-latest-mac.yml`]!;
    back[`${DL}/latest-mac.yml.sig`] = back[`${DL}/moss-latest-mac.yml.sig`]!;
    await expect(provider(VerifiedGitHubProvider, back, key.publicKey, "").p.getLatestVersion()).rejects.toThrow(/refused: bad signature/);
    // Asked by name, the other app's file is not one of this updater's: refused before it is fetched.
    for (const [prefix, other] of [["moss-", "latest-mac.yml"], ["", "moss-latest-mac.yml"]] as const) {
      expect(unknownReleaseYml(`${DL}/${other}`, prefix)).toBe(other);
      const ex = fakeExecutor(release(key.privateKey));
      const err = await verifyingExecutor(ex, key.publicKey, prefix).request({ path: `${DL}/${other}` }, undefined).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(FeedRefused);
      expect(ex.asked).toEqual([]);
    }
    expect(feedFileOf(`${DL}/moss-beta-mac.yml`, "moss-")).toBe("moss-beta-mac.yml");
    expect(feedFileOf(`${DL}/moss-beta-mac.yml`, "")).toBeUndefined();
    expect(feedFileOf(`${DL}/beta-mac.yml`, "moss-")).toBeUndefined();
  });

  test("a beta MOSS reads moss-beta-mac.yml", async () => {
    const key = generateFeedKey();
    const files = release(key.privateKey);
    files[`${DL}/moss-beta-mac.yml`] = feed("MOSS");
    files[`${DL}/moss-beta-mac.yml.sig`] = signFeed("moss-beta-mac.yml", new TextEncoder().encode(feed("MOSS")), key.privateKey);
    const ex = fakeExecutor(files);
    const p = new VerifiedMossGitHubProvider(
      { provider: "github", owner: "waifucave", repo: "moss" } as never,
      { channel: "beta", allowPrerelease: true, currentVersion: "1.0.0", fullChangelog: false } as never,
      { executor: ex, platform: "darwin", isUseMultipleRangeRequest: false } as never,
    );
    (p as unknown as { executor: unknown }).executor = verifyingExecutor(ex, key.publicKey, MOSS_APP_FEED_PREFIX);
    expect((await p.getLatestVersion()).path).toBe("MOSS-1.2.3-mac.zip");
    expect(ex.asked).toContain(`${DL}/moss-beta-mac.yml`);
  });
});

describe("the local model's release, the newest in the list and a pre-release", () => {
  const MODEL = "local-model-lfm3-vl-2b-1add221a";
  const entry = (tag: string) => `<entry><id>${tag}</id><link rel="alternate" type="text/html" href="https://github.com/waifucave/moss/releases/tag/${tag}"/><title>${tag}</title><content>notes</content></entry>`;

  test("both apps pass over it to the newest version of MOSS, on either channel, and ask for none of its files", async () => {
    const key = generateFeedKey();
    for (const channel of ["latest", "beta"] as const) for (const [cls, app, prefix] of [[VerifiedGitHubProvider, "MOSS-Code", ""], [VerifiedMossGitHubProvider, "MOSS", MOSS_APP_FEED_PREFIX]] as const) {
      const files = release(key.privateKey);
      files["/waifucave/moss/releases.atom"] = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom">${entry(MODEL)}${entry("v1.2.3")}</feed>`;
      const name = `${prefix}${channel}-mac.yml`;
      files[`${DL}/${name}`] = feed(app);
      files[`${DL}/${name}.sig`] = signFeed(name, new TextEncoder().encode(feed(app)), key.privateKey);
      const ex = fakeExecutor(files);
      // As `applyUpdateChannel` sets the two.
      const p = new cls(
        { provider: "github", owner: "waifucave", repo: "moss" } as never,
        { channel, allowPrerelease: channel === "beta", currentVersion: "1.0.0", fullChangelog: false } as never,
        { executor: ex, platform: "darwin", isUseMultipleRangeRequest: false } as never,
      );
      (p as unknown as { executor: unknown }).executor = verifyingExecutor(ex, key.publicKey, prefix);
      expect([channel, app, (await p.getLatestVersion()).path]).toEqual([channel, app, `${app}-1.2.3-mac.zip`]);
      expect(ex.asked.filter((u) => u.includes(MODEL))).toEqual([]);
    }
  });
});

describe("more newer tags than GitHub lists on a page", () => {
  const list = (tags: string[]) => `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom">${tags.map((tag) => `<entry><id>${tag}</id><link rel="alternate" type="text/html" href="https://github.com/waifucave/moss/releases/tag/${tag}"/><title>${tag}</title><content>notes</content></entry>`).join("")}</feed>`;
  const LIST = "/waifucave/moss/releases.atom";
  const ten = (from: number) => Array.from({ length: 10 }, (_, i) => `mark-${from + i}`);
  /** `pages` pages of marks, ten each, as `?after=` leads from one to the next; `last` is the page after them. */
  const marks = (pages: number, last: string[]) => Object.fromEntries(Array.from({ length: pages + 1 }, (_, n) => [n === 0 ? LIST : `${LIST}?after=mark-${n * 10 - 1}`, list(n < pages ? ten(n * 10) : last)]));
  const lists = (asked: string[]) => asked.filter((u) => u.startsWith(LIST));
  const betaFeed = (key: string) => ({ [`${DL}/moss-beta-mac.yml`]: feed("MOSS"), [`${DL}/moss-beta-mac.yml.sig`]: signFeed("moss-beta-mac.yml", new TextEncoder().encode(feed("MOSS")), key) });
  const beta = (files: Record<string, string>, publicKey: string) => {
    const ex = fakeExecutor(files);
    const p = new VerifiedMossGitHubProvider(
      { provider: "github", owner: "waifucave", repo: "moss" } as never,
      { channel: "beta", allowPrerelease: true, currentVersion: "1.0.0", fullChangelog: false } as never,
      { executor: ex, platform: "darwin", isUseMultipleRangeRequest: false } as never,
    );
    (p as unknown as { executor: unknown }).executor = verifyingExecutor(ex, publicKey, MOSS_APP_FEED_PREFIX);
    return { ex, p };
  };
  /** Stands for Electron's executor: what `page` answers to a later page of the list, and no request on a token that was cancelled. */
  function later(files: Record<string, string>, page: () => Promise<string>) {
    const inner = fakeExecutor(files);
    const tokens: { cancelled: boolean }[] = [];
    return {
      asked: inner.asked,
      tokens,
      async request(options: RequestOptions, token?: unknown): Promise<string> {
        if ((token as { cancelled?: boolean } | undefined)?.cancelled === true) throw new Error("cancelled");
        if (!options.path!.includes("?after=")) return inner.request(options);
        inner.asked.push(options.path!);
        tokens.push(token as { cancelled: boolean });
        return page();
      },
    };
  }

  test("a version behind 150 other tags is found, and nothing of theirs is asked for", async () => {
    const key = generateFeedKey();
    const files = { ...release(key.privateKey), ...marks(15, ["v1.2.3"]), ...betaFeed(key.privateKey) };
    const { ex, p } = beta(files, key.publicKey);
    expect((await p.getLatestVersion()).version).toBe("1.2.3");
    expect(lists(ex.asked)).toHaveLength(16);
    expect(ex.asked.filter((u) => u.includes("/download/mark-"))).toEqual([]);
  });

  test("a version on the first page asks for no second one", async () => {
    const key = generateFeedKey();
    const { ex, p } = beta({ ...release(key.privateKey), ...betaFeed(key.privateKey) }, key.publicKey);
    await p.getLatestVersion();
    expect(lists(ex.asked)).toEqual([LIST]);
  });

  test("a list without any version ends where it does, and says so", async () => {
    const { ex, p } = beta(marks(3, []), generateFeedKey().publicKey);
    await expect(p.getLatestVersion()).rejects.toThrow("No published versions");
    expect(lists(ex.asked)).toHaveLength(4);
  });

  test("a list that leads back to a page already asked for ends there", async () => {
    // The same page again, and two pages that lead to each other.
    for (const [second, asked] of [[ten(0), 2], [ten(10), 3]] as const) {
      const files = { [LIST]: list(ten(0)), [`${LIST}?after=mark-9`]: list(second), [`${LIST}?after=mark-19`]: list(ten(0)) };
      const { ex, p } = beta(files, generateFeedKey().publicKey);
      await expect(p.getLatestVersion()).rejects.toThrow("No published versions");
      expect(lists(ex.asked)).toHaveLength(asked);
    }
  });

  test("a list that never ends is given up after RELEASE_LIST_PAGES of it", async () => {
    const { ex, p } = beta(marks(RELEASE_LIST_PAGES + 5, []), generateFeedKey().publicKey);
    await expect(p.getLatestVersion()).rejects.toThrow("No published versions");
    expect(lists(ex.asked)).toHaveLength(RELEASE_LIST_PAGES);
  });

  test("a later page that fails or never answers: the finished version's check goes on, a beta's fails with it", async () => {
    const key = generateFeedKey();
    const files = { ...release(key.privateKey), [LIST]: list(ten(0)) };
    for (const [page, why] of [[() => Promise.reject(new Error("503 later page")), "503 later page"], [() => new Promise<string>(() => {}), "ETIMEDOUT"]] as const) {
      for (const finished of [true, false]) {
        const ex = later(files, page);
        const p = new VerifiedMossGitHubProvider(
          { provider: "github", owner: "waifucave", repo: "moss" } as never,
          { channel: finished ? null : "beta", allowPrerelease: !finished, currentVersion: "1.0.0", fullChangelog: false } as never,
          { executor: ex, platform: "darwin", isUseMultipleRangeRequest: false } as never,
        );
        (p as unknown as { executor: unknown }).executor = verifyingExecutor(ex, key.publicKey, MOSS_APP_FEED_PREFIX, 20, () => finished);
        if (finished) {
          expect((await p.getLatestVersion()).version).toBe("1.2.3");
          expect(ex.asked).toContain("/waifucave/moss/releases/latest");
        } else await expect(p.getLatestVersion()).rejects.toThrow(why);
        // The page that never answered was given up.
        if (why === "ETIMEDOUT") expect(ex.tokens.map((t) => t.cancelled)).toEqual([true]);
      }
    }
  });

  test("each provider reads the channel for that itself", async () => {
    for (const cls of [VerifiedGitHubProvider, VerifiedMossGitHubProvider]) {
      const ex = later({ [LIST]: list(ten(0)) }, () => Promise.reject(new Error("503 later page")));
      const updater = { allowPrerelease: false };
      const p = new cls({ provider: "github", owner: "waifucave", repo: "moss" } as never, updater as never, { executor: ex, platform: "darwin", isUseMultipleRangeRequest: false } as never);
      const ask = () => (p as unknown as { executor: { request(o: RequestOptions, t: unknown): Promise<string> } }).executor.request({ path: LIST }, undefined);
      expect(await ask()).toBe(list(ten(0)));
      // The person turns betas on: the next check reads it.
      updater.allowPrerelease = true;
      await expect(ask()).rejects.toThrow("503 later page");
    }
  });
});

describe("the shared code runs in Electron's Node", () => {
  test("no Bun API in the package's sources (both apps' main processes run them)", () => {
    const dir = join(import.meta.dir, "..", "src");
    for (const f of readdirSync(dir).filter((n) => n.endsWith(".ts"))) {
      const src = readFileSync(join(dir, f), "utf8");
      expect(`${f}: ${/\bBun\.|from "bun(:[a-z]+)?"/.test(src)}`).toBe(`${f}: false`);
      // Never the engine's code: the apps import the protocol, the update feed and this package only.
      const imports = src.split("\n").filter((l) => /^import |^export .* from /.test(l)).join("\n");
      expect(`${f}: ${/@waifucave\/moss-core|packages\/core/.test(imports)}`).toBe(`${f}: false`);
    }
  });
});
