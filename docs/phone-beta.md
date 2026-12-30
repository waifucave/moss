# What the phone beta still needs

As of 2026-12-30, version 0.124.0: the first public beta of MOSS and MOSS Code for iPhone, iPad and Android. The apps, their demo, the privacy page and the
release scripts are written. Nothing has been signed, sent to a shop or put on the website. The steps themselves are in
[release-by-hand.md](release-by-hand.md), under "The phones"; this page says who has to do what before them.

The order that works: the desktop apps are public, the site is up with its privacy page, then TestFlight and the signed Android files, then the switch on the site.

## Only the owner can do this

### Decisions

- [ ] **Say yes to a beta of the phones** and choose the commit on `main` that both systems are built from.
- [ ] **Say when the desktop apps go public.** A phone app alone shows only its demo. `services/site/site.json` still has `release.state` at `unreleased`.
- [ ] **Read the privacy page** (`services/site/content/legal/privacy.md`) and the page on deleting an account, and have them checked where that is wanted. They are drafts, in English.
- [ ] **Decide where a reported answer goes** (`reportAddress` in `phone-release.json`). Empty, the apps offer no report. Google Play needs one.
- [ ] **Decide on notifications.** The usual iPhone build has none. With them, the push service and its keys come first (below).
- [ ] **Keep or turn off the demo** (`demo` in `phone-release.json`; it is on).

### Contact addresses

- [ ] `contact` in `services/site/site.json`: the name of who answers for MOSS, a postal address if the law asks for one, an email address, and the day the privacy page holds from. A released site is not built without the name, the email address and the day.
- [ ] A feedback address and a review contact (name, telephone, email) for TestFlight. They are typed at Apple and never go into this repository.
- [ ] A support address for Google Play, when it comes to that.

### Accounts and agreements

- [ ] **Apple:** a paid developer membership. Accept what waits under Business in App Store Connect, and give the EU trader statement.
- [ ] Confirm that `phones.appleTeamId` in `site.json` is the team that signs the iPhone apps.
- [ ] Register both app identifiers with Associated Domains, and make both apps in App Store Connect.
- [ ] Answer App Privacy, the age rating and the questions on encryption, for each app. For some countries, France among them, Apple may want papers for the encryption.
- [ ] Ask Apple whether the demo and a film of the pairing are enough for the review.
- [ ] **Android:** check whether developer verification asks for both package names to be registered in the countries the beta is for.
- [ ] **Google Play, later:** a developer account with its D-U-N-S number, the content forms, and the declaration of the service that keeps the link.
- [ ] **Cloudflare:** the sign-in that deploys the site.

### Signing keys

- [ ] The iPhone certificates and profiles. Xcode makes them when the owner first runs `apps/ios/Scripts/release.sh --check`.
- [ ] **The one Android key for both apps**, made on the owner's computer, with a copy of it and its password in two safe places. Without it no installed app can ever be updated.
- [ ] The key's fingerprint in `phones.androidSha256` in `site.json`. It is public; the key is not.
- [ ] Only with notifications: Apple's push key and a Firebase project, given to the push service ([services-deploy.md](services-deploy.md)).

### By hand, on real devices

- [ ] Pair a real iPhone, an iPad and an Android phone with a real environment. The one yes is given on the environment. Then send a message and answer a card.
- [ ] Save a key a bot asks for, from each phone.
- [ ] Record the film of the pairing, with made-up content only.
- [ ] Run `apps/ios/Scripts/release.sh` and type the yes. Sign the Android files and attach them to the release.
- [ ] Open the internal test group, then the public one, and put the links into `site.json`.
- [ ] Set `phones.state` to `released` and deploy the site.

## An agent can do this

### Before the builds

- [ ] Join `lane/phone-beta-2` and run the full checks on the result: all of `ios.yml`, `android.yml`, `phone-core.yml`, and `ios-engine.yml` and `android-engine.yml` against a real engine.
- [ ] Run `ios-release.yml` and `android-release.yml` on the chosen commit. The first makes archives without a signature. The second signs with a key that is gone after the run.
- [ ] Draw the shops' pictures again on that commit (`shop-pictures.yml`) and look at each one, in English and Japanese.
- [ ] Hold the privacy page and Apple's privacy manifest against the code once more, sentence by sentence.
- [ ] Write the privacy page and the page on deleting an account in Japanese, once the owner has settled the English.
- [ ] Write the beta's own notes in English and Japanese: what to try, what is known not to work, how to send feedback.
- [ ] Bring the shops' texts and the reviewer's steps up to date with the demo: the key card, the two levels, the chat and its export are new.
- [ ] Write the list of scenes for the film.

### Once the owner has given the facts

- [ ] Put the contact, the report address, the fingerprint and the TestFlight links into their files, in a branch. If a report address is set, name what is sent in the iPhone's privacy manifest too.
- [ ] Run the site's check, and read the built privacy page and both files under `/.well-known/`.
- [ ] After the owner's deploy, open the site's pages and the download links, and compare the Android files with their checksums.

### During the beta

- [ ] Sort the feedback and the shops' answers into issues without anyone's personal details.
- [ ] Prepare each next build: the version, the notes and the checks. Signing and sending stay with the owner.
