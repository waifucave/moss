# OpenSky for Chrome / OpenSky for Edge: Privacy Policy

Effective with version 1.3.0 · Publisher: yanlingLabs

OpenSky for Chrome is a browser extension for Google Chrome and other Chromium-based browsers; on Microsoft Edge Add-ons it
is published as OpenSky for Edge, the same extension under another name. It lets the agents in **MOSS**, an app on your
computer, work in tabs of your browser when you ask them to. OpenSky is the part of MOSS that uses browsers and apps. This
policy covers the extension in every browser. Until version 1.2.0 the extension had another name and served another app;
"An earlier app" below says what that means if you still use it.

## In short

- The extension has no servers, no accounts, no analytics and no advertising. It makes no network requests of its own.
- What it reads from a page goes only to MOSS on the same computer, through the browser's native-messaging channel.
  yanlingLabs does not receive it.
- Agents in MOSS work only in tabs they opened themselves. They can't see or touch your other tabs.
- It never reads cookies, saved passwords, or a site's stored data.
- Nothing connects before you say yes.

## Your yes

If you add the extension, that is your yes: it connects to MOSS on this computer as soon as you have connected the browser in
MOSS as well. If you had the extension before version 1.3.0, it asks you once, and nothing connects to MOSS until you press
Allow. You can take it back at any time in the extension's toolbar menu: MOSS is disconnected at once, and the tabs its
agents opened are yours.

## What it reads, and when

The extension acts only on requests from MOSS on your computer, which makes them when you have asked an agent to do
something in your browser. Agents work in **tabs of their own**, opened in the background in groups named "OpenSky · …".
These are ordinary tabs of your browser profile, so a site you are signed in to is signed in there too, and an agent can
read and act on it as you. In those tabs, and nowhere else, the extension may:

- **Read the page:** its structure and text, the position of elements on it, its address and title, and pictures of the tab.
- **Act on the page:** clicks, typing, scrolling, choosing files you asked an agent to upload, and answering the page's
  dialogs, as the task requires.
- **Follow the page's loading:** the page's network requests (each one's address, method, status, type and timing, never its
  headers, cookies or the data sent with it) and the messages the page writes to its developer console. A page's answer to one
  such request may be read when a task needs it, a file the page sends for example.

Agents in MOSS can't list your other tabs or your windows, bring a tab or window to the front, search your history or
bookmarks, or use the browser's downloads.

To work in a tab the extension uses the browser's debugging interface (`chrome.debugger`), attached only to a tab an agent
is working in, and detached when the agent is done with it, after five minutes without use, or as soon as the connection
drops. The browser shows its own notice while it is attached. The extension refuses to work on the browser's own pages,
extension store pages, local files (`file:`), and `data:`, `blob:` and `filesystem:` documents. It never runs in private
windows.

## Where it goes

Everything the extension reads for an agent in MOSS goes to one place: MOSS on the same computer, over the browser's native
messaging channel (the native host `com.opensky.browser`, which MOSS puts in place when you connect the browser). The
extension sends it to no server, yanlingLabs' included.

MOSS uses it to carry out the task you gave the agent. Agents run on the AI model you choose in MOSS, so what an agent reads,
text and pictures of pages included, is sent to that model's provider to produce its answers, under that provider's terms and
privacy policy, unless you chose a model that runs on your own computer. MOSS keeps the conversation on your own devices.

## What it stores on your device

A few small records in the browser's extension storage:

- your yes or no, and whether you have been asked;
- a random identifier for this browser profile, so that MOSS recognises the same browser after a restart;
- the identifiers of the tabs and tab groups agents opened, so that one of your tabs is never taken for theirs (cleared when
  the browser restarts), and which tabs it is attached to (cleared when the browser quits).

It stores no page content, no addresses and no history. Removing the extension deletes these records.

## An earlier app

Until version 1.2.0 this extension served an earlier assistant app of ours for the Mac. If that app is installed on your Mac,
it goes on working with the extension as before, through its own native host (`com.winter.browser`), with records of its own.
It does not see the tabs of agents in MOSS, and they do not see its tabs. If you don't have that app, nothing in this section
happens. For that app, and only when it asks for a task you gave it, the extension may also:

- **list your open tabs** (address, title, and which one is active) and work in one of them, not only in tabs it opened;
- **save a file you asked for** into the folder the app works in on your Mac;
- **wait for you:** watch one tab for one thing it waits for (a click on one button, a form being sent, a field being
  changed, a text or title appearing or going away, the page moving on). It tells the app only that it happened, when, and the
  page's site and path (for a title, the title), never what you typed or the part of the address after "?" or "#";
- **bring a tab to the front**, only after you choose that in the app, when a page needs you (a sign-in, a code);
- with **optional permissions** that are off until you switch them on in the toolbar menu, and that you can switch off there:
  search your history (read only), search your bookmarks (read only), and save a file a page makes itself, by way of a folder
  of its own in your Downloads folder.

What that app reads goes only to it, on the same Mac, and from there to the AI model provider you chose in it.

## What the extension never does

- It does not sell your data, and gives it to nobody but the app on your computer that you connected.
- It does not use your data for advertising, profiling, credit or lending decisions, or anything other than the task you gave.
- It does not read cookies, saved passwords, or a site's local storage.
- It does not run code in a page's own context; the little code it uses to read pages and to show that an agent is working
  runs in an isolated context of its own.
- It does not close your tabs. It closes only tabs an agent opened.

The use of information received from Google APIs adheres to the
[Chrome Web Store User Data Policy](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq), including the
Limited Use requirements.

## Your controls

- **Stop:** while an agent is working in any tab, the extension's toolbar button is a red STOP. One click stops every agent in
  this browser.
- **Allow agents in MOSS:** in the toolbar menu; switching it off disconnects MOSS at once.
- **In MOSS:** Settings, then OpenSky, is where you connect or disconnect the browser and say which apps agents may use.
- **Remove it:** removing the extension ends all of the above and deletes its records.

## Children

The extension is not directed at children under 13 and does not knowingly collect data from them.

## Changes

If this policy changes, the new version is published at this address with the version it takes effect with. A change that lets
the extension handle data in a new way comes with an update of the extension and its store listing.

## Contact

Questions about this policy: open an issue at <https://github.com/waifucave/moss/issues>.
Security reports: <https://github.com/waifucave/moss/security/advisories/new>.
