# Devices and computers: the map

Begun on 22 November 2026, corrected on 24 and 29 December. How the parts work is in [claude/devices-and-environments.md](claude/devices-and-environments.md); this page keeps what proves each and what only real machines can show.

What exists for spec §8 and §9.1 (C4 Devices, C5 Computers), what proves it today, and what stands between it and two real
computers. "Live check" means only a person with two machines can show it.

## Pairing without an account (§8.1)
- Exists: `PairingService` (begin, join, confirm, cancel, four-word check), the engine's sealed card for the add and the removal
  (`devices/rpc.ts`), the QR payload with direct addresses, the short code through the handshake service. Settings > Devices in both
  desktop apps shows the person's devices (kind, online now or last seen), "Pair a device" (the code, its QR, the time it works until),
  joining by a code, and Remove. The four words are drawn only in the add card's sealed frame on each computer, and in the user's
  own terminal; the engine raises the add card itself when a pairing begun or joined by an app reaches its words step, so no page
  ever holds the words or confirms anything.
- Proven: `packages/core/test/daemon-two-engines-pairing.test.ts` (two `startDaemon`s on two temp homes over one in-memory network:
  begin, join from two apps, the words in the cards and in a terminal's event only, nothing added until both cards are pressed, both
  lists, the removal's card); `packages/core/test/daemon-device-page-boundary.test.ts` (a page holding every capability, handed a key
  press on every call, calling every method its door and the layer's name, with the real and forged words: no device added, no words
  in anything it is handed; the press on the cards pairs; Remove asks on its own card); `devices/tests/rpc.test.ts` (the auto card,
  once; wrong words; a late allow on a cancelled pairing; a removed device's signed answer refused); `test/ipc/core-events.test.ts`
  (words to role cli only); both Settings pages (`plugins/moss/plugins/settings/test/*`, `apps/moss/test/ma2-pages.test.tsx`).
- Between it and two real computers: the link sidecar binary (`native/link`, a cargo build; CI's link job builds it) running on
  both; a live check that a QR scanned on machine B reaches machine A over a real network. The short code goes through the
  handshake service (`services/handshake`), which is deployed.

## An entry of the device list counts by its seal
- Exists: `devices/entry-seal.ts`. A device comes in by a confirmed pairing, the group's signed word or the person's account; the registry then
  seals its entry with this device's link key (its key, kind, app and answer keys; not its name or dates), one seal per entry in
  `registry.json`. One without a good seal is let in nowhere: `unconfirmed` of `device.list`, shown in Devices with Pair again and Remove. The
  key store holds that the list was sealed once (`device:list-sealed`); the first start without it seals the list as it is.
- With no answer from the key store at a start, a list without seals goes on for that run, and nothing is signed or passed on for it.
- Proven: `devices/tests/entry-seal.test.ts`, and two starts over the links in `devices/tests/main-methods.test.ts`.

## The person's devices are one group (§8.1)
- Exists: `devices/belong.ts` (the signed statements and how they are read) and `links/one-group.ts` (each environment keeps the whole set,
  tells it over its links and brings its device registry to it). Paired with one member, confirmed once, a device is on every member's
  list and linked with each; two groups that pair are one. Removed on one, or left, it is out on all; one that was off hears it when it is
  next linked. `device.leave`, `device.addBack`, `removedHere` of `device.list`, and `device.environments` for a paired phone.
- The main environment is handed on from any member with one card there (`main.set`); the chosen one asks nothing more. An older MOSS shows
  its own card, as before.
- An older MOSS in the group keeps its own pairs and links, and is told nothing of the statements (the hello's `one-group-1`).
- A removed device comes back with a new key only. With its old one it is refused before any words, whichever side shows the code. A phone makes a new key for
  each pairing. A computer that hears of its removal signs out of the account, notes that a new key is due (`devices/new-key.json`) and starts again for it by
  itself once nothing runs on it; the next start makes the key and carries over what is kept under the id (`devices/new-key.ts`). A pairing begun before
  that says so in both apps and in `moss device pair`. One that left by itself keeps its key.
- A removal is heard over the links, and by a signed-in environment from the account too (`syncAccountDevices`: every device removed with the account, a phone
  as well): at its start before the links let anybody in, where the account answers within half a second (`ACCOUNT_FIRST_MS`), and at each sync. An environment
  that isn't signed in, or has no internet, hears it over its links alone; a signed-in one signs for it there what the account said (`links/one-group.ts`). The
  removed ids are kept on the drive (`devices/removed-ids.ts`, 2,304 at most), so one of them is let in again by nobody's word. The accounts service with these
  calls goes out before the apps; an engine keeps a removal the older service doesn't know as owed, and sends it again.
- The copies a removed computer had of the others' keys and sign-ins are noted as owed with the removal (`devices/copies-owed.json`), listed before a list offers
  anything, and removed; the restart for the new key waits for that, half a minute at most.
- Needs nothing new from a service: with the handshake deployed the bots' lease follows, without it the group stands on the links alone.
- Proven: `devices/tests/belong.test.ts`, `links/tests/one-group.test.ts` (with and without a handshake), `devices/tests/main-methods.test.ts`,
  `devices/tests/new-key.test.ts`, `links/tests/removed-on-account.test.ts` (the keys too), a whole engine that is removed and starts again in `test/daemon-two-engines-pairing.test.ts`.

## Relays (§8.3)
- Exists now: the choice (`device.relay.get` / `device.relay.set`, `settings.links.relay`, the sidecar restarts on the new relay),
  the setup guide's relay page in both apps and the same choice in MOSS's Settings and the Settings plugin's Devices section. n0's
  public relays are the default; a person's own `https://` server; none. A relay plugin that is installed (`contributes.relays`, shown
  by its `Relay` label) is listed as "not offered": the links take no relay from a plugin, and `RelayView` has no plugin mode.
  The engine calls a `relays` entry's handler for one thing, the sealed memory mail of a computer that is off (`sync/relay-mailbox.ts`:
  an entry that says `"mail": true`, one such relay at a time), never for a link.
- Between it and working: live check that a pair behind two NATs connects through n0's relays; `services/relay` (Cloudflare, not
  deployed) is what the not-yet Cloudflare relay plugin would use.

## Account sign-in (§8.2) and the sign-in project
- `PRODUCTION_ACCOUNT_SETTINGS` in `account-config.ts` carries the sign-in project's public `authUrl` and `anonKey`
  (waifucave.com's project). A release build uses them and ignores the environment and `<home>/account.json` for these two;
  a dev build may still set them from either. `services/accounts` is the service behind it (not deployed). The project's
  Redirect URLs must allow `http://127.0.0.1:*/callback**`: the sign-in comes back to the app on a loopback port.

## The device plugins: what runs, what is parked and why
The forwarder and the webhook trigger run in this build; the six below are listed off as not available (the reason slug in
each `moss.json` `availability`). Every bundled host half now reads only the plugin API's own members
(`plugin-host/tests/bundled-host-members.test.ts`), except the web companion's.

| Plugin | State | What still stands between it and working |
|---|---|---|
| forwarder, trigger-webhook | on | `services/forwarder` deployed at hooks.waifucave.com (its tag keys, account-id key, ticket secret) and `services/accounts` (a signed-in account). Until then a webhook routine is made and the bot is told plainly why it has no URL. Proven end to end against the Worker on wrangler's local runtime: `routines/tests/forwarder-e2e.test.ts` |
| push | parked (`push-origin`) | `services/push` deployed with its APNs and VAPID keys, and `services/accounts`; and a browser page that signs up (`PUT /v1/targets/self`: none does yet), since browsers are what this plugin still wakes. **The phones don't need it:** both apps sign up through their environment (`phone.push` on the link: `PhonePush.swift` in `apps/ios`, `PhoneMessaging.kt` in `apps/android`) and the engine itself sends them a sealed preview (`notify/phone-push.ts`), through the same two services and in a build with the app's push set up (`services/push/README.md`). The host half and the revocation sweep are proven against the Worker in workerd: `services/push/test/plugin-host.test.ts` |
| relay-cloudflare | parked (`device-id`, now stale: the id is `api.plugin.device` with `devices.read`) | the link sidecar takes only iroh relays (`RelayMode::Custom`) and `services/relay` speaks its own room protocol: either the Worker speaks iroh's relay protocol or `native/link` carries a link over a room. Not a deploy |
| companion-web | parked (`pairing-registry`) | its host half needs a device registry `add`, a link adoption door and a pair store the plugin API doesn't have, and its pairing card would hold the four words in plugin text; the engine's own pairing for a browser is the shape it needs. The core calls no `companions` handler yet |
| companion-ios | parked (`pairing-registry`) | the phone apps pair by scanning the engine's own QR and speak the `remote` role on the core's link (`native/phone-core`); the core calls no `companions` handler and the apps register no `moss://` scheme, so this plugin has nothing to do as it stands |
| provider-gcp, provider-hetzner | parked (`cloud-computers`) | a published Linux build of the engine for the machine to download (`IMAGE_DAEMON_PIN`), and a live check |

## Known gaps in the plugin API's device doors
- The parked mark (`availability: not-yet`, with its `note`) stays MOSS's own for the first release: a plugin outside the bundled `moss` tree is refused for it (decided 2026-11-24).
- `api.plugin.device` (this device's id, for `devices.read` holders) is read when a host half starts: a grant of
  `devices.read` withdrawn later takes effect at the host's next start.
- A development profile's local emulators can't take the account token yet: the daemon passes no `waifucaveTarget`
  (`runtime-sdk/model-plugins/start.ts` takes one), and an emulator's loopback origin would also need to be on the
  plugin's `network:` list.

## What to deploy, supply or check by hand, in order
1. Build the link sidecar (`cargo build --release` in `native/link`) on two Macs. Working: `moss-link` starts, two engines list each other after pairing by QR.
2. Pair two real computers by QR from Settings (either app): the card appears on each by itself, the same four words show on both cards, both lists show both. Remove one: its card asks first.
3. The short code goes through `services/handshake`. Working: a short code from machine A joins on B with no QR.
4. Deploy `services/accounts` (the sign-in project's URL and public key are already in the build). Working: sign-in with Discord or Google from the Account card on two machines shows one account.
5. Deploy `services/relay`, `services/push`, `services/forwarder`, `services/web` as each plugin above is wanted, and `services/push` for the phones' notices too.
6. Live check: with the relay page set to n0's relays, a pair across two networks connects; set to none, it connects only directly.

## Who holds `devices.manage`, and what `pairing_changed` carries
- Held by one bundled plugin: `plugins/moss/plugins/settings/moss.json` (the Settings part), which also holds `devices.relay`. No other bundled plugin asks for either.
- A third-party plugin may ask for it (`packages/plugin-sdk/src/catalogs/capabilities.ts`, `warns: true`). Its OK card says it pairs and
  removes your devices when you press its controls, and sees the step of a pairing and the other device's name; never the four words.
- What a holder can do: call `device.pair.begin/join/cancel` and `device.revoke` through the door (a press each), and hear `pairing_changed` (the step and the other device's name). It cannot confirm: `device.pair.confirm` is not
  the door's call at all (`NEVER` in `tree-calls.ts`). It cannot add or remove a device: the engine raises the sealed card for each,
  the ADD card is raised by the engine itself when the pairing reaches its words step, and it draws the engine's four words and the
  computer it joins. The words go only to role `cli` (the user's terminal, `TERMINAL_ONLY_FIELDS` in `core-events.ts`), are cut from an
  app caller's join result, and are cut again at main's door.
- The relay is its own capability, `devices.relay` (`device.relay.get` a read, `device.relay.set` a press, both refused at main's door without
  it; `tree-calls.ts`). A relay of someone's choosing sees which devices are online and from where, which pairs talk and how much, can
  report a wrong public address and can drop traffic (never what they say), so its OK card says so, and `devices.manage` does not open it.
  The engine cannot tell a plugin's frame from the person's own press (main's connection calls as the user): the door is the gate.
- The four words go only to a `cli` connection whose caller is the user (`isUsersTerminal` in `core-events.ts`): a CLI that a bot's or an
  agent's session runs is role `cli` too, but calls as that session, and hears the step without them.
- One rule for a device's name, `devices/names.ts` (`cleanName`, `nameProblem` says why, `safeDeviceName` cleans), at every door: the
  registry's `open` (a stored name from before the rule is cleaned and saved), `add`, `rename` and a peer's shared update, `device.rename`
  (refused with the reason in plain words), the pairing's `#readSide` (the one place a peer's record is validated: name, kind, os and
  PH's `app`) and the name the operating system gives (`defaultDeviceName` cleans, never refuses). A name is 1 to 63 UTF-16 units, has
  something visible, no control character or line break, no format character (`Cf`: bidi controls, zero-width, soft hyphen, tag block,
  U+FFF9–FFFB, U+180E), no blank-drawing filler (Hangul, Khmer, braille blank), no mark with no base (first or after a blank) and at most
  4 marks after one. ZWJ and ZWNJ are allowed only between two visible characters (a variation selector or skin tone before is looked past),
  never first, last, doubled or beside another format character. Quotation marks are allowed: the add card draws the name as the whole value
  of a row of its own ("The name it gives itself"), never inside a sentence, so nothing in it can close or continue the engine's words.
  Subdivision flags (🏴 and the tag block) are refused with the tag block; flags of two regional indicators pass. The sealed frame draws
  ZWJ and ZWNJ as the text `U+200D` and `U+200C` (`sealedEscape`): a name with one reads honestly, not as the emoji.
- A pairing turned away over the other device's record (`PairRefusal`: name, kind, os, app, record) is said in plain words on both sides
  and never in the other device's text: the host's pairing keeps waiting and carries a note (`PairingState.note`, a `pairing_changed` on the
  `waiting` step with `reason`), the joiner gets a fixed code (`["refused", {reason, code}]`) and says it in its own words; the pages draw
  the note beside the code. A card that cannot be built fails the pairing at once.
- A wrong guess at the words, from any app connection, ends the pairing and withdraws its card (one guess per pairing, so no oracle).
- The code, its QR and its expiry reach the page that began the pairing: showing a code is what the page is for.
- Scope, as it is: a holder hears `pairing_changed` (the step, the name) for ANY pairing on this computer while it lasts, not only one
  begun in its own frame. The engine cannot tell which part began one: the door calls it as the user over the app's connection. Scoping it
  would need the app's main process to relay the steps to the part that pressed (a different design).
- A host pairing ends by a timer in the engine (`#armExpiry`, the injected `Clock`, one timer per pairing) at the `expiresAt` its code shows:
  failed as `expired` (the `expired` step the pages draw), its connection closed and its add card withdrawn, at whatever step it had reached
  (a pairing at its words with a card up included) except once both sides confirmed and the device is being written down. The timer is
  cleared when the pairing ends, is cancelled or the service closes.
- Where: `packages/protocol/src/devices.ts` (`pairing_changed` roles and `capability`), `apps/desktop/src/main/ui/tree-calls.ts`
  (`DEVICES_MANAGE`), `packages/plugin-sdk/src/catalogs/capabilities.ts`, `packages/core/src/devices/rpc.ts` (`askToAdd`, `drive`), `packages/core/src/ipc/core-events.ts` (`TERMINAL_ONLY_FIELDS`).
- Proofs: see "Proven" under Pairing above. A live proof is owed for: a real network pair, the n0 relays, the short code through a
  deployed handshake service, and scanning the Settings QR with a real phone.

## Calls on another computer: where the checks run

Since agent SDK 0.0.87 a call on another computer is answered inside PreToolUse, so the holder acts before the calling
computer's final decision. The calling computer makes its checks first: the pause and the lease (again after any card);
the plugins' tool.before (deny, rewrite, and an ask that raises the calling computer's own card for every tool); the tree
router's refusals; the run-later floor for a file tool's write; and a level never wider than the session's own, the bot's
on its computer, or the holder's. No later deny can come: the bot session's hooks are all MOSS's (no settings' hooks), the
hand-off is the last of them, the session never runs in plan mode, the computer's saved rules and Tools-tab settings don't
cover built-in tools, and the approval check passes only a call the hand-off answered. (The code:
`packages/core/src/runtime-sdk/turn-loop/driver.ts`, `#treeHandOff`.)

**The level, a deliberate rule stricter than spec §9.1's wording.** A call on another computer is judged at the
strictest of three levels: the session's own (a side thread's or a routine's), the bot's level on the computer it runs
on, and the level of the computer that holds the files. Why: a bot gets the same treatment away as at home, never a
looser one. So "automatic" on the holder alone lets nothing more through from a computer that is stricter. And the
holder's reviewer needs a model on the holder. A computer with no provider (a server, say) never has a reviewer, so at
"ask for risky actions" it always asks.

**The card, and who signs it.** When the holder's rules ask, its refusal carries its own card. The calling computer
raises that card through its broker for the asking session (`brokerAsker`, `computers/ask-user.ts`). The person's yes
comes back signed by the program they pressed it in:
- MOSS, with its own program key;
- MOSS Code, with the device's single answer key;
- a card the host draws itself, with the host's own key (none today: cards are drawn in the apps' windows);
- a phone, with its answer key.

The call then goes again with that answer, and the holder checks it itself (`verifySignedAnswer`). A program-signed
answer verifies only with that program's key on that device.

The holder learns the other computer's program keys from that computer's own link (`link.device.programKeys`,
`links/relay.ts` `shareProgramKeys`). Each key comes with its own registration, which must name that device and that
program. They are stored in the device record. The first key of a program is kept, and a revoke drops them at once.

Three refusals have their own words:
- the person's no;
- a yes with no signature (an app without an answer key);
- a computer where no device of the person's signs answers, refused at once instead of a card that could never be
  answered.

A new key for a program the holder already holds is handled one of two ways:
- With a hand-over chain from the held key (each step signed by the key it replaces), the holder takes it with no card
  and retires every key the chain passed through.
- Without one (the app reinstalled there, its data wiped), it waits on ONE card on the holder, about the presenting
  computer, which never sees or answers it. The card shows the new key's four words, which that computer's Settings
  show too. A yes takes the key; the person's no declines it for good.

On the computer itself, a program whose key was lost asks on its own card. That card is answered by
another of the person's devices' own keys (a phone, MOSS Code's key there, another computer's app), or on macOS also by
the signed app's own press; never by the new key itself. `moss device key reset <program>` sends the person to that
card. On Linux and Windows with nothing else to answer it, the terminal takes the key itself, and the card becomes an
OK-only notice (docs/across-computers-owed.md).

On Linux and Windows the app role is not yet verified (the open before-release item), so a program key there proves "a
process running as you that registered first", not the signed app.
