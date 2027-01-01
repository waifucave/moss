# What the phone beta still needs

Written 2026-12-30, for the version after 0.124.0 (1.111.1): the first public beta of MOSS and MOSS Code for iPhone, iPad and Android. The apps, their demo, the privacy page and the
release scripts are written. Nothing has been signed, sent to a shop or put on the website. The steps themselves are in
[release-by-hand.md](release-by-hand.md), under "The phones"; this page says who has to do what before them.

The order that works: the desktop apps are public, the site is up with its privacy page, then TestFlight and the signed Android files, then the switch on the site.

## Done by the owner

Seen in App Store Connect on 2026-12-30:

- [x] The company's Apple developer membership is active.
- [x] The agreements for free and for paid apps are active.
- [x] The bank details and the tax forms are active.
- [x] The EU trader statement is active.

And decided:

- [x] Who answers for the privacy policy: a company, with a postal address and a support address. Neither is ever written into this repository.
- [x] The privacy page in English is read and approved for the beta, as built from `39cc284ac8` with the contact. The day it holds from is filled in when the beta goes out; nothing is deployed before.

## The owner's ten steps, in order

The times are estimates of the owner's own work, not of the waiting. Nobody can say how long a shop takes; plan days, not hours.

| | What | At hand | Own time |
|---|---|---|---|
| 1 | **Decide.** Say yes to the beta and its commit on `main`. Choose: notifications or none (the usual iPhone build has none), where reported answers go (`reportAddress` in `phone-release.json`, empty: no report), and whether the demo stays (`demo`, on now) | This page, the pictures of `shop-pictures.yml` | 30 min |
| 2 | **Read the other pages.** `/delete-account/` and `/support/` in English, and all three in Japanese; have them checked where that is wanted. The English is the one that counts | `services/site/content/legal/`; someone who knows the law, if wanted | 45 min, and the check |
| 3 | **Make the desktop apps public and deploy the site** with the privacy page. A phone app alone shows only its demo. The contact goes into a small file outside the repository, with the day the policy holds from; the site is not deployed without it | [release-by-hand.md](release-by-hand.md), the contact's file ([how](../services/site/README.md#who-answers-for-the-privacy-policy)), the Cloudflare sign-in | The desktop release, then 30 min |
| 4 | **Register and create.** Both app identifiers with Associated Domains, then both apps in App Store Connect. Confirm that `phones.appleTeamId` in `services/site/site.json` is the team that signs | The names in [phone-beta-texts.md](phone-beta-texts.md) | 30 min |
| 5 | **Ask Apple** whether the demo and a film are enough, then **record the film** | A test computer, a phone, the scenes in [phone-film.md](phone-film.md) | 15 min to ask, 2 h to film |
| 6 | **Fill in the forms:** App Privacy, age, encryption. For some countries, France among them, Apple may want papers for the encryption | The answers in [phone-beta-texts.md](phone-beta-texts.md) | 1 h, more with papers |
| 7 | **Make the one Android key** for both apps, and keep it and its password in two safe places: without it no installed app can ever be updated. Its fingerprint, which is public, goes on the site with step 10. Check whether developer verification applies in the beta's countries | `keytool`, a password manager, a second safe place | 45 min |
| 8 | **Try it on real devices:** pair an iPhone, an iPad and an Android phone, send a message, answer a card, save a key a bot asks for | Three devices, a computer with MOSS | 1 h |
| 9 | **Send and sign.** Run `apps/ios/Scripts/release.sh --check`, then without it, and type the yes. Sign the Android files with `sign-release.sh` and attach them to the release | A Mac with Xcode 27, signed in; the Android key; the run of `android-release.yml` with `key` at `none` | 2 h, much of it the Mac's |
| 10 | **Open it.** The internal test group, a look at the build, then the public group and its review. Put the links, the fingerprint and the sizes on the site with `say-released.ts --phones` ([how](release-by-hand.md#the-day-of-the-beta)) and deploy it | The beta's notes and the reviewer's steps in [phone-beta-texts.md](phone-beta-texts.md) | 1 h |

**The support address.** For TestFlight, Apple asks for a feedback address, which testers see and write to: an email address is enough. For the App Store, later, each app needs a Support URL. That
is the address of a web page, not an email address. The page has to be online and lead to real contact details: the postal address, email address or telephone number the law asks
for ([Apple's field](https://developer.apple.com/help/app-store-connect/reference/app-information/platform-version-information), [guideline 1.5](https://developer.apple.com/app-store/review/guidelines/#developer-information)).
That page is on the site, with the same contact as the privacy page: `https://moss.waifucave.com/support/` for the field in English, `https://moss.waifucave.com/ja/support/` for Japanese.
They work once the site is deployed (step 3).

**Only with notifications:** before step 9, Apple's push key and a Firebase project for the push service ([services-deploy.md](services-deploy.md)), and the push address in the
iPhone's privacy manifest and in the answers of step 6.

**Google Play, later:** a developer account with its D-U-N-S number, a support address, an address for reports, the content forms and the declaration of the service that keeps the link.

## An agent can do this

### Before the builds

Written, for the owner to read: the legal pages in both languages, the beta's notes, the shops' texts, the reviewer's steps and the privacy answers ([phone-beta-texts.md](phone-beta-texts.md)), and
the film's scenes ([phone-film.md](phone-film.md)).

- [ ] Run the full checks on the chosen commit: all of `ios.yml`, `android.yml`, `phone-core.yml`, and `ios-engine.yml` and `android-engine.yml` against a real engine.
- [ ] Hold the privacy pages, the privacy answers and Apple's manifest against the code once more, if it changed since.
- [ ] Run `ios-release.yml` and `android-release.yml` on the chosen commit. The first makes archives without a signature. The second signs with a key that is gone after the run.
- [ ] Draw the shops' pictures again on that commit (`shop-pictures.yml`) and look at each one, in English and Japanese.

### Once the owner has given the facts

- [ ] Put the report address, the fingerprint and the TestFlight links into their files, in a branch. If a report address is set, name what is sent in the iPhone's privacy manifest too.
- [ ] Run the site's check, and read the built pages and both files under `/.well-known/`.
- [ ] After the owner's deploy, open the site's pages and the download links, and compare the Android files with their checksums.

### During the beta

- [ ] Sort the feedback and the shops' answers into issues without anyone's personal details.
- [ ] Prepare each next build: the version, the notes and the checks. Signing and sending stay with the owner.
