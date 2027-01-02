# moss.waifucave.com

The product's page and its docs: a static site built by Bun alone, with no dependency, into plain files that a Worker
with static assets, or any static host, serves at `/` and `/docs/`. Why it looks the way it does is in
[DESIGN.md](DESIGN.md).

## The switch

[`site.json`](site.json) holds the site's switches:

* `release.state`: `"unreleased"` shows "not released yet" and the repository; `"released"` shows a download button
  for each app, system and architecture, named by the release scripts' own artifact table
  (`scripts/release/artifacts.ts`) for the version in the repository's `VERSION`.
* `release.beta`: `true` while the release is a beta, which the page then says, with what it means for updates.
* [`sizes.json`](sizes.json): what each download weighs, which its button says. `scripts/release/say-released.ts` writes it from the release's own files, and sets the switches
  above and below with it. A site that says `"released"` isn't built without the size of every file it offers.
* `release.homebrew`, `release.winget`: `true` once the casks are in `waifucave/homebrew-moss` and the manifests in
  winget, which adds their install lines.
* `phones.state`, `phones.apple`, `phones.play`: the phone apps' part of the download area (`#phones`, where the Android app leads for a newer version).
  The APKs are at the release; an address that is empty is "Not out yet".
* `contact`: always empty. This repository is public, and who answers for MOSS is never written into it (the next section).

## Who answers for the privacy policy

The privacy policy, the page on deleting an account and the support page ([`content/legal/`](content/legal)) name the company that is responsible. It comes from a JSON file outside this repository,
which the environment variable `MOSS_SITE_CONTACT` names:

```json
{
  "name": "Example Maker Ltd",
  "address": "1 Sample Street\nSampletown",
  "email": "privacy@example.com",
  "since": "2030-01-02",
  "number": "SAMPLE-0042"
}
```

`since` is the day the policy holds from; each page writes it in its own language. `number`, the company's number in its register, can be left out. A new line in `address` is a new
line on the page. A site in a `released` state isn't built without `name`, `email` and `since`, and none is deployed without them. What is missing or wrong is said by the field's name,
never with what stands in it, and no log shows a value. Without the file, a draft says that the contact will follow.

The built pages in `dist/` do hold it. Git ignores that folder; don't attach it anywhere.

## Who a live talk goes through

A page that names the companies a person can talk through writes `{{talk-makers}}` in its sentence. The build puts in the names from every plugin here that fills
`moss.voice.conversations` ([`src/talk-makers.ts`](src/talk-makers.ts)), so a new one is on the page with its plugin.

## Commands

Run from this folder with the repository's Bun (`../../scripts/pinned-bun`):

| Command | What it does |
| :- | :- |
| `bun run build` | builds `dist/` |
| `bun run check` | builds, then fails on a broken link or anything loaded from another host, and prints each page's weight |
| `bun run deploy` | builds with the contact's file, checks, and deploys (the owner's, below) |
| `bun run serve` | serves `dist/` on 127.0.0.1:4321 the way the Worker does |
| `bun test` | builds both release states, checks them, checks the facts and words the page must and mustn't say, and checks the docs' sources exist |
| `bun scripts/render.ts --out <folder>` | pictures of every page at 390, 820 and 1440, light and dark, and contact sheets; a headless browser. On GitHub: the workflow `pictures.yml` with `systems=site`, `scenes=site-pages` draws the landing page and the pages with a picture |

## Where things are

* `src/landing.ts`: the page; `src/layout.ts`: the frame every page shares; `src/style/site.css`: the look;
  `src/client/main.ts`: the page's one script (the living faces, the docs' search).
* `content/outline.json`: every docs page, written or planned, with the files its facts come from;
  `content/docs/<slug>.md`: the pages written.
* `public/pictures/`: pictures of the apps with sample data, light and dark ([SOURCES.md](public/pictures/SOURCES.md)).
* The faces are the app's own: `packages/plugin-sdk/src/ui/faces/living-bots.js`, bundled in.

## Pairing links (a phone's own Camera)

The environment's pairing QR is `https://moss.waifucave.com/pair/moss#<code>` (`/pair/code#<code>` for MOSS Code). The code is in
the fragment, which no server sees. This site holds what makes the phone open it in the right app, and what it shows when the
app isn't there ([`src/pairing.ts`](src/pairing.ts); the built files are in `dist/`):

* `/.well-known/apple-app-site-association` (iPhone) and `/.well-known/assetlinks.json` (Android), made from `site.json`'s
  `phones` (the Apple team id and the Android signing certificate's SHA-256). `_headers` serves both as `application/json`.
* `/pair/moss/` and `/pair/code/`: a page with no script, for a phone that opened the link without the app.
* A value that isn't known is left out, never written: with no Apple team id (a `REPLACE_WITH_` placeholder) the Apple file names no
  app, and with no Android fingerprint (`phones.androidSha256` is empty until a release key exists) `assetlinks.json` is `[]`. The
  phone's Camera then opens the `/pair/` page. `bun run check` fails if a `REPLACE_WITH_` string is in either file.
* After a deploy: `curl -sI https://moss.waifucave.com/.well-known/apple-app-site-association` must answer 200 with
  `content-type: application/json` (the same for `assetlinks.json`): Cloudflare serves a file with no extension as it is told.

## What MOSS says of itself when it signs in

`/oauth-client.json` ([`public/oauth-client.json`](public/oauth-client.json)) is MOSS's description for services that read who asks at an address: they show its
name to the person and send the sign-in back only where it says. The engine names this address in every such sign-in
(`packages/core/src/agent/mcp/client-document.ts`; a row holds the two equal), so it must stay served, and its address never changes.

## Sentences that wait on other work

A docs sentence that describes work not merged yet ends with a mark in its Markdown, `<!-- pending: <what> -->`, where
`<what>` is one of `PENDING_KINDS` in `src/markdown.ts` (none today: add the kind there first). The build drops the
mark, so it never reaches a page; `grep -rn "pending:" content/docs` finds every such sentence, to check or remove the
mark once the work lands.

## Deploying (the owner's steps: each deploy needs his word)

1. Install the packages from the repository root with `scripts/pinned-bun install` as described in [CONTRIBUTING.md](../../CONTRIBUTING.md). Return to `services/site`. Pick the state in `site.json`, then `MOSS_SITE_CONTACT=<the file> ../../scripts/pinned-bun run check` in this folder: it must end with `ok`.
2. Sign in once: `../../node_modules/.bin/wrangler login`, with
   the Cloudflare account that holds `waifucave.com`.
3. `MOSS_SITE_CONTACT=<the file> ../../scripts/pinned-bun run deploy` from this folder. It builds and checks the site again, then deploys with the repository's pinned wrangler. It uploads `dist/` as the `moss-site` Worker's static
   assets and attaches the custom domain `moss.waifucave.com` (`wrangler.jsonc`), which makes its DNS record.
4. Open https://moss.waifucave.com and https://moss.waifucave.com/docs/, and check one response's headers carry the
   `Content-Security-Policy` from `dist/_headers`.

The site goes live in the not-released state, with the privacy policy as a draft until the first release.
It holds one host, `moss.waifucave.com`, and one Worker, `moss-site`: the services' Workers (`services/*`, named
`moss-*` too) and the web companion's host (`app.moss.waifucave.com`) are theirs, and this deploy touches none of them.

Any other static host works too: serve `dist/` with `/docs` redirecting to `/docs/`, `404.html` for a missing page, and
the headers in `dist/_headers`.
