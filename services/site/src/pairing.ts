// Opening a pairing link from the phone's own Camera: what the site holds for it. The computer shows a QR whose text is
// `https://moss.waifucave.com/pair/moss#<the pairing code>` (or `/pair/code#...` for MOSS Code). The code is in the
// FRAGMENT, which a browser never sends to any server, so it reaches neither this site nor a log.
//
//   * `/.well-known/apple-app-site-association` and `/.well-known/assetlinks.json`: the two files that let iOS and Android
//     hand such a link to the right app. Each app claims only its own path.
//   * `/pair/moss/` and `/pair/code/`: the page a person sees when the app isn't on the phone. It has no script, so it can't
//     read the fragment, and it doesn't print it.
import { isPlaceholder, type SiteConfig } from "./config";
import { html, type Html } from "./html";

export const PAIR_HOST = "moss.waifucave.com";

export interface PhoneApp {
  /** The part of the link's path: /pair/<key>. */
  key: "moss" | "code";
  name: string;
  /** The iPhone app's bundle id and the Android app's package. */
  ios: string;
  android: string;
}

export const PHONE_APPS: readonly PhoneApp[] = [
  { key: "moss", name: "MOSS", ios: "com.waifucave.moss.ios", android: "com.waifucave.moss.android" },
  { key: "code", name: "MOSS Code", ios: "com.waifucave.moss.code.ios", android: "com.waifucave.moss.code.android" },
];

export const pairPath = (app: PhoneApp): string => `/pair/${app.key}`;

export const AASA_PATH = "/.well-known/apple-app-site-association";
export const ASSETLINKS_PATH = "/.well-known/assetlinks.json";

/** The iPhone file: each app's id with its own path only (with and without the trailing slash the Worker adds). No query or
 *  fragment is matched on, so the code in the fragment never matters to it. */
export function appleAppSiteAssociation(config: SiteConfig): unknown {
  const team = config.phones.appleTeamId;
  // A team id that isn't real never ships: with none, the file names no app, and the Camera opens the /pair/ page instead.
  if (isPlaceholder(team)) return { applinks: { details: [] } };
  return {
    applinks: {
      details: PHONE_APPS.map((a) => ({
        appIDs: [`${team}.${a.ios}`],
        components: [{ "/": pairPath(a) }, { "/": `${pairPath(a)}/` }],
      })),
    },
  };
}

/** The Android file: each package with the fingerprint(s) of the certificate that signs it. */
export function assetLinks(config: SiteConfig): unknown {
  const prints = config.phones.androidSha256.filter((f) => !isPlaceholder(f));
  // With no certificate fingerprint known, the file names no app (a list with nothing in it), and the Camera opens the /pair/ page.
  if (prints.length === 0) return [];
  return PHONE_APPS.map((a) => ({
    relation: ["delegate_permission/common.handle_all_urls"],
    target: { namespace: "android_app", package_name: a.android, sha256_cert_fingerprints: prints },
  }));
}

/** The values still standing in for the owner's own (the Apple team, the Android certificate): they are left out of the files. */
export function placeholdersIn(config: SiteConfig): string[] {
  return [config.phones.appleTeamId, ...config.phones.androidSha256].filter(isPlaceholder);
}

/** The page at /pair/<key>/: for a phone that opened the link without the app. Plain text and links, no script, and it never
 *  names or shows what follows the # in the address. */
export function pairPage(app: PhoneApp, config: SiteConfig): { title: string; description: string; body: Html } {
  const other = PHONE_APPS.find((a) => a.key !== app.key)!;
  return {
    title: `Pair this phone with ${app.name}: MOSS`,
    description: `A pairing link from ${app.name} on your computer. Open ${app.name} on your phone and scan the code again.`,
    body: html`<section class="wrap lost" data-pair-page="${app.key}">
<h1>Pair this phone with ${app.name}</h1>
<p class="lead">This link came from the pairing code that ${app.name} shows on your computer. It opens in the ${app.name} app on your phone. You're seeing this page because the app didn't open.</p>
<h2>If you have the app</h2>
<p>Open ${app.name} on your phone and scan the code on your environment again, with the scanner inside the app. On Android you can also paste the code into the field under the scanner. Then check that the same four words show on both screens.</p>
<h2>If you don't have it yet</h2>
<p>MOSS is an app where you talk to AI bots that do things on your computer. The phone apps, MOSS and MOSS Code for iPhone and Android, put your bots, your sessions and your cards in your pocket. They aren't in the app stores yet: <a href="/docs/phones/">the phone apps</a> says what they do, and <a href="${config.repository}">the project's page</a> has the news.</p>
<p>This page doesn't read or keep the code in the link: the part after the # stays on your phone and goes to no server. The code stops working after a few minutes either way.</p>
<p>Pairing ${other.name} instead? Choose ${other.name} on your environment's pairing screen and scan that code.</p>
<div class="actions"><a class="button" href="/docs/phones/">About the phone apps</a><a class="button button--quiet" href="/">Go to the start</a></div>
</section>`,
  };
}
