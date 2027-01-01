// The site builds, in both release states, with no broken link and nothing loaded from another host; its download area names the files the release scripts make; its docs outline points at files that exist.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { buildSite, type BuildResult } from "../src/build";
import { checkSite, pairingProblems, placeholderProblems } from "../src/check";
import { keptOnceHad } from "../src/client/once";
import { configProblem, readConfig, REPO_ROOT, SITE_DIR, withSwitches } from "../src/config";
import { docFile, readOutline, sourcePath } from "../src/docs";
import { appleAppSiteAssociation, AASA_PATH, ASSETLINKS_PATH, assetLinks, PAIR_HOST, PHONE_APPS, placeholdersIn } from "../src/pairing";
import { PAIR_APPS, PAIR_LINK_BASE } from "../../../apps/moss/src/window/settings/pair-link";
import { serveSite } from "../src/serve";
import { talkMakersSaid } from "../src/talk-makers";
import { connectorList, partList, setUpList } from "../../../packages/core/src/registry/connector-list";
import { MOSS_TEAM_ID } from "../../../packages/core/src/bundled-identities";
import { allInstallerNames, downloads, releaseUrl, withoutSize } from "../src/downloads";
import { androidApkName } from "../../../scripts/release/artifacts";
import { pngSize } from "../src/pictures";
import { pendingMarks, PENDING_KINDS, renderDoc } from "../src/markdown";
import { templateFiles } from "../../../packages/plugin-sdk/src/templates/index";
import { runCodeCommand } from "../../../packages/cli/src/code-cli";
import { TASK_USAGE } from "../../../packages/cli/src/task/cli";
import { LEVELS } from "../../../packages/protocol/src/common";
import { opensAt } from "../../../packages/core/src/fence/open-level";
import { TASK_LEVELS } from "../../../packages/cli/src/task/core";
import { parseRoutine } from "../../../packages/core/src/routines/file";
import { MOSS_PLUGIN_VERBS, runPluginCommand, runPluginDev, runPluginList } from "../../../packages/cli/src/moss-plugin-cli";
import { loginEnable, loginRemove, loginStatus, type LoginOsDeps } from "../../../packages/core/src/platform/login/manager";
import { MOSS_MCP_CLIENT_DOCUMENT, MOSS_MCP_CLIENT_METADATA_URL } from "../../../packages/core/src/agent/mcp/client-document";
import { engineBinaryPath } from "../../../packages/core/src/update/engine-copy";
import { keychainService } from "../../../packages/core/src/profile";
import { SPOTS } from "../../../packages/plugin-sdk/src/catalogs/spots";
import { AgentBackendSchema, CORE_CONTRIBUTION_KEYS, ManifestSchema, SettingSchema, UiSchema } from "../../../packages/plugin-sdk/src/manifest/schema";
import { ThemeSchema } from "../../../packages/plugin-sdk/src/formats/theme";

const root = mkdtempSync(join(tmpdir(), "moss-site-test-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
// Without the contact's file, whatever this computer's environment names: a failing row prints pages.
const base = readConfig(undefined, null);
const RELEASED_PHONES = { state: "released", apple: { moss: "https://testflight.apple.com/join/sample1", code: "" }, play: { moss: "", code: "" } } as const;
const built = new Map<string, BuildResult>();
async function build(key: string, change: Parameters<typeof withSwitches>[1]): Promise<BuildResult> {
  const have = built.get(key);
  if (have !== undefined) return have;
  const r = await buildSite({ out: join(root, key), config: withSwitches(base, change) });
  built.set(key, r);
  return r;
}
const read = (r: BuildResult, path: string) => readFileSync(join(r.out, ...path.split("/").filter(Boolean), path.endsWith("/") || path === "" ? "index.html" : ""), "utf8");

function allText(dir: string): string {
  let out = "";
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out += allText(p);
    else if (/\.(html|json|css|js|txt)$/.test(name)) out += readFileSync(p, "utf8");
  }
  return out;
}

/** A contact file as the owner keeps one, made up. */
const SAMPLE = { name: "Example Maker Ltd", address: "1 Sample Street\nSampletown", email: "privacy@example.com", since: "2030-01-02", number: "SAMPLE-0042" };
/** The build as a person starts it, with the contact in a file outside the repository, and all it said. */
async function buildWith(contact: object, ...args: string[]): Promise<{ code: number; said: string }> {
  const file = join(root, "contact.json");
  writeFileSync(file, JSON.stringify(contact));
  const p = Bun.spawn([process.execPath, join(SITE_DIR, "src", "build.ts"), ...args], { env: { ...process.env, MOSS_SITE_CONTACT: file }, stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { code, said: out + err };
}
const refusal = (f: () => unknown): string => { try { f(); } catch (e) { return String(e) + String((e as Error).stack) + String((e as Error).cause ?? ""); } return ""; };

describe("the built site", () => {
  for (const [key, change] of [
    ["unreleased", { state: "unreleased" }],
    ["released", { state: "released", homebrew: true, winget: true }],
  ] as const) {
    test(`${key}: no broken link, nothing from another host, within the page budget`, async () => {
      const r = await build(key, change);
      const c = checkSite(r.out);
      expect(c.problems).toEqual([]);
      // Every load is a path on this site.
      for (const list of Object.values(c.loads)) for (const u of list) expect(u.startsWith("/")).toBe(true);
      // Links out go to the project's own GitHub pages only, and to WinFsp's repository: a link to it in the user docs is a
      // condition of WinFsp's licence (its open-source exception), which MOSS ships on Windows (the computers page). And to Anthropic's own terms,
      // three pages by their whole address: whoever uses MOSS Cloud is held to them, so they have to be one press away.
      for (const u of c.outbound) expect(u.startsWith(base.repository) || ["https://github.com/winfsp/winfsp", "https://www.anthropic.com/legal/aup", "https://www.anthropic.com/supported-countries", "https://www.anthropic.com/legal/commercial-terms"].includes(u)).toBe(true);
    }, 60_000);
  }

  test("not released: no version, no download, the repository and the docs instead", async () => {
    const r = await build("unreleased", { state: "unreleased" });
    const page = read(r, "/");
    expect(page).not.toContain(base.release.version);
    expect(page).not.toContain("/releases/download/");
    expect(page).toContain("Not released yet");
    expect(page).toContain(`href="${base.repository}"`);
  }, 60_000);

  test("released: a button for every installer the release scripts name, at the release's address", async () => {
    const r = await build("released", { state: "released", homebrew: true, winget: true });
    const page = read(r, "/");
    const hrefs = [...page.matchAll(/href="([^"]+\/releases\/download\/[^"]+)"/g)].map((m) => m[1]!);
    const want = allInstallerNames(base.release.version).map((n) => releaseUrl(base.repository, base.release.version, n));
    expect([...hrefs].sort()).toEqual([...want].sort());
    expect(want.length).toBe(16);
    expect(page).toContain("brew install --cask waifucave/moss/moss");
    expect(page).toContain("winget install waifucave.MOSS");
  }, 60_000);

  test("a released page says that it is a beta and what each file weighs; the finished version says neither word, and an unknown size is left out", async () => {
    const version = base.release.version, [dmg, exe] = [`MOSS-${version}.dmg`, `MOSS-Code-Setup-${version}.exe`];
    const sizes = { [dmg]: 612_400_000, [exe]: 1_249_000_000 };
    const beta = read(await build("beta", { state: "released", beta: true, sizes }), "/"), full = read(await build("full", { state: "released", beta: false, sizes: {} }), "/");
    expect(beta).toContain(`Download MOSS ${version} beta`);
    expect(beta).toContain("It finds the next beta by itself");
    expect([...beta.matchAll(/data-file="([^"]+)">[^<]*<span class="dl__size">([^<]+)</g)].map((m) => [m[1], m[2]])).toEqual([[dmg, "612 MB"], [exe, "1.2 GB"]]);
    expect(full).not.toMatch(/\bbeta\b|dl__size/);
    expect(withoutSize(version, base.repository, sizes, { desktop: true, phones: true })).toHaveLength(16 - 2 + 2);
    expect(withoutSize(version, base.repository, {}, { desktop: false, phones: false })).toEqual([]);
  }, 60_000);

  test("once released no page says that MOSS isn't out, and the terms say the licence", async () => {
    const r = await build("all-out", { state: "released", phones: RELEASED_PHONES, contact: { name: "Example Maker", address: "", email: "privacy@example.com", since: "2030-01-02" } });
    for (const page of r.pages) expect([page, /isn['’]t released|not released yet|aren['’]t released|in development\b|come with the first release|still being built|when the phone apps are out/i.exec(read(r, page).replace(/<[^>]+>/g, " "))?.[0]]).toEqual([page, undefined]);
    expect(read(r, "/terms/")).toContain("Apache License 2.0");
  }, 60_000);

  test("the computers' apps out before the phones': the overview says that the phone apps are still being built, and only until they are out", async () => {
    const r = await build("computers-first", { state: "released", phones: { ...base.phones, state: "unreleased" }, contact: { name: "Example Maker", address: "", email: "privacy@example.com", since: "2030-01-02" } });
    const words = read(r, "/docs/overview/").replace(/<[^>]+>/g, "");
    expect(words).toContain("for iPhone, iPad and Android, are still being built.");
    expect(words).not.toContain("use both apps from");
    const out = read(await build("phones-too", { phones: RELEASED_PHONES, contact: { name: "Example Maker", address: "", email: "privacy@example.com", since: "2030-01-02" } }), "/docs/overview/").replace(/<[^>]+>/g, "");
    expect(out).toContain("You can use both apps from iPhone, iPad and Android");
    expect(out).not.toContain("Android, are still being built.");
  }, 60_000);

  test("every page that tells of webhook routines says that the forwarder isn't running yet", async () => {
    const r = await build("unreleased", { state: "unreleased" });
    for (const path of ["/", "/docs/first-bot/", "/docs/overview/", "/docs/privacy/", "/docs/routines/"]) {
      const words = read(r, path).replace(/<[^>]+>/g, "").replace(/&#39;/g, "'");
      expect([path, /forwarder[^.]*isn't running yet/.test(words)]).toEqual([path, true]);
    }
  }, 60_000);

  test("the package managers' lines show only once they are switched on", async () => {
    const r = await build("released-plain", { state: "released", homebrew: false, winget: false });
    const page = read(r, "/");
    expect(page).not.toContain("brew install");
    expect(page).not.toContain("winget install");
  }, 60_000);

  test("one opening, the bot list; the name-a-bot moment is part of the bots band", async () => {
    const page = read(await build("unreleased", { state: "unreleased" }), "/");
    expect(page.match(/<h1[ >]/g)?.length).toBe(1);
    expect(page).toContain("Bots that do the work on your computer.");
    expect(page).toContain("data-botlist");
    const bots = page.slice(page.indexOf('id="bots"'), page.indexOf('id="can-do"'));
    expect(bots).toContain("data-tryname");
  }, 60_000);

  test("Privacy and Terms are in every page's foot; the terms name the licence", async () => {
    const r = await build("unreleased", { state: "unreleased" });
    for (const path of ["/", "/docs/", "/docs/install/"]) {
      expect(read(r, path)).toContain('href="/privacy/"');
      expect(read(r, path)).toContain('href="/support/"');
      expect(read(r, path)).toContain('href="/terms/"');
    }
    expect(read(r, "/terms/")).toContain("Apache License 2.0");
  }, 60_000);

  test("the privacy policy is a draft until a release, and then says who answers for it and from when", async () => {
    const draft = await build("unreleased", { state: "unreleased" });
    expect(read(draft, "/privacy/")).toContain("A draft.");
    expect(read(draft, "/privacy/")).toContain("will stand here before the first release");
    const contact = { name: "Example Maker", address: "1 Sample Street, Sampletown", email: "privacy@example.com", since: "2030-01-02" };
    const out = await build("phones", { phones: RELEASED_PHONES, contact });
    for (const path of ["/privacy/", "/delete-account/", "/support/"]) {
      expect(read(out, path)).toContain('href="mailto:privacy@example.com"');
      expect(read(out, path)).not.toContain("will stand here");
    }
    expect(read(out, "/privacy/")).toContain("In force from 2 January 2030.");
    expect(read(out, "/privacy/")).not.toContain("A draft.");
    // The site itself is refused as released while nobody answers for the policy.
    expect(configProblem(withSwitches(base, { state: "released", contact: { name: "", address: "", email: "", since: "" } }))).toContain("contact.name");
    expect(configProblem(withSwitches(base, { phones: RELEASED_PHONES, contact: { name: "", address: "", email: "", since: "" } }))).toContain("contact.name");
    expect(configProblem(withSwitches(base, { phones: RELEASED_PHONES, contact }))).toBeUndefined();
  }, 60_000);

  test("who answers is never in the repository: site.json's fields are empty, and one that isn't is refused", () => {
    const text = readFileSync(join(SITE_DIR, "site.json"), "utf8"), site = JSON.parse(text) as { contact: object };
    expect(site.contact).toEqual({ name: "", address: "", email: "", since: "" });
    const file = join(root, "filled-site.json");
    writeFileSync(file, JSON.stringify({ ...site, contact: { ...site.contact, name: SAMPLE.name } }));
    const said = refusal(() => readConfig(file, null));
    expect(said).toContain("contact stays empty here");
    expect(said).not.toContain(SAMPLE.name);
  });

  test("who answers comes from the file outside the repository: the company, its address, its number and a day in each language, and the build says none of it", async () => {
    const out = join(root, "contact"), r = await buildWith(SAMPLE, "--state", "released", "--deploy", "--out", out);
    expect([r.code, r.said]).toEqual([0, expect.stringContaining("is in it")]);
    const page = (path: string) => readFileSync(join(out, path, "index.html"), "utf8");
    for (const path of ["privacy", "ja/privacy", "delete-account", "ja/delete-account", "support", "ja/support"]) {
      expect(page(path)).toContain("Example Maker Ltd<br>1 Sample Street<br>Sampletown<br>");
      expect(page(path)).toContain('<a href="mailto:privacy@example.com">');
      expect(page(path)).toContain("SAMPLE-0042");
    }
    expect(page("privacy")).toContain("is responsible for the personal data");
    expect(page("privacy")).toContain("Company number: SAMPLE-0042");
    expect(page("privacy")).toContain("In force from 2 January 2030.");
    expect(page("privacy")).toContain("complain to the data protection authority of your country");
    expect(page("ja/privacy")).toContain("会社の登録番号：SAMPLE-0042");
    expect(page("ja/privacy")).toContain("2030年1月2日から有効です。");
    const checked = Bun.spawnSync([process.execPath, join(SITE_DIR, "src", "check.ts"), out]), saidByCheck = checked.stdout.toString() + checked.stderr.toString();
    expect([checked.exitCode, saidByCheck.includes("mailto: (the contact's)")]).toEqual([0, true]);
    for (const said of [r.said, saidByCheck]) for (const value of Object.values(SAMPLE).flatMap((v) => v.split("\n"))) expect(said).not.toContain(value);
    // The number is optional.
    const { number: _, ...plain } = SAMPLE;
    await buildWith(plain, "--out", out);
    expect(page("privacy")).not.toContain("Company number");
  }, 60_000);

  test("a site that is released or goes online without a name, an email or the day is refused by the field's name, and what is wrong in the file is said without a value", async () => {
    for (const field of ["name", "email", "since"] as const) for (const flags of [["--state", "released"], ["--deploy"]]) {
      const r = await buildWith({ ...SAMPLE, [field]: "" }, ...flags, "--out", join(root, "refused"));
      expect([field, r.code, r.said.includes(`needs contact.${field},`)]).toEqual([field, 1, true]);
      for (const value of Object.values(SAMPLE)) expect(r.said).not.toContain(value.split("\n")[0]!);
    }
    const file = join(root, "wrong.json");
    for (const [text, why] of [
      ['{"name": "Example Maker Ltd", oops', "is not JSON"], ['"Example Maker Ltd"', "contact is not an object"], ['{"Example Maker Ltd": ""}', "has a field that isn't"],
      ['{"email": "Example Maker Ltd"}', "contact.email is not an email address"], ['{"since": "Example Maker Ltd"}', "contact.since is not a day"], ['{"since": "2030-02-31"}', "contact.since is not a day"], ['{"name": ["Example Maker Ltd"]}', "contact.name is not a text"],
    ] as const) {
      writeFileSync(file, text);
      const said = refusal(() => readConfig(undefined, file));
      expect([text, said.includes(why), said.includes("Example"), said.includes(file)]).toEqual([text, true, false, false]);
    }
    expect(refusal(() => readConfig(undefined, join(root, "nowhere.json")))).toContain("can't be read");
    expect(refusal(() => readConfig(undefined, join(SITE_DIR, "package.json")))).toContain("inside this repository");
  }, 60_000);

  test("the privacy policy, the page on deleting an account and the support page stand in Japanese too, each leading to the other language, section for section", async () => {
    const contact = { name: "Example Maker", address: "", email: "privacy@example.com", since: "2030-01-02" };
    const draft = await build("unreleased", { state: "unreleased" }), out = await build("phones", { phones: RELEASED_PHONES, contact });
    for (const slug of ["privacy", "delete-account", "support"]) {
      const [en, ja] = [read(draft, `/${slug}/`), read(draft, `/ja/${slug}/`)];
      expect(en).toContain(`href="/ja/${slug}/"`);
      expect(ja).toContain(`href="/${slug}/"`);
      // Bold that ends in a full stop right before Japanese text isn't read as bold, and its stars stay.
      for (const text of [en, ja]) expect(text).not.toContain("**");
      expect(ja).toContain('tabindex="-1" lang="ja"');
      for (const part of [/<h2/g, /<h3/g, /<strong>/g, /<li>/g]) if (slug === "privacy" || String(part) !== "/<strong>/g") expect([slug, String(part), ja.match(part)?.length]).toEqual([slug, String(part), en.match(part)?.length]);
      expect(ja).toContain("最初のリリース");
      expect(read(out, `/ja/${slug}/`)).toContain('href="mailto:privacy@example.com"');
    }
    expect(read(out, "/ja/privacy/")).toContain("2030年1月2日から有効です。");
    expect(read(out, "/ja/privacy/")).not.toContain("下書きです。");
  }, 60_000);

  test("the support page sends a person to places the apps have, by the apps' own words in both languages, and keeps keys and private conversations out of public reports", async () => {
    const r = await build("unreleased", { state: "unreleased" });
    const words = (path: string) => JSON.parse(readFileSync(join(REPO_ROOT, path), "utf8")) as Record<string, string>;
    const flat = (o: object): Record<string, string> => Object.fromEntries(Object.entries(o).flatMap(([k, v]) => (typeof v === "string" ? [[k, v]] : Object.entries(flat(v as object)))));
    const settings = "plugins/moss/plugins/settings/locales";
    for (const [lang, path] of [["en", "/support/"], ["ja", "/ja/support/"]] as const) {
      const page = read(r, path), own = flat(words(`${settings}/${lang}.json`));
      for (const key of ["section.account", "section.keys", "section.devices", "setupGuide", "pairBegin", "eraseEverything"]) expect([key, own[`moss.settings.${key}`] !== undefined && page.includes(own[`moss.settings.${key}`]!)]).toEqual([key, true]);
      const menu = flat(words(`plugins/moss/plugins/sidebar/locales/${lang}.json`)), card = flat(words(`packages/app-release/src/locales/${lang}.json`));
      // (On a computer the menu says "Give feedback", on a phone "Feedback".)
      for (const word of [own["moss.settings.section.account"]!, menu["moss.sidebar.help"]!, card["moss.card.details"]!]) expect([word, page.includes(`<strong>${word}</strong>`)]).toEqual([word, true]);
      const feedback = /<strong>(Feedback|フィードバック)<\/strong>/.exec(page)?.[1]?.toLowerCase();
      expect(menu["moss.sidebar.feedback"]!.toLowerCase()).toContain(feedback ?? "no feedback on the page");
      expect(page).toContain(`href="${base.repository}/issues"`);
      expect(page).toContain(`href="${base.repository}/security/advisories/new"`);
    }
    expect(read(r, "/support/")).toContain("Never post a key, a password or a private conversation");
    expect(read(r, "/ja/support/")).toContain("絶対に載せないでください");
  }, 60_000);

  test("whoever a person can talk through live is named on the privacy page in both languages, from the plugins that offer it, a new one too", async () => {
    const r = await build("unreleased", { state: "unreleased" });
    const fills = [...new Bun.Glob("plugins/**/moss.json").scanSync({ cwd: REPO_ROOT })].filter((f) => !f.includes("node_modules")).flatMap((f) => {
      const points = (JSON.parse(readFileSync(join(REPO_ROOT, f), "utf8")) as { contributes?: Record<string, { name: string }[]> }).contributes;
      return points?.["moss.voice.conversations"] ?? [];
    });
    expect(fills.length).toBeGreaterThanOrEqual(4);
    for (const [path, lang] of [["/privacy/", "en"], ["/ja/privacy/", "ja"], ["/docs/voice/", "en"]] as const) {
      const text = read(r, path);
      expect(text).toContain(talkMakersSaid(lang));
      expect(text).not.toContain("{{");
      for (const { name } of fills) expect([path, name, talkMakersSaid(lang).includes(name)]).toEqual([path, name, true]);
    }
    const root2 = join(root, "makers");
    for (const [id, name] of [["one", "Zeta Voice"], ["two", "Alpha Voice"], ["three", "Beta Voice"]] as const) {
      mkdirSync(join(root2, "plugins", "moss", "plugins", id), { recursive: true });
      writeFileSync(join(root2, "plugins", "moss", "plugins", id, "moss.json"), JSON.stringify({ contributes: { "moss.voice.conversations": [{ id, name }] } }));
    }
    expect([talkMakersSaid("en", root2), talkMakersSaid("ja", root2)]).toEqual(["Alpha Voice, Beta Voice or Zeta Voice", "Alpha Voice、Beta Voice、Zeta Voice"]);
    expect(read(r, "/privacy/")).toContain("the company whose image model does it");
    expect(read(r, "/ja/privacy/")).toContain("その画像モデルの会社に送られます");
  }, 60_000);

  test("the phone apps: not out yet, or a button for each place they are got", async () => {
    const soon = read(await build("unreleased", { state: "unreleased" }), "/");
    expect(soon).toContain('id="phones"');
    expect(soon).not.toContain("-android.apk");
    expect(soon).toContain("aren't released yet");
    const contact = { name: "Example Maker", address: "", email: "privacy@example.com", since: "2030-01-02" };
    const r = await build("phones", { phones: RELEASED_PHONES, contact });
    const page = read(r, "/");
    expect(checkSite(r.out).problems).toEqual([]);
    for (const app of ["moss", "code"] as const) expect(page).toContain(`href="${releaseUrl(base.repository, base.release.version, androidApkName(app, base.release.version))}"`);
    expect(page).toContain(`href="${releaseUrl(base.repository, base.release.version, "SHA256SUMS-android.txt")}"`);
    expect(page).toContain('href="https://testflight.apple.com/join/sample1"');
    // MOSS Code has no address yet, and says so.
    expect(page).toContain("Not out yet");
    expect(page).toContain("Join on TestFlight");
    expect(page).not.toContain("Google Play");
    // The names are the ones the signing script writes.
    const sign = readFileSync(join(REPO_ROOT, "apps", "android", "scripts", "sign-release.sh"), "utf8");
    expect(sign).toContain("SHA256SUMS-android.txt");
    expect(sign).toContain("-android.apk");
  }, 60_000);

  test("today's facts are said plainly: searches go to Exa, updates can't be turned off, a small model is downloaded once, 13 and older", async () => {
    const r = await build("unreleased", { state: "unreleased" });
    const text = (path: string) => read(r, path).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    const home = text("/");
    expect(home).toContain("Web searches go to Exa");
    expect(home).toContain("every 4 hours");
    expect(home).toContain("There is no switch to turn this off.");
    expect(home).toContain("MOSS has a small model of its own, which it downloads once, by itself, some minutes after it first starts.");
    expect(home).toContain("13 and older");
    expect(text("/docs/").length).toBeGreaterThan(0);
    expect(text("/docs/install/")).toContain("13 and older");
    expect(text("/docs/overview/")).toContain("Web searches go to Exa");
  }, 60_000);

  test("no old product name, no character model, nothing of the owner's", async () => {
    const text = allText((await build("unreleased", { state: "unreleased" })).out).toLowerCase();
    // The old product names are written backwards here, so this file never spells them (the repo's rename tests read every file).
    const old = ["revolc", "retniw", "amron"].map((w) => [...w].reverse().join(""));
    for (const word of [...old, "alpha", "live2d", "vrm", "pngtuber", "deepseek-chan"]) expect([word, text.includes(word)]).toEqual([word, false]);
  }, 60_000);

  test("no price: the word \"free\" is on no page, in either release state", async () => {
    for (const [key, change] of [["unreleased", { state: "unreleased" }], ["released", { state: "released", homebrew: true, winget: true }]] as const) {
      const out = (await build(key, change)).out;
      const said = allText(out).match(/[^.<>"]{0,40}\bfree\b[^.<>"]{0,40}/gi) ?? [];
      expect([key, said]).toEqual([key, []]);
    }
  }, 60_000);

  test("the docs: every written page is in the navigation and the search index", async () => {
    const r = await build("unreleased", { state: "unreleased" });
    const written = readOutline().flatMap((g) => g.pages).filter((p) => existsSync(docFile(p.slug)));
    expect(written.length).toBeGreaterThanOrEqual(6);
    const home = read(r, "/docs/");
    const index = JSON.parse(readFileSync(join(r.out, "docs", "search.json"), "utf8")) as { u: string }[];
    for (const p of written) {
      expect(home).toContain(`href="/docs/${p.slug}/"`);
      expect(index.some((e) => e.u === `/docs/${p.slug}/`)).toBe(true);
    }
  }, 60_000);
});

describe("the docs' sources", () => {
  test("every page's sources are files or folders in the repository", () => {
    const missing = readOutline().flatMap((g) => g.pages).flatMap((p) => p.sources.map(sourcePath).filter((s) => !existsSync(join(REPO_ROOT, s))).map((s) => `${p.slug}: ${s}`));
    expect(missing).toEqual([]);
  });

  test("every Markdown page has its place in the outline", () => {
    const slugs = new Set(readOutline().flatMap((g) => g.pages.map((p) => p.slug)));
    const files = readdirSync(join(SITE_DIR, "content", "docs")).filter((f) => f.endsWith(".md")).map((f) => f.slice(0, -3));
    expect(files.filter((f) => !slugs.has(f))).toEqual([]);
  });

  test("sentences waiting on unmerged work carry a known pending mark, which never reaches a page", async () => {
    const r = await build("unreleased", { state: "unreleased" });
    const marked: string[] = [];
    for (const f of readdirSync(join(SITE_DIR, "content", "docs")).filter((x) => x.endsWith(".md"))) {
      for (const kind of pendingMarks(readFileSync(join(SITE_DIR, "content", "docs", f), "utf8"))) {
        expect([f, (PENDING_KINDS as readonly string[]).includes(kind)]).toEqual([f, true]);
        marked.push(`${f}:${kind}`);
      }
    }
    // Deletion and local model servers merged (2026-11-25): no sentence waits on them any more.
    expect(marked).toEqual([]);
    expect(allText(r.out)).not.toContain("pending:");
    expect(() => renderDoc("---\ntitle: T\ndescription: D\n---\n\nA sentence. <!-- pending: nonsense -->\n", "z.md")).toThrow();
  }, 60_000);

  test("the Markdown renderer gives headings ids and refuses a page without front matter", () => {
    const r = renderDoc("---\ntitle: T\ndescription: D\n---\n\n## One thing\n\n## One thing\n", "x.md");
    expect(r.headings.map((h) => h.id)).toEqual(["one-thing", "one-thing-2"]);
    expect(() => renderDoc("## No front matter\n", "y.md")).toThrow();
  });
});

describe("the commands the docs print", () => {
  const plugin = readFileSync(docFile("first-plugin"), "utf8");
  const commands = [
    ...[...readdirSync(join(SITE_DIR, "content", "docs"))].flatMap((f) =>
      [...readFileSync(join(SITE_DIR, "content", "docs", f), "utf8").matchAll(/`(moss [^`]+)`|^(moss .+)$/gm)].map((m) => (m[1] ?? m[2])!.trim())),
    // The engine's own binary inside an app, run by its path (`…/moss-core autostart remove`): the same command line.
    ...[...readdirSync(join(SITE_DIR, "content", "docs"))].flatMap((f) =>
      [...readFileSync(join(SITE_DIR, "content", "docs", f), "utf8").matchAll(/`\S*[\\/]moss-core(?:\.exe)? ([^`]+)`/g)].map((m) => `moss ${m[1]!.trim()}`)),
    // The landing page's own: in <code>, or a line of its developers' block.
    ...[...readFileSync(join(SITE_DIR, "src", "landing.ts"), "utf8").matchAll(/<code>(moss [^<]+)<\/code>|^(moss plugin .+?)(?:<\/code><\/pre>)?$/gm)].map((m) => (m[1] ?? m[2])!.trim()),
  ];

  test("the plugin page's manifest and code are what `moss plugin new tool hello-tool` writes, word for word", () => {
    const made = templateFiles("tool", { id: "hello-tool", name: "Hello tool" });
    if ("error" in made) throw new Error(made.error);
    const block = (lang: string) => plugin.match(new RegExp("```" + lang + "\\n([\\s\\S]*?)```"))![1]!;
    expect(JSON.parse(block("json"))).toEqual(JSON.parse(made.files["moss.json"]!));
    expect(block("ts").trim()).toBe(made.files["host/index.ts"]!.trim());
    expect(plugin).toContain("moss plugin new tool hello-tool");
  });

  test("the model provider page's manifest is what `moss plugin new model my-provider` writes, word for word", () => {
    const page = readFileSync(docFile("model-plugin"), "utf8");
    const made = templateFiles("model", { id: "my-provider", name: "My provider" });
    if ("error" in made) throw new Error(made.error);
    expect(page).toContain("moss plugin new model my-provider");
    expect(JSON.parse(page.match(/```json\n([\s\S]*?)```/)![1]!)).toEqual(JSON.parse(made.files["moss.json"]!));
  });

  test("every `moss code` line runs as printed, in a shell with no MOSS_COMPUTER", async () => {
    // A line with <placeholders> or [optional parts] is a command's form, checked by the test above, not run.
    const lines = commands.filter((c) => c.startsWith("moss code ") && !/[<[]/.test(c));
    expect(lines.length).toBeGreaterThan(0);
    const home = "/Users/someone";
    for (const line of lines) {
      const argv = [...line.slice("moss code ".length).matchAll(/"([^"]*)"|(\S+)/g)].map((m) => (m[1] ?? m[2])!.replace(/^~\//, `${home}/`));
      const calls: { method: string; params: unknown }[] = [];
      const errors: string[] = [];
      const code = await runCodeCommand(argv, {
        call: async (method: string, params?: unknown) => { calls.push({ method, params }); return { session: "s1" }; },
        log: () => {}, error: (l) => errors.push(l), cwd: home, home, env: {},
      });
      expect([line, code, errors]).toEqual([line, 0, []]);
      expect(calls.map((c) => c.method)).toEqual(["agent.start"]);
    }
  });

  test("every printed command is one the moss command has", () => {
    const mainText = readFileSync(join(REPO_ROOT, "packages", "cli", "src", "main.ts"), "utf8");
    const top = new Set([...mainText.matchAll(/^  case "([a-z-]+)":/gm)].map((m) => m[1]!));
    // `--help` is no case of its own: main.ts answers it where it turns an unknown word away, with the usage.
    if (mainText.includes(`cmdKey !== "--help"`)) top.add("--help");
    const pluginVerbs = new Set<string>(["list", "dev", "logs", "new", "validate", ...MOSS_PLUGIN_VERBS]);
    // `moss autostart`'s subcommands, from its own usage line (the command acts on the OS, so it is read, never run, here).
    const usage = /const AUTOSTART_USAGE = "usage: moss autostart ([^"]+)"/.exec(readFileSync(join(REPO_ROOT, "packages", "cli", "src", "main.ts"), "utf8"))![1]!;
    const autostartSubs = new Set(usage.replace(/\[[^\]]*\]/g, "").split(/[\s|]+/).filter((w) => /^[a-z]+$/.test(w)));
    expect([...autostartSubs].sort()).toEqual(["disable", "enable", "refresh", "remove", "start", "status", "stop"]);
    const engineText = readFileSync(join(REPO_ROOT, "packages", "core", "src", "update", "engine-install-command.ts"), "utf8");
    const engineSubs = new Set([...engineText.matchAll(/usage: moss-core engine ([a-z]+)/g)].map((m) => m[1]!));
    expect([...engineSubs].sort()).toEqual(["install", "reset"]);
    expect(autostartSubs.has("remove")).toBe(true);
    for (const c of commands) {
      const [, word, verb] = c.split(/\s+/);
      expect([c, top.has(word!)]).toEqual([c, true]);
      if (word === "plugin") expect([c, pluginVerbs.has(verb!)]).toEqual([c, true]);
      if (word === "autostart") expect([c, autostartSubs.has(verb!)]).toEqual([c, true]);
      if (word === "engine") expect([c, engineSubs.has(verb!)]).toEqual([c, true]);
    }
  });

  test("the tasks section: each `moss task` command, option and level it prints is one `moss task` has, and it names them all", () => {
    const page = readFileSync(docFile("cli"), "utf8");
    const section = page.slice(page.indexOf("## Tasks"), page.indexOf("\n## ", page.indexOf("## Tasks") + 1));
    expect(section.length).toBeGreaterThan(100);
    // The verbs, from the usage's command lines (`  moss task status <id> | result <id> | cancel <id>`): never from its prose.
    const usageVerbs = new Set(TASK_USAGE.split("\n").filter((l) => l.startsWith("  moss task ")).flatMap((l) => l.trim().slice("moss task ".length).split(" | ").map((part) => part.split(/\s+/)[0]!)));
    expect([...usageVerbs].sort()).toEqual(["cancel", "edit", "result", "start", "status", "wait"]);
    const usageFlags = new Set([...TASK_USAGE.matchAll(/--[a-z]+/g)].map((m) => m[0]));
    const printed = commands.filter((c) => c.startsWith("moss task "));
    expect(printed.length).toBeGreaterThan(5);
    for (const c of printed) expect([c, usageVerbs.has(c.split(/\s+/)[2]!)]).toEqual([c, true]);
    const sectionFlags = new Set([...section.matchAll(/--[a-z]+/g)].map((m) => m[0]));
    for (const f of sectionFlags) expect([f, usageFlags.has(f)]).toEqual([f, true]);
    for (const f of usageFlags) expect([f, sectionFlags.has(f)]).toEqual([f, true]);
    for (const v of usageVerbs) expect([v, printed.some((c) => c.split(/\s+/)[2] === v)]).toEqual([v, true]);
    // The levels, in the composer's order.
    expect(section).toContain(TASK_LEVELS.map((l, i) => `${i === TASK_LEVELS.length - 1 ? "or " : ""}\`${l}\``).join(", ").replace(", or", " or"));
  });

  test("every printed plugin command runs as printed through the CLI's own code", async () => {
    const lines = commands.filter((c) => c.startsWith("moss plugin ") && !/[<[]/.test(c));
    expect(lines.length).toBeGreaterThan(5);
    // The folders the pages make with `moss plugin new`, made here the same way, for the commands that name them.
    const work = mkdtempSync(join(root, "plugin-commands-"));
    for (const line of lines) {
      const [, , verb, ...args] = line.split(/\s+/);
      if (verb !== "new") continue;
      const [template, folder] = args;
      const made = templateFiles(template!, { id: folder!, name: folder! });
      if ("error" in made) throw new Error(`${line}: ${made.error}`);
      for (const [file, text] of Object.entries(made.files)) {
        mkdirSync(dirname(join(work, folder!, file)), { recursive: true });
        writeFileSync(join(work, folder!, file), text);
      }
    }
    // What a printed `wrap` names: a folder for a skill or a Claude Code plugin, a file for an agent or an MCP configuration.
    for (const line of lines) {
      const [, , verb, kind, value] = line.split(/\s+/);
      if (verb !== "wrap" || kind === "mcp-url" || value === undefined) continue;
      const at = join(work, value!);
      if (kind === "skill-folder" || kind === "claude-plugin") mkdirSync(at, { recursive: true });
      else { mkdirSync(dirname(at), { recursive: true }); writeFileSync(at, kind === "mcp-config" ? '{ "mcpServers": {} }' : "---\nname: x\n---\n"); }
    }
    const answers: Record<string, unknown> = {
      "plugin.list": { plugins: [] }, "plugin.index.list": { indexes: [] }, "plugin.setEnabled": { applied: true }, "plugin.install": { id: "x", state: "found" },
      "plugin.dev.add": { applied: false }, "plugin.dev.renew": { expiresAt: Date.now() + 86_400_000 },
    };
    for (const line of lines) {
      const [, , verb, ...args] = line.split(/\s+/);
      if (verb === "new" || verb === "validate") {
        // new: made above; validate: of a folder a printed `new` made.
        if (verb === "validate") expect([line, existsSync(join(work, args[0]!))]).toEqual([line, true]);
        continue;
      }
      const calls: string[] = [];
      const call = async (method: string): Promise<unknown> => { calls.push(method); return answers[method] ?? {}; };
      const r = verb === "list" ? await runPluginList(args, call)
        : verb === "dev" ? await runPluginDev(args, call, work)
        : await runPluginCommand(verb!, args, call, { cwd: work, confirm: async () => true });
      expect([line, r.code, calls.length > 0]).toEqual([line, 0, true]);
    }
    // No printed plugin command is a bare verb missing what it acts on.
    for (const c of commands) expect([c, /^moss plugin (enable|disable|install|remove|dev|info|logs|wrap)\s*$/.test(c)]).toEqual([c, false]);
  });

  test("every routine file and schedule the docs print is one MOSS reads", () => {
    const page = readFileSync(docFile("routines"), "utf8");
    const files = [...page.matchAll(/```markdown\n([\s\S]*?)```/g)].map((m) => m[1]!);
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) {
      const r = parseRoutine(f, "example");
      expect([f.slice(0, 40), r.ok ? "ok" : (r as { reason: string }).reason]).toEqual([f.slice(0, 40), "ok"]);
    }
    // Each schedule in the page's table, as a routine's only trigger.
    const schedules = [...page.matchAll(/^\| `([^`]+)` \|/gm)].map((m) => m[1]!);
    expect(schedules.length).toBeGreaterThan(1);
    for (const s of schedules) {
      const r = parseRoutine(`---\nname: T\ntriggers:\n  - schedule: "${s}"\n---\nDo it.\n`, "t");
      expect([s, r.ok]).toEqual([s, true]);
    }
  });

  test("no page tells anyone to make a bot plugin, a format bots no longer use", () => {
    expect(commands.length).toBeGreaterThan(5);
    for (const c of commands) expect([c, /^moss plugin new bot\b/.test(c)]).toEqual([c, false]);
    // And none sends a reader to the bare template list, which still offers it.
    for (const c of commands) expect([c, /^moss plugin new\s*$/.test(c)]).toEqual([c, false]);
  });
});

describe("the pictures", () => {
  test("each has a light and a dark file at double pixels, and a page that shows it", async () => {
    const r = await build("unreleased", { state: "unreleased" });
    const pages = allText(r.out);
    const files = readdirSync(join(SITE_DIR, "public", "pictures")).filter((f) => f.endsWith(".png"));
    expect(files.length).toBeGreaterThan(5);
    for (const f of files) {
      expect([f, files.includes(f.replace(/-(light|dark)\.png$/, (_, t) => `-${t === "light" ? "dark" : "light"}.png`))]).toEqual([f, true]);
      expect([f, pages.includes(`/pictures/${f}`)]).toEqual([f, true]);
      const { width, height } = pngSize(join(SITE_DIR, "public", "pictures", f));
      expect([f, width % 2, height % 2]).toEqual([f, 0, 0]);
    }
  }, 60_000);
});

describe("the connectors page", () => {
  const page = readFileSync(docFile("connectors"), "utf8");
  const part = (from: string, to: string) => page.slice(page.indexOf(from), page.indexOf(to));
  const names = (text: string) => text.split(/,| and |\n/).map((n) => n.trim().replace(/\.$/, "")).filter((n) => n !== "");
  test("every service it says a sign-in is enough for is one MOSS offers, with a sign-in", () => {
    const offered = new Map(connectorList([]).map((c) => [c.name, c.access]));
    const said = [...part("**You sign in", "Microsoft Learn").matchAll(/^- \*\*[^*]+\*\*: (.+)$/gm)].flatMap((m) => names(m[1]!));
    expect(said.length).toBeGreaterThan(20);
    for (const n of said) expect([n, offered.get(n)]).toEqual([n, "sign-in"]);
    for (const n of ["Microsoft Learn", "Context7"]) expect([n, offered.get(n)]).toEqual([n, "none"]);
  });
  test("the Mac's own apps and the services set up once are the ones MOSS has", () => {
    const installed = readdirSync(join(REPO_ROOT, "plugins", "moss", "plugins")).map((d) => ({ id: `moss/${d}`, state: "off" as const, enabled: false }));
    const mac = names(part("your own apps: ", "macOS asks you once").replace("your own apps: ", ""));
    expect(mac.sort()).toEqual(partList(installed, "darwin").map((p) => p.name).sort());
    const once = names(part("**Set up once**: ", "These let only registered").replace("**Set up once**: ", ""));
    expect(once.sort()).toEqual(setUpList(installed).map((p) => p.name).sort());
  });
});

describe("the macOS floor", () => {
  test("the download area, the install page and the landing page's table all say macOS 26 on Apple silicon", async () => {
    const mac = downloads("1.0.0", base.repository)[0]!.systems.find((s) => s.key === "mac")!;
    expect(mac.detail).toBe("macOS 26 or later, Apple silicon");
    expect(readFileSync(join(SITE_DIR, "content", "docs", "install.md"), "utf8")).toContain("You need macOS 26 or later on a Mac with Apple silicon.");
    expect(read(await build("unreleased", { state: "unreleased" }), "/")).toContain("<td>26 or later</td><td>Apple silicon</td>");
  });
});

describe("pairing links: the files a phone's Camera needs", () => {
  const REAL = "AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89";
  const filled = { ...base, phones: { ...base.phones, appleTeamId: MOSS_TEAM_ID, androidSha256: [REAL] } };

  test("the Apple file is JSON that gives each iPhone app its own path and no other", async () => {
    const r = await build("unreleased", { state: "unreleased" });
    const aasa = JSON.parse(readFileSync(join(r.out, ".well-known", "apple-app-site-association"), "utf8"));
    expect(aasa).toEqual({
      applinks: {
        details: [
          { appIDs: [`${base.phones.appleTeamId}.com.waifucave.moss.ios`], components: [{ "/": "/pair/moss" }, { "/": "/pair/moss/" }] },
          { appIDs: [`${base.phones.appleTeamId}.com.waifucave.moss.code.ios`], components: [{ "/": "/pair/code" }, { "/": "/pair/code/" }] },
        ],
      },
    });
    expect(appleAppSiteAssociation(base)).toEqual(aasa);
  }, 60_000);

  test("the Android file names both packages with their certificate fingerprints once one is known, and nothing before", async () => {
    const r = await build("unreleased", { state: "unreleased" });
    // No fingerprint known yet: the file is an empty list, so Android opens the /pair/ page and nothing false is claimed.
    expect(base.phones.androidSha256).toEqual([]);
    expect(JSON.parse(readFileSync(join(r.out, ".well-known", "assetlinks.json"), "utf8"))).toEqual([]);
    const known = await buildSite({ out: join(root, "known"), config: filled });
    const links = JSON.parse(readFileSync(join(known.out, ".well-known", "assetlinks.json"), "utf8"));
    expect(links.map((l: { target: { package_name: string } }) => l.target.package_name)).toEqual(["com.waifucave.moss.android", "com.waifucave.moss.code.android"]);
    for (const l of links) {
      expect(l.relation).toEqual(["delegate_permission/common.handle_all_urls"]);
      expect(l.target.namespace).toBe("android_app");
      expect(l.target.sha256_cert_fingerprints).toEqual([REAL]);
    }
    expect(assetLinks(filled)).toEqual(links);
    expect(checkSite(known.out).problems).toEqual([]);
  }, 60_000);

  test("the QR the environments show points at this site, at each app's own path (the environment's and the site's lists agree)", () => {
    expect(PAIR_LINK_BASE).toBe(`https://${PAIR_HOST}/pair/`);
    expect(PAIR_APPS.map((a) => a.app)).toEqual(PHONE_APPS.map((a) => a.key));
    expect(PAIR_APPS.map((a) => a.name)).toEqual(PHONE_APPS.map((a) => a.name));
  });

  test("the Apple team is the one MOSS's Mac apps are signed by", () => {
    expect(base.phones.appleTeamId).toBe(MOSS_TEAM_ID);
  });

  test("both pairing pages have no script at all, name their own app, and are left out of search", async () => {
    for (const key of ["unreleased", "released"] as const) {
      const r = await build(key, { state: key });
      for (const app of PHONE_APPS) {
        const page = read(r, `/pair/${app.key}/`);
        expect(page.toLowerCase()).not.toContain("<script");
        expect(page).toContain(`<h1>Pair this phone with ${app.name}</h1>`);
        expect(page).toContain('<meta name="robots" content="noindex">');
        // Nothing here reads the address's fragment: no code, no handler, no form.
        expect(page).not.toMatch(/location|hash|\bon[a-z]+=|<form|pair:1:/i);
      }
      expect(checkSite(r.out).problems).toEqual([]);
    }
  }, 60_000);

  test("served as the Worker serves them: the two files as application/json, the page behind its trailing slash", async () => {
    const r = await build("unreleased", { state: "unreleased" });
    const s = serveSite(r.out);
    try {
      for (const path of ["/.well-known/apple-app-site-association", "/.well-known/assetlinks.json"]) {
        const res = await fetch(s.url + path);
        expect([path, res.status, res.headers.get("content-type")]).toEqual([path, 200, "application/json"]);
        expect(() => JSON.parse(readFileSync(join(r.out, ...path.split("/").filter(Boolean)), "utf8"))).not.toThrow();
        expect(await res.json()).toBeTruthy();
      }
      const shown = await fetch(`${s.url}/pair/moss/`);
      expect([shown.headers.get("cache-control"), shown.headers.get("referrer-policy")]).toEqual(["no-store", "no-referrer"]);
      const bare = await fetch(`${s.url}/pair/moss`, { redirect: "manual" });
      expect([bare.status, bare.headers.get("location")]).toEqual([307, "/pair/moss/"]);
      const page = await fetch(`${s.url}/pair/code/`);
      expect(page.status).toBe(200);
      expect(await page.text()).toContain("Pair this phone with MOSS Code");
    } finally {
      s.stop();
    }
  }, 60_000);

  test("what MOSS says of itself to a service it signs in to is served at the address the engine names, as JSON", async () => {
    const r = await build("unreleased", { state: "unreleased" });
    const { hostname, pathname } = new URL(MOSS_MCP_CLIENT_METADATA_URL);
    expect([hostname, JSON.parse(readFileSync(join(r.out, pathname), "utf8"))]).toEqual(["moss.waifucave.com", MOSS_MCP_CLIENT_DOCUMENT]);
    expect(MOSS_MCP_CLIENT_DOCUMENT.client_id).toBe(MOSS_MCP_CLIENT_METADATA_URL);
  });

  test("a file that claims the other app's path, a missing file or a script in a pairing page is refused", async () => {
    const r = await build("unreleased", { state: "unreleased" });
    const dir = join(root, "pairing-refused");
    const { cpSync } = await import("node:fs");
    cpSync(r.out, dir, { recursive: true });
    expect(pairingProblems(dir)).toEqual([]);
    const aasaFile = join(dir, ".well-known", "apple-app-site-association");
    const good = readFileSync(aasaFile, "utf8");
    writeFileSync(aasaFile, good.replace('"/pair/moss/"', '"/pair/code/"'));
    expect(pairingProblems(dir).join("\n")).toContain("claims");
    writeFileSync(aasaFile, "{ not json");
    expect(pairingProblems(dir).join("\n")).toContain("not valid JSON");
    writeFileSync(aasaFile, good);
    rmSync(join(dir, ".well-known", "assetlinks.json"));
    expect(pairingProblems(dir).join("\n")).toContain("assetlinks.json is missing");
    const pageFile = join(dir, "pair", "moss", "index.html");
    writeFileSync(pageFile, readFileSync(pageFile, "utf8").replace("</main>", "<script>1</script></main>"));
    expect(pairingProblems(dir).join("\n")).toContain("has a <script>");
    writeFileSync(join(dir, "_headers"), "/*\n  Referrer-Policy: no-referrer\n");
    expect(pairingProblems(dir).join("\n")).toContain("isn't served as application/json");
    expect(pairingProblems(dir).join("\n")).toContain("no-store");
  }, 60_000);

  test("a value that isn't real never ships: a placeholder is left out of the files, and the check fails if one is in a file", async () => {
    const stand = { ...base, phones: { ...base.phones, appleTeamId: "REPLACE_WITH_APPLE_TEAM_ID", androidSha256: ["REPLACE_WITH_ANDROID_SIGNING_SHA256"] } };
    expect(configProblem(stand)).toBeUndefined();
    expect(placeholdersIn(stand).length).toBe(2);
    // Both files name no app; a released build passes, and the Camera opens the /pair/ page on each phone.
    const released = await buildSite({ out: join(root, "stand"), config: withSwitches(stand, { state: "released" }) });
    expect(JSON.parse(readFileSync(join(released.out, ".well-known", "apple-app-site-association"), "utf8"))).toEqual({ applinks: { details: [] } });
    expect(JSON.parse(readFileSync(join(released.out, ".well-known", "assetlinks.json"), "utf8"))).toEqual([]);
    expect(placeholderProblems(released.out)).toEqual([]);
    expect(checkSite(released.out).problems).toEqual([]);
    // And a placeholder written into either file is caught.
    const aasa = join(released.out, ".well-known", "apple-app-site-association");
    const original = readFileSync(aasa, "utf8");
    writeFileSync(aasa, original.replace("[]", '[{"appIDs":["REPLACE_WITH_APPLE_TEAM_ID.com.waifucave.moss.ios"]}]'));
    expect(placeholderProblems(released.out).join("\n")).toContain("REPLACE_WITH_APPLE_TEAM_ID");
    expect(checkSite(released.out).problems.join("\n")).toContain("a placeholder must never ship");
    writeFileSync(aasa, original);
    // With real values both files name both apps.
    const real = await buildSite({ out: join(root, "filled"), config: withSwitches(filled, { state: "released" }) });
    expect(placeholdersIn(filled)).toEqual([]);
    expect(placeholderProblems(real.out)).toEqual([]);
    expect(checkSite(real.out).problems).toEqual([]);
  }, 60_000);

  test("site.json's phones: a team id that isn't ten characters or a fingerprint that isn't 32 bytes is named", () => {
    expect(configProblem({ ...base, phones: { ...base.phones, appleTeamId: "abc" } })).toContain("phones.appleTeamId");
    expect(configProblem({ ...base, phones: { ...base.phones, androidSha256: ["AB:CD"] } })).toContain("phones.androidSha256");
    expect(configProblem({ ...base, phones: { ...base.phones, androidSha256: [] } })).toBeUndefined();
    expect(configProblem(filled)).toBeUndefined();
  });
});

describe("site.json", () => {
  test("the committed switches are valid, and a wrong one is named", () => {
    expect(configProblem(base)).toBeUndefined();
    // The version is the repository's own; site.json holds none.
    expect(base.release.version).toBe(readFileSync(join(REPO_ROOT, "VERSION"), "utf8").trim());
    expect(readFileSync(join(SITE_DIR, "site.json"), "utf8")).not.toContain('"version"');
    expect(configProblem({ ...base, release: { ...base.release, state: "soon" } })).toContain("release.state");
    expect(configProblem({ ...base, repository: "https://example.com/x" })).toContain("repository");
  });
});

describe("the docs' search index in the page", () => {
  test("is fetched once and kept; a fetch that failed is made again at the next search", async () => {
    let asked = 0;
    const answers: (() => Promise<string[]>)[] = [async () => { throw new Error("offline"); }, async () => ["install"], async () => ["never asked"]];
    const index = keptOnceHad(() => answers[asked++]!());
    expect(await index()).toBeUndefined();
    expect(await index()).toEqual(["install"]);
    expect(await index()).toEqual(["install"]);
    expect(asked).toBe(2);
    // Two searches typed at once share one request.
    let both = 0;
    const shared = keptOnceHad(async () => ++both);
    expect(await Promise.all([shared(), shared()])).toEqual([1, 1]);
  });

  test("the page's script uses it, and takes an answer that isn't the index for a failure", () => {
    const script = readFileSync(join(SITE_DIR, "src", "client", "main.ts"), "utf8");
    expect(script).toContain("keptOnceHad(async () => {");
    expect(script).not.toContain(".catch(() => { index = []; })");
  });
});

describe("removing MOSS, as the page says", () => {
  const appWords: Record<string, string> = JSON.parse(readFileSync(join(REPO_ROOT, "apps", "moss", "src", "window", "locales", "en.json"), "utf8")).strings;
  const page = readFileSync(join(SITE_DIR, "content", "docs", "uninstall.md"), "utf8");
  // The Homebrew casks' lines are checked by reading them, not here: CI's map runs no site test when the cask templates change.

  test("`autostart remove` takes away the login start the page names, through the engine's own login code (the OS faked)", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "site-uninstall-"));
    try {
      const calls: string[] = [];
      const os: LoginOsDeps = {
        register: async () => { calls.push("register"); return true; },
        unregister: async () => { calls.push("unregister"); },
        query: async () => (calls.at(-1) === "register" ? "on" : "absent"),
      };
      const home = join(tmp, ".moss");
      const spec = { os: "darwin" as const, bin: engineBinaryPath(home, "darwin"), home, logsDir: join(home, "logs"), profile: "dist" as const, homedir: tmp };
      const on = await loginEnable(spec, os);
      expect(on.unitPath).toBe(join(tmp, "Library", "LaunchAgents", "com.waifucave.moss.core.plist"));
      expect(existsSync(on.unitPath!)).toBe(true);
      const off = await loginRemove(spec, os);
      expect([off.state, existsSync(on.unitPath!), calls.includes("unregister")]).toEqual(["not-installed", false, true]);
      expect((await loginStatus(spec, os)).state).toBe("not-installed");
      expect(page).toContain("`~/Library/LaunchAgents/com.waifucave.moss.core.plist`");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
    // What the command prints, as the page quotes it: the CLI's own line (main.ts runs the stop and the remove above).
    const main = readFileSync(join(REPO_ROOT, "packages", "cli", "src", "main.ts"), "utf8");
    expect(main).toContain("console.log(`autostart removed (${spec.profile}); the daemon: ${stopped}`);");
    expect(page).toContain("`autostart removed (dist); the daemon:`");
  });

  test("the engine's own copy is where the page runs it from, on every system", () => {
    expect(engineBinaryPath("~/.moss", "darwin")).toBe("~/.moss/bin/daemon/moss-core");
    expect(engineBinaryPath("~/.moss", "linux")).toBe("~/.moss/bin/daemon/moss-core");
    expect(page).toContain("`~/.moss/bin/daemon/moss-core autostart remove`");
    expect(engineBinaryPath("%USERPROFILE%\\.moss", "win32").replaceAll("/", "\\")).toBe("%USERPROFILE%\\.moss\\bin\\daemon\\moss-core.exe");
    expect(page).toContain("`%USERPROFILE%\\.moss\\bin\\daemon\\moss-core.exe autostart remove`");
  });

  test("Erase everything, and what it leaves, in the engine's and the app's own words", () => {
    const src = (...p: string[]) => readFileSync(join(REPO_ROOT, ...p), "utf8");
    const outcome = src("apps", "moss", "src", "main", "erase-outcome.ts");
    for (const said of ["MOSS is starting fresh on this environment.", "MOSS couldn't erase everything."]) {
      expect(outcome).toContain(`"${said}"`);
      expect(page).toContain(`**${said}**`);
    }
    // Every kept item but the previous app's folder (its name is an old one, never on the site) is on the page.
    const keeps = /export const ERASE_KEEPS = \[([\s\S]*?)\] as const;/.exec(src("packages", "core", "src", "deletion", "erase-home.ts"))![1]!;
    expect(keeps).toContain("the apps' own folders: their browser cookies and the key that signs your approvals");
    expect(page).toContain("the apps' own folders: their browser cookies and the key that signs your approvals");
    expect(page).toContain("files your bots or agents wrote outside MOSS's folder");
    expect(keeps).toContain("files your bots or agents wrote outside MOSS's folder");
    expect(src("packages", "core", "src", "deletion", "erase-command.ts")).toContain('export const ERASE_WORD = "ERASE"');
    expect(page).toContain("`moss erase`");
    expect(src("plugins", "moss", "plugins", "settings", "client", "strings.ts")).toContain('get eraseEverything() { return t("moss.settings.eraseEverything"); }');
    expect(JSON.parse(src("plugins", "moss", "plugins", "settings", "locales", "en.json")).strings["moss.settings.eraseEverything"]).toBe("Erase everything");
  });

  test("deleting, as the archiving page says it", () => {
    const src = (...p: string[]) => readFileSync(join(REPO_ROOT, ...p), "utf8");
    const archiving = readFileSync(join(SITE_DIR, "content", "docs", "archiving.md"), "utf8");
    const settings = src("apps", "moss", "src", "window", "settings", "SettingsPage.tsx");
    // A bot's own settings are its panel (bots/BotPanel.tsx); the archived bots are a tab of Settings.
    const panel = src("apps", "moss", "src", "window", "bots", "BotPanel.tsx");
    expect(panel).toContain('>{windowText("moss.bots.deleteTheConversationWith")} {rec.name}</button>');
    expect(panel).toContain('>{windowText("moss.bots.delete")} {rec.name}</button>');
    expect(settings).toContain('title: windowText("moss.bots.archivedBots")');
    expect(appWords["moss.bots.deleteTheConversationWith"]).toBe("Delete the conversation with");
    expect(appWords["moss.bots.delete"]).toBe("Delete");
    expect(appWords["moss.bots.archivedBots"]).toBe("Archived bots");
    expect(src("packages", "core", "src", "deletion", "session-rpc.ts")).toContain('"Your other environments keep their copies until you delete it there too. This environment never takes them back."');
    expect(archiving).toContain("Your other environments keep their copies until you delete it there too, and this environment never takes them back.");
    expect(src("packages", "cli", "src", "delete-cli.ts")).toContain('export const DELETE_WORD = "DELETE"');
    expect(archiving).toContain("after you type DELETE");
  });

  test("what the pages say of bots, routines and agents is what the engine and the plugins do", () => {
    const doc = (name: string) => readFileSync(join(SITE_DIR, "content", "docs", `${name}.md`), "utf8");
    const repo = (...parts: string[]) => readFileSync(join(REPO_ROOT, ...parts), "utf8");
    // Among bots only MOSS changes settings: no page offers that choice for another bot.
    expect(repo("packages", "core", "src", "settings-list", "bot-tools.ts")).toContain("No other bot can be given that access.");
    expect(doc("first-bot")).not.toContain("choose whether it can");
    expect(doc("first-bot")).toContain("no other bot can be given that");
    // A routine's level is never above the environment's: a higher one in its file is ignored, as the routines page says.
    expect(repo("packages", "core", "src", "routines", "engine.ts")).toContain("return want === undefined || levelAbove(want, computer) ? computer : want;");
    expect(doc("first-bot")).not.toContain("A higher level needs your approval");
    expect(doc("first-bot")).toContain("a higher one is ignored");
    // The manifest printed as OpenCode's is the one that ships, and each agent's program is started as its plugin starts it.
    const shipped = (agent: string) => JSON.parse(repo("plugins", "moss", "plugins", `agent-${agent}`, "moss.json")) as { description: string; contributes: { agentBackends: { command: string; args: string[] }[] } };
    expect(doc("moss-code")).toContain(`"description": ${JSON.stringify(shipped("opencode").description)},`);
    const agy = shipped("antigravity").contributes.agentBackends[0]!;
    expect(doc("moss-code")).toContain(`| Antigravity CLI | \`${[agy.command, ...agy.args].join(" ")}\` |`);
    // The button that adds a folder, by the name MOSS Code gives it.
    const label = (JSON.parse(repo("plugins", "moss", "plugins", "plugin-index", "locales", "en.json")) as { strings: Record<string, string> }).strings["moss.plugin-index.addFrom.folder"];
    expect(doc("wrapping")).toContain(`**Add**, **${label}**, as`);
  });

  test("a bot's settings by tab, as the first-bot page says them", () => {
    const panel = readFileSync(join(REPO_ROOT, "apps", "moss", "src", "window", "bots", "BotPanel.tsx"), "utf8");
    const page = readFileSync(join(SITE_DIR, "content", "docs", "first-bot.md"), "utf8");
    expect(panel).toContain('export const BOT_TABS = ["model", "visual-answers", "routines", "local-network", "instructions", "memory", "archive"] as const;');
    const titles = { model: "Model", "visual-answers": "Visual answers", routines: "Routines", "local-network": "Local network", instructions: "Instructions", memory: "Memory", archive: "Archive and delete" };
    for (const [tab, title] of Object.entries(titles)) {
      const key = `moss.bots.bot_tab_titles.${tab}`;
      expect(panel).toContain(`get ${tab.includes("-") ? JSON.stringify(tab) : tab}() { return windowText("${key}"); }`);
      expect(appWords[key]).toBe(title);
    }
    // The look and the name are a page of their own since the design of 2026-12-24.
    expect(page).toContain("Press the bot's name at the top of its conversation to change its [look](/docs/faces/) and its name.");
    expect(page).toContain("Each open starts on **Model**");
    expect(page).toContain("**Model**, **Visual answers**, **Routines**, **Local network**, **Instructions**, **Memory**, and **Archive and delete**. Below a thin line, each plugin that has settings for a bot adds a tab of its own");
    expect(readFileSync(join(SITE_DIR, "content", "docs", "archiving.md"), "utf8")).toContain("the **Archive and delete** tab");
  });

  test("a local model server, as the setup page says it", () => {
    const guide = readFileSync(join(REPO_ROOT, "apps", "moss", "src", "window", "setup", "SetupGuide.tsx"), "utf8");
    const setup = readFileSync(join(SITE_DIR, "content", "docs", "setup.md"), "utf8");
    expect(guide).toContain('get checkAgain() { return windowText("moss.bots.guide.checkAgain"); }');
    expect(guide).toContain('windowText("moss.bots.guide.localStopped", { name })');
    expect(appWords["moss.bots.guide.checkAgain"]).toBe("Check again");
    expect(appWords["moss.bots.guide.localStopped"]).toBe("{name} isn't running: start it, then check again.");
    expect(setup).toContain("press **Check again**");
    expect(readFileSync(join(REPO_ROOT, "packages", "core", "src", "setup-state.ts"), "utf8")).toContain("A local server that answers is a provider the person has");
  });

  test("the keys are where the page says", () => {
    expect(keychainService("dist")).toBe("com.waifucave.moss.core");
    const store = readFileSync(join(REPO_ROOT, "packages", "core", "src", "secrets", "moss-secret-store.ts"), "utf8");
    expect(store).toContain("vault(`${o.service}.key`)");
    expect(page).toContain("`com.waifucave.moss.core.key`");
    expect(page).toContain("`~/.moss/secrets.enc`");
  });
});

describe("the reference pages name what the SDK and the engine really have", () => {
  const doc = (slug: string) => readFileSync(join(SITE_DIR, "content", "docs", `${slug}.md`), "utf8");
  const named = (page: string) => new Set([...page.matchAll(/`([A-Za-z$][A-Za-z0-9.$]*)`/g)].map((m) => m[1]!));

  test("the manifest page names every field of moss.json, and none it hasn't", () => {
    const page = named(doc("manifest"));
    const top = Object.keys(ManifestSchema.shape);
    for (const k of top) expect([k, page.has(k)]).toEqual([k, true]);
    // The retired `bot` point is left out on purpose: bots are made in the app.
    for (const k of CORE_CONTRIBUTION_KEYS.filter((k) => k !== "bot")) expect([k, page.has(k)]).toEqual([k, true]);
    for (const k of Object.keys(SettingSchema.shape)) expect([k, page.has(k)]).toEqual([k, true]);
    const host = (ManifestSchema.shape.host.unwrap() as unknown as { shape: Record<string, unknown> }).shape;
    for (const k of Object.keys(host)) expect([k, page.has(k)]).toEqual([k, true]);
  });

  test("the agent page names every field of an agentBackends entry", () => {
    const page = named(doc("agent-plugin"));
    for (const k of Object.keys(AgentBackendSchema.shape).filter((k) => k !== "handler" && k !== "declares")) expect([k, page.has(k)]).toEqual([k, true]);
    expect(AgentBackendSchema.shape.protocol.options).toContain("acp");
  });

  test("the window page lists every spot the catalog has, and the fields a theme and a ui entry take", () => {
    const text = doc("window-parts");
    const rows = new Set([...text.matchAll(/^\| `([a-z.]+)` \|/gm)].map((m) => m[1]!));
    const spots = SPOTS.map((s) => s.name);
    for (const name of spots) expect([name, rows.has(name)]).toEqual([name, true]);
    for (const name of rows) if (name.includes(".") || spots.includes(name)) expect([name, spots.includes(name)]).toEqual([name, true]);
    const page = named(text);
    for (const k of ["appearance", "tokens", "dark", "css", "fonts", "icons"]) expect([k, k in ThemeSchema.shape, page.has(k)]).toEqual([k, true, true]);
    for (const k of ["spot", "key", "id", "style", "hide", "target", "component", "web", "order", "when"]) expect([k, k in UiSchema.shape, page.has(k)]).toEqual([k, true, true]);
    const composer = SPOTS.find((s) => s.name === "composer.action")!.doc;
    for (const key of ["attach", "model", "level", "send", "stop"]) expect(composer).toContain(`\`${key}\``);
  });

  test("the environments page's server commands are the ones the engine has", () => {
    // Read from the source, not imported: server-install.ts imports the whole engine, which the site's typecheck doesn't take.
    const SERVER_USAGE = /export const SERVER_USAGE = "([^"]+)"/.exec(readFileSync(join(REPO_ROOT, "packages", "cli", "src", "server-install.ts"), "utf8"))![1]!;
    expect(SERVER_USAGE).toContain("server install");
    expect(SERVER_USAGE).toContain("server uninstall");
    const page = doc("computers");
    expect(page).toContain("server install\n");
    expect(page).toContain("~/.moss/bin/daemon/moss-core server uninstall");
    expect(engineBinaryPath("~/.moss", "linux")).toBe("~/.moss/bin/daemon/moss-core");
  });
});

describe("the sandbox page's levels", () => {
  test("say of each level what the engine does at it, and no page says that every command is sandboxed", () => {
    const docs = join(SITE_DIR, "content", "docs"), page = readFileSync(join(docs, "sandbox.md"), "utf8");
    const names = { "read-only": "Read only", ask: "Ask before every action", "ask-risky": "Ask before risky actions", "accept-edits": "Ask before risky actions, edits allowed", automatic: "Fully automatic" } as const;
    const rows = new Map([...page.matchAll(/^\| \*\*([^*]+)\*\*[^|]*\| ([^|]+) \|$/gm)].map((m) => [m[1]!, m[2]!]));
    for (const level of LEVELS) expect([level, /^(No sandbox|The same)/.test(rows.get(names[level]) ?? "")]).toEqual([level, opensAt(level)]);
    const every = /(every|each) (shell )?command a bot runs (goes|runs)|commands? (inside|in) (a|its|the) sandbox at every level|works on its own inside its sandbox/i;
    for (const f of readdirSync(docs)) expect([f, every.test(readFileSync(join(docs, f), "utf8"))]).toEqual([f, false]);
    expect(every.test(readFileSync(join(SITE_DIR, "src", "landing.ts"), "utf8"))).toBe(false);
  });
});

describe("the sandbox page's network sentence", () => {
  test("holds in the fence's code on every system", () => {
    const src = (...p: string[]) => readFileSync(join(REPO_ROOT, "packages", "core", "src", ...p), "utf8");
    const page = readFileSync(join(SITE_DIR, "content", "docs", "sandbox.md"), "utf8");
    // A bot's sandbox settings never carry a network key, at any level (the runtime then denies the whole network).
    expect(src("fence", "sandbox-settings.ts")).toContain("const { network: _never, ...out } = sandboxSettingsOf(");
    // MOSS's own fenced process: Seatbelt denies the network, bubblewrap takes a network namespace of its own.
    expect(src("fence", "macos-profile.ts")).toContain('lines.push("(deny network*)");');
    expect(src("fence", "linux-bwrap.ts")).toContain('"--unshare-net"');
    // Windows: setup installs only the escape account network-open (no command runs as it now); a pool account's filters permit loopback and nothing else (the page says
    // so, and says who can reach a bot's local port), and a pool account whose filters keep loopback closed isn't ready.
    const win = src("fence", "win-sandbox.ts");
    expect(win).toContain('...(o.networkOpen === true ? ["--network-open"] : [])');
    expect(win).toContain('...(o.allowLoopback === true ? ["--allow-loopback"] : [])');
    expect(win).toContain("if (wfp.allowLoopback !== wantLoopback) return no(");
    expect(page).toContain("except to your own environment's loopback address (127.0.0.1 and ::1)");
    expect(page).toContain("other bots' commands, can reach it too");
    // No grant gives a command the network.
    expect(src("approvals", "request-access.ts")).toContain("Network access for shell commands isn't available yet");
    expect(page).toContain("No folder or saved rule opens the network to a sandboxed command");
  });
});
