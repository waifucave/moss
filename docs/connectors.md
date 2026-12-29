# Connecting everyday services

What was read about each service, and what is still open. The list itself is `packages/core/src/registry/connector-list.ts`; how it works is in
`docs/moss-spec.md` ("The connectors MOSS knows by itself"). Everything here was read on the makers' own pages, on 2026-12-24 or on the day it names. Who changes an entry
reads its page again.

## The person's own apps on a Mac

Calendar, Mail, Messages (sending), message history, Reminders, Contacts, Notes and Music are parts of MOSS's own tree (`plugins/moss/plugins/mac-*`), each off until
the person connects it. MOSS Connect, a small app with no window (`plugins/moss/plugins/mac-connect`), does the work and holds macOS's permissions. The
accounts the person added in macOS are in these apps already, Google's and Outlook's too, so on a Mac this is the way to Gmail and Google Calendar
that needs no registration with anybody.

| Part | What macOS asks | Its page in System Settings › Privacy & Security |
| :- | :- | :- |
| Calendar | "MOSS Connect" would like full access to your Calendar | Calendars |
| Reminders | the same for Reminders | Reminders |
| Contacts | access to your contacts | Contacts |
| Mail, Notes, Messages (sending), Music | to control that app | Automation, under MOSS Connect |
| Message history | nothing: the person turns the switch themselves | Full Disk Access |

**Music** (`moss/mac-music`, 2026-12-25) plays, pauses, goes on and sets how loud, finds songs and playlists of the person's own library, makes playlists and adds songs of the library
to them. It reaches nothing of Apple's catalogue or store: Music's own scripting has no way to look there, and the part offers no address to open. Its scripts are read against Music's
dictionary on a hosted Mac (`mac-connect/test/probe.sh`); nobody has heard it play yet.

macOS keeps a yes with the app's identifier and MOSS's team (its designated requirement), not with one build, so an update keeps it. A build signed any other
way (ad hoc, on a developer's machine) loses it each time.

### The first real yes

Nothing but a person can answer macOS's question, so this is pressed once on an installed copy:

1. Plugins, Apple Calendar, **Connect**, then **Connect** on the card. macOS asks for MOSS Connect: **Allow Full Access**. The row then says Open.
2. Ask a bot "What do I have tomorrow?". It answers from the calendar with no further card.
3. Ask a bot "What is new in my mail?" without connecting Mail. It offers Apple Mail in a sentence, with the card; after Connect and **Allow** it goes on with the answer by itself.
4. Ask it to send you an iMessage. The same for iMessage; the message arrives.
5. Ask "What did (somebody) write me last?". After Connect, System Settings opens at Full Disk Access: switch on MOSS Connect. MOSS notices within some seconds. If macOS offers to quit and reopen MOSS Connect, either answer is right.
6. After the next update of MOSS, ask step 2 again: no question comes.
7. "Remind me two minutes before each appointment", then add one on your iPhone that begins in five minutes. The bot writes two minutes before. Move another one, and take one out: the first is told for its new time, the second not at all. No question of macOS comes while the routine is made.
8. The same with the Mac asleep: one that begins ten minutes after you open it is still told.

How the calendar is watched (`mac-connect/src/calendar-watch.ts`, `mac/Changes.swift`): macOS posts `EKEventStoreChanged` to a running program whenever the calendars change, a sync from another device included
(https://developer.apple.com/documentation/eventkit/ekeventstorechangednotification). MOSS Connect runs while such a routine waits. Whether the notice reaches it with no window, and what a sleep does to it, was never seen on a real Mac.

Mail has nothing of the kind for another program. Even asking macOS whether MOSS Connect may use Mail needs Mail to run, and a look is a search over the whole inbox in Mail's own process. So no routine waits for Apple Mail.

## Services MOSS signs in to by itself

Fastmail, Cal.com, TickTick, Any.do, Evernote, Granola, Readwise and Raindrop: the maker's page says any app may connect, and the server's sign-in service takes MOSS in
by itself. Each sign-in was begun once on 2026-12-24 from a CI machine, with nobody's account, and reached the maker's own page (Fastmail's and Raindrop's need a real browser to
draw it). Nobody has signed in through MOSS yet. A new one is begun the same way before it is in the list: `packages/core/scripts/connector-sign-ins.ts <id>`, or the
workflow "connector sign-ins".

The app is named MOSS at the maker's: a service that reads who asks at an address is given MOSS's own page (`https://moss.waifucave.com/oauth-client.json`), and one that
registers the app is given the same name by the agent SDK (from 0.0.143).

### For building and creating (2026-12-25)

Every address, whether any app may sign in and what it costs was read on the maker's page (`docs` in the list), never in the public registry, which is full of strangers' servers under these
names. Each sign-in was begun with nobody's account and ends on the maker's own login or consent page. Those whose page is drawn in a browser alone (Base44, RevenueCat, ElevenLabs, Netlify,
PostHog, Replit, Trello, Tripo) were seen only as far as that page's address: it could still say no there, and the first real press decides. Nobody has signed in through MOSS yet.

"Marks" is whether the server says of its tools which ones only read (`readOnlyHint`), as far as the maker's documentation or public source shows it without an account.

| Service | Marks | Good to know |
| :- | :- | :- |
| Stripe | not shown | signs in again every 14 days; `stripe_api_read` and `stripe_api_write` do most of it |
| RevenueCat | not shown (its page lists which tools read and which write) | |
| AWS | yes (https://github.com/aws/mcp-proxy-for-aws, `--read-only`) | the person's AWS user needs the policy `AWSMCPSignInOAuthAccessPolicy`; the script tool can do everything |
| Runpod | yes (https://github.com/runpod/runpod-mcp) | |
| Railway | only what destroys is said to be marked | |
| Netlify | yes (https://github.com/netlify/netlify-mcp) | |
| Expo | in its public package (https://github.com/expo/expo-mcp); for the hosted server not shown | searching its documentation needs a paid plan |
| Lovable | not shown | see below |
| Base44 | not shown | Builder plan or higher; the person picks one workspace |
| Replit | not shown | |
| Higgsfield | not shown | a paid plan |
| ElevenLabs | not shown | an account kept in the EU, India or Singapore has another address |
| Tripo | not shown | personal accounts alone; its site turns scripts away, so its guide was read through a search and its install steps in https://github.com/Tripo-Developer/Tripo-Studio-MCP, which the guide names |
| Resend | yes (https://github.com/resend/resend-mcp) | |
| PostHog | yes (https://github.com/PostHog/posthog, `services/mcp`) | some apps are given one tool, `exec`, for everything: then nothing of it is marked |
| Trello | not shown | works on every Trello plan |

**Lovable** says that it takes an app by its own web address, and then refuses MOSS's ("Client not supported"). A program on the person's computer may register itself instead
(https://docs.lovable.dev/integrations/lovable-mcp-server, "Connect another AI client"): the list says so of it (`registers`), and the sign-in does that.

## Which Mac answers

The person's own apps (`MAC_PARTS`) answer from the session's home when home has them connected, whatever it is attached to: only a part with a helper of its own, which acts on a screen,
follows the attachment (`PluginMcp.#followsAttach`). When home doesn't have one, the tool search finds it on the environment that does, without attaching there, and `run_tool` runs it there
under that environment's level and cards; it names every environment that has it, and says so when the only one is off. `run_tool` also reaches another Mac's app when home has its own and the
person means the other. `Suggest` offers none that is connected on an environment that is on. What an environment has is known from its last hello while this engine runs: after a restart of
this engine an environment that is off is known again once it was on.

## What a search finds first

`Suggest` and `Glossary` weigh every connector, the person's own apps and what is set up once by the same rule (`registry/word-match.ts`): whole words, then beginnings of words, and a piece
inside a word only when nothing fits better and never one of three letters or fewer. The name and the words a service is found by (`finds`) count before the sentence about it. What fits best
is said first; where two fit alike, a named service with no way in that MOSS could use comes first (it is done in the browser), then the person's own apps, MOSS's list and what is set up once. A new
service gets the words somebody would say for it. A word that another of its kind has only in its sentence goes to that one too, or the new one stands before it: `suggest.test.ts` has the rows.

## Set up once by the person: Google and GitHub

`plugins/moss/plugins/google` reaches Gmail, Google Calendar and Google Drive with a Google app the person makes for themselves, on Google's one page for it
(https://developers.google.com/workspace/guides/configure-mcp-servers, "Quick setup for personal use"). Its own page in MOSS has the steps and the two fields. A bot that needs it proposes it with a
small card, "Set up Google?", whose yes opens that page in Settings, in the app the conversation is in, and turns nothing on; the bot is told once a sign-in is made (GitHub: once it
runs with the token). A no is kept until the person names the service themselves. On a phone the yes opens the same page there; a sign-in has to come back to the computer MOSS runs on,
so none is begun on a phone. **Nobody has tried it with Google yet**; the sign-in with a fixed app id is tested against a made-up service.
Not known until somebody does: whether Google takes the runtime's way back (`http://127.0.0.1:<port>/callback`) and its `resource` parameter.

The page on a phone has the steps, the button to the maker's page and the fields. A key goes once over the paired link into the environment's key store (`settings.set` with `secretOnly`, in
the phone core one of the private calls, like an entry card's answer) and is never shown again: its field says "Saved", with Replace and Remove. A sign-in is still made at the computer, and
the page and the bot say so, as the page of one of the person's own apps says that macOS asks there. `plugin.list` carries the steps (`setUp`) and `macAsks` for it. `Glossary` finds these services by name like any other that isn't connected.

**A command's own sign-in stays closed.** A bot's command that needs one (`gh` reading `~/.config/gh`) is refused as before. Its result then says in one line whose sign-in it is and names
MOSS's own connector for that service, to propose with `Suggest`; where MOSS has none, that the person can run the command (`runtime-sdk/turn-loop/closed-sign-ins.ts`). A page of such a
service that answers 401, 403 or 404 gets the same way, once a session.

**What GitHub's token covers** the bot reads with the tools (`plugins/github/instructions.md`): the chosen repositories only, no pushing, and an end after 90 days.

**GitHub** (`plugins/moss/plugins/github`) needs no app: its server takes a token the person makes for themselves
(https://github.com/github/github-mcp-server#readme), and GitHub's page for one opens filled in
(https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens). Not tried with a real token yet. A sign-in without a token would need an app
registered for MOSS with the device sign-in switched on.

**Slack** (`plugins/moss/plugins/slack`) takes an app of the person's own workspace (https://docs.slack.dev/ai/slack-mcp-server/: "Only Marketplace apps and internal apps"). Slack's page for a
new one opens filled in from an app manifest in its address (https://docs.slack.dev/app-manifests/), with the server switched on, the way back `http://localhost:28417/callback` and the scopes its
tools need. Its server takes only apps with a secret, and Slack's pages name `localhost` alone as a way back on one's own computer, which the agent SDK does from the version with
`oauth.callbackHost`. Not tried with Slack yet.

## What is new since: Slack and Gmail

Read on 2026-12-27 for the triggers of routines that wait for a message (`plugins/moss/plugins/slack/src`, `plugins/moss/plugins/google/src`).

* **Slack, one place:** `slack_read_channel` takes `oldest`; reading a channel is allowed 50 times a minute and more (https://docs.slack.dev/ai/slack-mcp-server/, "Rate limits").
  For an app that searches too, another page has 5 reads a minute of 100 messages, and that limits come quickly to calls made "outside of a user initiated action"
  (https://docs.slack.dev/reference/methods/assistant.search.context, "Rate limiting"). The tight limit of one a minute is for apps given out outside
  the Marketplace; "internal apps", as the person's own is, keep 50 and more (https://docs.slack.dev/reference/methods/conversations.history, read on 2026-12-28). **Slack may still slow down the person's sign-in, or their whole workspace,**
  so MOSS stays under the five: each routine every 2 minutes (1 at the closest), all of them together four times a minute at most, each look one read unless more than 100 messages came, and with longer and longer rests when Slack asks for them (its Retry-After at least).
* **Slack, everywhere:** only by its search, which "is intended to be used in response to user interactions", isn't real-time and has a daily limit for each person
  (https://docs.slack.dev/apis/web-api/real-time-search-api, https://docs.slack.dev/reference/methods/assistant.search.context). So nothing looks with it again and again. It is asked who wrote
  `from:me` only while the person or their bot makes or changes such a routine, since Slack's server names nobody as the signed-in person. Without an answer a channel's routine must name
  somebody in `from`. After a sign-in ended, what an app sent for somebody doesn't count until the routine's trigger is set again: another person may have signed in.
* **Slack, names:** `slack_search_users` finds by name, email or id and `slack_search_channels` by name, 20 and more a minute, with the rights the sign-in has already (https://docs.slack.dev/ai/slack-mcp-server/).
  They are asked only while a routine is made or changed. Reading a person's profile would take a right more, so it isn't used.
* **Slack tells itself (Socket Mode),** read on 2026-12-28: `apps.connections.open` with an app-level token (`connections:write`, made by hand; a manifest can't hold it) answers with an address that opens
  the connection by itself, so it is never logged (https://docs.slack.dev/reference/methods/apps.connections.open). Each envelope is acknowledged; the connection is renewed every few hours, and up to 10 may be open, each event going to any one of them
  (https://docs.slack.dev/apis/events-api/using-socket-mode/). The manifest switches on Socket Mode and the four events of the scopes the app has already (`message.channels`, `message.groups`, `message.im`, `message.mpim`).
  An event names only one of the people it is for, and an app may have several who signed in, so MOSS reads every message again with its own person's sign-in.
* **Not said in Slack's pages:** that a person's own events (`user_events`) come over Socket Mode, and whether what came while nobody was connected is sent again. MOSS counts on neither: it looks as before until the first event came, and once after each gap.
* **Not in Slack's pages:** the text its tools answer with, how its search of channels is asked for private ones (`channel_types`), and that `channel_id` takes a person's id for their direct messages. Both were seen in other people's public code. `answer.ts` takes several forms,
  and an answer in none of them starts nothing.
* **Gmail:** `search_threads` takes Gmail's own search, with days and not moments, and shows up to five mails of a thread; `get_thread` and `get_message` give the rest
  (https://developers.google.com/workspace/gmail/api/reference/mcp). All are marked as reading only. A search counts as 10 of the 5,000 requests a day of the person's project
  (https://developers.google.com/workspace/gmail/api/reference/quota).

**To try once with a real Slack and a real Gmail,** since nobody has:

1. Slack on and signed in, Settings, Tools: `slack_read_channel` and `slack_search_public` stand at Always allow by themselves. If they stand at Ask, Slack doesn't mark them, and the trigger refuses.
2. "Tell me when <somebody> writes to me in Slack": the bot makes a routine, and its line and its form name that person, not an id. In the form write another person's name, then one that several have: the first is found, the second is refused with the names it could be.
3. That person writes, then you answer them: one message from the bot within a quarter of an hour, about theirs, none about yours.
4. The same with a channel both of you are in, and once with your own message alone: nothing comes.
5. The same with Slack's key for being told at once: the steps are on Slack's page in Settings. The routine's form says "MOSS is connected"; after the first message anywhere, "Slack tells MOSS at once". If it stays at the first, Slack sends no events of a person this way, and the looking goes on.
6. "Tell me when a mail from <address> comes", then a mail from there and an answer of yours: one message within a quarter of an hour, with what the mail says. If any of it says "a form MOSS doesn't know", its words in brackets are what is needed to put it right; they hold nothing of a message.

Read on 2026-12-25. No sign-in of these was begun: that takes an app or a key of the person's own, and nobody has made one for it yet; each page's steps are its manifest's `guide`:

* **Canva** (`moss/canva`, https://www.canva.dev/docs/apps/quickstart/, "Canva for AI assistants"): its server takes only an app with a secret, which anybody can make in its Developer Portal at once.
  An app that names itself by a web address is let in after a waitlist (https://www.canva.dev/blog/developers/canva-mcp-ga/). Whether an app that was never handed in for review signs in its own maker isn't said. Marks: not shown.
* **Google Cloud** (`moss/google-cloud`, https://docs.cloud.google.com/sdk/use-gcloud-mcp and https://docs.cloud.google.com/mcp/set-up-authentication-mcp-servers): one server that runs `gcloud` and `bq` commands,
  with a desktop client of the person's own. The project needs billing and the Cloud CLI Execution API. Google asks for one wide permission (`cloud-platform`). Marks: yes, and says of both its tools that they can change things.
* **Meta** (`moss/meta`, https://developers.facebook.com/documentation/ads-commerce/ads-ai-connectors/ads-mcp-server/ads-mcp-server-get-started): the server is for ads alone, and new ads start paused. MOSS's own registration
  was refused, so it takes the id of a Meta app of the person's own, which needs no secret. Writing posts on Instagram or Facebook has no server of Meta's. Marks: not shown.
* **Render** (`moss/render`, https://render.com/docs/mcp-server): apps can't register themselves, but a key made in the account's settings works as a header. Marks: yes (https://github.com/render-oss/render-mcp-server).

## Read again on 2026-12-29

Each server of the list and of what is set up once was asked without any credential (one `initialize`, and the public sign-in metadata it points to), and each maker's page was read. No
account was made and MOSS was registered nowhere. All 54 answered but Replicate's (see Held back). What changed:

* **Replicate** is held back.
* **AWS** has `?oauth=initialize` on its address: without it the server greets and lists eight public tools to anybody and asks for a sign-in only at a call, so "Connect" opened none
  (https://docs.aws.amazon.com/agent-toolkit/latest/userguide/getting-started-aws-mcp-server.html). Who added AWS before removes it and connects it again.
* **Google's four servers** (Gmail, Calendar, Drive, Google Cloud) greet and list to anybody too, and there is no such parameter. A connector that names the person's own app now waits
  for a sign-in from the start (`agent/mcp/connector-sign-in.ts`), so the setup's "Sign-ins" is there.
* **GitLab**: its server is generally available, on every tier, and on by default for a group.
* **ElevenLabs**: an account kept in the EU, India or Singapore is at `api.eu`, `api.in` or `api.sg.residency.elevenlabs.io/v1/mcp` (https://elevenlabs.io/docs/eleven-agents/operate/hosted-mcp).
* **Vercel**'s page moved.

Seen and needing nothing now: Higgsfield takes only apps that name themselves by an address from 2027-01-01, which MOSS does there; Notion retires `/sse` on 2027-02-23 and MOSS is at
`/mcp`; Atlassian turns v1 into v2 on 2027-03-01 and MOSS is at v2; Readwise's older server is being retired and MOSS is at `mcp2`; Slack still lets in only Marketplace and internal apps;
Render signs in without a key too, but only apps it names. Calendly's page now says a way back on one's own computer "may be allowed per environment policy": the sign-in of 2026-12-24 was
refused, so it stays held back until one is begun again.

## Held back

* **Replicate** (2026-12-29): its server's page (https://mcp.replicate.com/) names `https://mcp.replicate.com/sse` alone, the protocol's older transport, which MOSS doesn't speak for a
  connector. The address the list had, without the path, answers "not found". `/mcp` refuses like a server, but so does `/mcpanything`: whether something serves it shows only signed in.
  Once a page names an address of the current transport, or a sign-in shows that `/mcp` serves, the entry is offered again.
* **Google for everyone** (Gmail, Calendar, Drive, and Docs, Sheets, Tasks, Contacts, Chat): Google's own servers, https://developers.google.com/workspace/guides/configure-mcp-servers. They take only an app registered with Google; a desktop app counts as public and its secret is optional (https://developers.google.com/identity/protocols/oauth2/native-app).
* **Slack**: https://docs.slack.dev/ai/slack-mcp-server/. Only apps in Slack's Marketplace and apps internal to one workspace may use the server; the Marketplace asks for at least 10 active workspaces and 20 people a month.
* **GitHub, signed in to without a token**: https://github.com/github/github-mcp-server/blob/main/docs/host-integration.md. It takes a registered app; its device sign-in needs the public id alone.
* **Calendly**: only apps whose way back is an https address (https://developer.calendly.com/calendly-mcp-server); beginning it from MOSS on 2026-12-24 was refused for that.
* **PayPal** (2026-12-25): its page (https://developer.paypal.com/ai-tools/mcp-server) names `https://mcp.paypal.com/http`, which answers "not found". `https://mcp.paypal.com/mcp` works and leads to PayPal's own login, but only the description its sign-in service publishes names it, no page. Once a page does, the entry is offered.
* **Zapier**: only the apps Zapier names sign in; any other needs a token from its page (https://docs.zapier.com/mcp/overview/how-connections-work). What is asked and answered passes through Zapier.
* **Dropbox**: only the apps it names.

### Open questions about Google's review, before anybody registers MOSS for everyone

* Reading mail and reading all of Drive are "restricted" scopes: a review that "can potentially take several weeks to complete" and a yearly assessment by an outside company. Google's pages differ on who needs that assessment: an app that can "access data from or through a third-party server" (https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification), or every app that asks for such scopes (https://support.google.com/cloud/answer/13465431). **Neither says what it costs.**
* **Whether a mail sent to the maker of a language model counts as going through a third party's server** isn't said. The policy lets the data go to others only with the person's consent, for a feature they see (https://developers.google.com/terms/api-services-user-data-policy).
* Until the review is through, at most 100 people can ever sign in, behind a warning. An app a person makes for their own account only ("Personal") needs no review (https://support.google.com/cloud/answer/15549945).

## No connector

A bot offers these in the person's own signed-in browser instead, and looks for no stranger's server:

* **WhatsApp**: Meta's server is for businesses. **Outlook** with a personal account: Microsoft's server signs in work and school accounts. **Discord**: a server answers at mcp.discord.com, but no page of Discord's says who may use it.
* **Telegram** (https://telegram.org/tos/content-licensing) and **Spotify** forbid giving what comes through their interfaces to language models.

* Read on 2026-12-25. **Unsplash** has no server of its own, and its rules say an app shall not ask people to register as developers for a key (https://help.unsplash.com/en/articles/2511245-unsplash-api-guidelines).
  **Figma** lets in only the apps of its catalogue, with a waitlist (https://developers.figma.com/docs/figma-mcp-server/remote-server-installation/). **Shopify**: a direct connection only opens a new store and can't reach one
  the person has (https://shopify.dev/docs/api/shopify-mcp).
* **Asana** (https://developers.asana.com/docs/integrating-with-asanas-mcp-server), **HubSpot** (https://developers.hubspot.com/docs/apps/developer-platform/build-apps/integrate-with-the-remote-hubspot-mcp-server),
  **Box** (https://developer.box.com/guides/box-mcp/setup) and **Zoom** (https://developers.zoom.us/docs/mcp/) take only an app registered with them, for which the person needs a developer's or an administrator's page there.
  Each could be set up once like Canva; none is built.

## Pictures

A service is shown with its maker's own small logo where the maker offers it and its rules don't stand against this use, else with its first letter: the files, their sources and what each page says are in
`packages/core/src/registry/connector-pictures/THIRD-PARTY.md`.
