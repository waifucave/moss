# Connecting everyday services

What was read about each service, and what is still open. The list itself is `packages/core/src/registry/connector-list.ts`; how it works is in
`docs/moss-spec.md` ("The connectors MOSS knows by itself"). Everything here was read on the makers' own pages on 2026-12-24. Who changes an entry
reads its page again.

## The person's own apps on a Mac

Calendar, Mail, Messages (sending), message history, Reminders, Contacts and Notes are parts of MOSS's own tree (`plugins/moss/plugins/mac-*`), each off until
the person connects it. MOSS Connect, a small app with no window (`plugins/moss/plugins/mac-connect`), does the work and holds macOS's permissions. The
accounts the person added in macOS are in these apps already, Google's and Outlook's too, so on a Mac this is the way to Gmail and Google Calendar
that needs no registration with anybody.

| Part | What macOS asks | Its page in System Settings › Privacy & Security |
| :- | :- | :- |
| Calendar | "MOSS Connect" would like full access to your Calendar | Calendars |
| Reminders | the same for Reminders | Reminders |
| Contacts | access to your contacts | Contacts |
| Mail, Notes, Messages (sending) | to control that app | Automation, under MOSS Connect |
| Message history | nothing: the person turns the switch themselves | Full Disk Access |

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

## Services MOSS signs in to by itself

Fastmail, Cal.com, TickTick, Any.do, Evernote, Granola, Readwise and Raindrop: the maker's page says any app may connect, and the server's sign-in service takes MOSS in
by itself. Each sign-in was begun once on 2026-12-24 from a CI machine, with nobody's account, and reached the maker's own page (Fastmail's and Raindrop's need a real browser to
draw it). Nobody has signed in through MOSS yet. A new one is begun the same way before it is in the list: `packages/core/scripts/connector-sign-ins.ts <id>`, or the
workflow "connector sign-ins".

The app is named MOSS at the maker's: a service that reads who asks at an address is given MOSS's own page (`https://moss.waifucave.com/oauth-client.json`), and one that
registers the app is given the same name by the agent SDK (from 0.0.143).

## GitHub from a session's own shell

A bot's commands, and MOSS's coding agent's, stay in the sandbox: no network, and the person's sign-ins closed. `gh` and `git` to github.com work there all the same, by the person's own `gh`
(`packages/core/src/github/`): two small stand-ins on the session's PATH hand each call to the engine through the session's temp folder, and the engine runs that one program. A look runs at
once; what changes something on GitHub is judged by the session's level, on the ordinary card for a command; `gh auth`, `config`, `alias`, extensions and keys are not part of it, so the token never
comes into the conversation. Files a call names are read, and what it downloads is written, by the sandbox's side; `git` works against a copy the engine keeps in `<home>/github/repos` (two weeks
after its last use it goes), and a push reaches the engine as a pack. It opens two things: everything the person's sign-in can read, private repositories included, and one way out, to GitHub
alone. Where nobody is signed in the answer names the connector instead. macOS and Linux; on Windows a bot still reads the line about the closed sign-in and proposes the connector.

## Which Mac answers

The person's own apps (`MAC_PARTS`) answer from the session's home when home has them connected, whatever it is attached to: only a part with a helper of its own, which acts on a screen,
follows the attachment (`PluginMcp.#followsAttach`). When home doesn't have one, the tool search finds it on the environment that does, without attaching there, and `run_tool` runs it there
under that environment's level and cards; it names every environment that has it, and says so when the only one is off. `run_tool` also reaches another Mac's app when home has its own and the
person means the other. `Suggest` offers none that is connected on an environment that is on. What an environment has is known from its last hello while this engine runs: after a restart of
this engine an environment that is off is known again once it was on.

## Set up once by the person: Google and GitHub

`plugins/moss/plugins/google` reaches Gmail, Google Calendar and Google Drive with a Google app the person makes for themselves, on Google's one page for it
(https://developers.google.com/workspace/guides/configure-mcp-servers, "Quick setup for personal use"). Its own page in MOSS has the steps and the two fields. A bot that needs it proposes it with a
small card, "Set up Google?", whose yes opens that page in Settings, in the app the conversation is in, and turns nothing on; the bot is told once a sign-in is made (GitHub: once it
runs with the token). A no is kept until the person names the service themselves. On a phone the card says where the steps are: a sign-in has to come back to the computer MOSS runs on,
so none is begun there. **Nobody has tried it with Google yet**; the sign-in with a fixed app id is tested against a made-up service.
Not known until somebody does: whether Google takes the runtime's way back (`http://127.0.0.1:<port>/callback`) and its `resource` parameter.

A yes given on another device opens nothing: the bot is told that the steps are on the computer, and says so. `Glossary` finds these services by name like any other that isn't connected.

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

## Held back

* **Google for everyone** (Gmail, Calendar, Drive, and Docs, Sheets, Tasks, Contacts, Chat): Google's own servers, https://developers.google.com/workspace/guides/configure-mcp-servers. They take only an app registered with Google; a desktop app counts as public and its secret is optional (https://developers.google.com/identity/protocols/oauth2/native-app).
* **Slack**: https://docs.slack.dev/ai/slack-mcp-server/. Only apps in Slack's Marketplace and apps internal to one workspace may use the server; the Marketplace asks for at least 10 active workspaces and 20 people a month.
* **GitHub, signed in to without a token**: https://github.com/github/github-mcp-server/blob/main/docs/host-integration.md. It takes a registered app; its device sign-in needs the public id alone.
* **Calendly**: only apps whose way back is an https address (https://developer.calendly.com/calendly-mcp-server); beginning it from MOSS on 2026-12-24 was refused for that.
* **Zapier**: only the apps Zapier names sign in; any other needs a token from its page (https://docs.zapier.com/mcp/overview/how-connections-work). What is asked and answered passes through Zapier.
* **Canva**: needs an app of its own with a secret and Canva's check (https://www.canva.dev/docs/apps/mcp/access/). **Dropbox**: only the apps it names.

### Open questions about Google's review, before anybody registers MOSS for everyone

* Reading mail and reading all of Drive are "restricted" scopes: a review that "can potentially take several weeks to complete" and a yearly assessment by an outside company. Google's pages differ on who needs that assessment: an app that can "access data from or through a third-party server" (https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification), or every app that asks for such scopes (https://support.google.com/cloud/answer/13465431). **Neither says what it costs.**
* **Whether a mail sent to the maker of a language model counts as going through a third party's server** isn't said. The policy lets the data go to others only with the person's consent, for a feature they see (https://developers.google.com/terms/api-services-user-data-policy).
* Until the review is through, at most 100 people can ever sign in, behind a warning. An app a person makes for their own account only ("Personal") needs no review (https://support.google.com/cloud/answer/15549945).

## No connector

A bot offers these in the person's own signed-in browser instead, and looks for no stranger's server:

* **WhatsApp**: Meta's server is for businesses. **Outlook** with a personal account: Microsoft's server signs in work and school accounts. **Discord**: a server answers at mcp.discord.com, but no page of Discord's says who may use it.
* **Telegram** (https://telegram.org/tos/content-licensing) and **Spotify** forbid giving what comes through their interfaces to language models.

## Pictures

A service is shown with its maker's own small logo where the maker's page allows it for this use, else with its first letter: the files, their sources and what each page says are in
`packages/core/src/registry/connector-pictures/THIRD-PARTY.md`.
