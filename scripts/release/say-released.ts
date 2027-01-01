// The day a release is public: what the repository and the site say about it, changed in one step. It changes files of this checkout and nothing else; the
// change is then committed, and the site deployed, as ever (docs/release-by-hand.md, "The day of the beta").
//
//   bun scripts/release/say-released.ts --from <folder>[,<folder>…] [--channel beta|latest]
//       the computers' apps: each installer's size into services/site/sizes.json, site.json's release switch, and the README, which says until then that
//       there is no release
//   bun scripts/release/say-released.ts --phones --from <the folder sign-release.sh wrote> --android-sha256 <fingerprint> [--testflight-moss <link>] [--testflight-code <link>]
//       the phones' apps: the APKs' sizes, their certificate's fingerprint and the TestFlight links, and site.json's phone switch. An app without a link
//       says "Not out yet" on the site; the same command gives it one later. The README stops saying that the phone apps are being built.
//
// `--from` names the folders with the release's own files, for the version VERSION names.
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { androidApkName, APP_KEYS, installersOf, RELEASE_OSES } from "./artifacts";
import { parseChannel, type Channel } from "./lib";

export interface Sizes { version: string; files: Record<string, number> }

export const desktopFiles = (version: string): string[] => RELEASE_OSES.flatMap((os) => installersOf(version, os)).filter((n) => !n.endsWith(".zip"));
export const phoneFiles = (version: string): string[] => APP_KEYS.map((a) => androidApkName(a, version));

/** `before` with the size of each of `names`, as `dirs` hold them; every one has to be there. What is known of the same version stays. */
export function withSizes(version: string, names: readonly string[], dirs: readonly string[], before: Sizes): Sizes {
  const files: Record<string, number> = before.version === version ? { ...before.files } : {}, missing: string[] = [];
  for (const name of names) {
    const at = dirs.map((d) => join(d, name)).find((p) => existsSync(p));
    if (at === undefined) missing.push(name);
    else files[name] = statSync(at).size;
  }
  if (missing.length > 0) throw new Error(`not in ${dirs.join(", ")}: ${missing.join(", ")}`);
  return { version, files: Object.fromEntries(Object.entries(files).sort(([a], [b]) => (a < b ? -1 : 1))) };
}

const DOWNLOAD = "https://moss.waifucave.com/#download", GUIDE = "services/site/content/docs/install.md";
/** What the README says before the first release, and what in its place from then on. */
export const README_WORDS: readonly { before: string; after: (beta: boolean) => string }[] = [
  {
    before: `> **In development.** There is no public release yet. The first one will bring both desktop apps. The [installation guide](${GUIDE}) has the system requirements, and [CONTRIBUTING.md](CONTRIBUTING.md) says how to build from source.`,
    after: (beta) => `> ${beta ? "**This is a beta.** " : ""}[Download MOSS and MOSS Code](${DOWNLOAD}) for macOS, Windows and Linux.${beta ? " Some things will break: [tell us](https://github.com/waifucave/moss/issues) when they do." : ""} The [installation guide](${GUIDE}) has the system requirements, and [CONTRIBUTING.md](CONTRIBUTING.md) says how to build from source.`,
  },
  {
    before: "1. Follow [First build](CONTRIBUTING.md#first-build), then run `bun run dev:moss` to open the bots app as **MOSS Dev**. It starts the development engine if needed and keeps its data separate from your installed apps. See [Running MOSS in development](CONTRIBUTING.md#running-moss-in-development) for macOS signing and MOSS Code.",
    after: () => `1. [Download](${DOWNLOAD}) MOSS, MOSS Code or both, and [install](${GUIDE}) them. To build them yourself, start at [First build](CONTRIBUTING.md#first-build).`,
  },
];

const RUNS_ON = "They run on macOS, Windows and Linux", ONE_ENGINE = "Use one or both: on each environment they share one engine, which keeps working when you close the window.";
/** The README's first paragraph on the phones, by site.json's `phones.state`: what it says while their apps aren't out, and once they are. */
export const README_PHONES = {
  building: `${RUNS_ON}. ${ONE_ENGINE} The phone apps for iPhone and Android are still being built.`,
  out: `${RUNS_ON}, and on iPhone and Android. ${ONE_ENGINE}`,
};

export function readmePhones(readme: string, out: boolean): string {
  const now = [README_PHONES.building, README_PHONES.out].find((t) => readme.includes(t));
  if (now === undefined) throw new Error("the README's first paragraph no longer says where the apps run as scripts/release/say-released.ts holds it");
  return readme.replace(now, out ? README_PHONES.out : README_PHONES.building);
}

/** The README once there is a release. One that says so already stays as it is, but for the word beta. */
export function readmeReleased(readme: string, beta: boolean): string {
  return README_WORDS.reduce((text, w) => {
    const now = [w.before, w.after(true), w.after(false)].find((t) => text.includes(t));
    if (now === undefined) throw new Error(`the README no longer says: ${w.before.slice(0, 60)}… (scripts/release/say-released.ts holds its words)`);
    return text.replace(now, w.after(beta));
  }, readme);
}

interface SiteJson { release: { state: string; beta: boolean }; phones: { state: string; apple: { moss: string; code: string }; androidSha256: string[] } }
/** A site.json text with `change` made, its comments and order kept. */
export function siteWith(text: string, change: (s: SiteJson) => void): string {
  const site = JSON.parse(text) as SiteJson;
  change(site);
  return `${JSON.stringify(site, null, 2)}\n`;
}

export function main(argv: readonly string[], root: string): number {
  const value = (k: string): string | undefined => { const i = argv.indexOf(k); return i < 0 ? undefined : argv[i + 1]; };
  const at = (...p: string[]): string => join(root, ...p), site = at("services", "site", "site.json"), sizes = at("services", "site", "sizes.json"), readme = at("README.md");
  try {
    const version = readFileSync(at("VERSION"), "utf8").trim(), dirs = (value("--from") ?? "").split(",").filter(Boolean);
    if (dirs.length === 0) throw new Error("--from names the folders with the release's files");
    const before = JSON.parse(readFileSync(sizes, "utf8")) as Sizes;
    const write: [string, string][] = [];
    // The README says of the phones what site.json says once this step is through.
    const said = (text: string, siteText: string): string => readmePhones(text, (JSON.parse(siteText) as SiteJson).phones.state === "released");
    if (argv.includes("--phones")) {
      const print = value("--android-sha256")?.toUpperCase();
      if (print === undefined || !/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(print)) throw new Error("--android-sha256 is the certificate's fingerprint as sign-release.sh prints it: 32 pairs with colons");
      const links = { moss: value("--testflight-moss"), code: value("--testflight-code") };
      for (const l of Object.values(links)) if (l !== undefined && !/^https:\/\/testflight\.apple\.com\/join\/\w+$/.test(l)) throw new Error("a TestFlight link is https://testflight.apple.com/join/…");
      write.push([sizes, `${JSON.stringify(withSizes(version, phoneFiles(version), dirs, before), null, 2)}\n`]);
      const next = siteWith(readFileSync(site, "utf8"), (s) => {
        s.phones.state = "released";
        s.phones.androidSha256 = [print];
        for (const app of ["moss", "code"] as const) if (links[app] !== undefined) s.phones.apple[app] = links[app];
      });
      write.push([site, next]);
      write.push([readme, said(readFileSync(readme, "utf8"), next)]);
    } else {
      const channel: Channel = parseChannel(value("--channel") ?? "beta"), beta = channel === "beta";
      write.push([sizes, `${JSON.stringify(withSizes(version, desktopFiles(version), dirs, before), null, 2)}\n`]);
      const next = siteWith(readFileSync(site, "utf8"), (s) => { s.release.state = "released"; s.release.beta = beta; });
      write.push([site, next]);
      write.push([readme, said(readmeReleased(readFileSync(readme, "utf8"), beta), next)]);
    }
    for (const [path, text] of write) writeFileSync(path, text);
    console.log(`say-released: ${version}: ${write.map(([p]) => p.slice(root.length + 1)).join(", ")} changed; read the difference, commit it, then deploy the site`);
    return 0;
  } catch (e) {
    console.error(`say-released: ${(e as Error).message}`);
    return 1;
  }
}

if (import.meta.main) process.exit(main(process.argv.slice(2), join(dirname(fileURLToPath(import.meta.url)), "..", "..")));
