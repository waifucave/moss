# What the two stores show

The same extension in the Chrome Web Store (id `flfkppajaamjgfmdljlklfdffkdcmicc`) and in Edge Add-ons (id
`bapmmpefcbjabfdfeehimdhldpjaoemd`). The Edge texts name no other browser: its store doesn't allow it.

## Chrome Web Store

**Title** (from the package): OpenSky for Chrome

**Summary** (from the package): Agents in MOSS work in this browser, in tabs of their own, while you go on in yours. Needs the MOSS app on this computer.

**Category:** Workflow & Planning

**Description**

Let the agents in MOSS use your browser, without giving up your own tabs.

MOSS is an app for your computer in which bots and coding agents do things for you. With OpenSky for Chrome they can work in the
browser you already use: look something up behind a sign-in, fill in a form, check an order, read a dashboard.

• They work in tabs of their own, in the background, in a group named OpenSky.
• You go on with what you do. Your own tabs are never touched, nor listed.
• They are signed in wherever you are signed in, so there is nothing to set up again.
• While an agent works, the button in the toolbar is a red STOP. One click stops it.

How to connect it
1. Add the extension. A page opens and says whether it is connected.
2. In MOSS on the same computer, open Settings, then OpenSky, and turn on "Connect Chrome". If MOSS brought you here, that is done.

You need the MOSS app on this computer (Mac, Windows or Linux). The extension does nothing without it.

What it reads
Agents read and act on the pages in their own tabs, and nowhere else. What they read goes to MOSS on this computer, and from there
to the AI model you chose in MOSS. The extension has no servers, no accounts, no analytics and no ads. It never reads cookies or saved
passwords.

If you had this extension under its earlier name: it asks you once whether agents in MOSS may work in this browser. Until you press
Allow, nothing connects to MOSS. The app you used it with goes on working as before.

Chrome is a trademark of Google LLC.

**What's new in 1.3.0**

New name, new icon. Agents in MOSS can now work in this browser, in tabs of their own. If you had the extension before, it asks you first.

**Single purpose**

Lets the agents of an app on the same computer (MOSS), which the user has connected, work in the user's browser on the user's request.

**Why it needs each permission**

- `debugger`: the only way to click, type, scroll and take a picture in a background tab without bringing it to the front. Attached only
  to a tab an agent is working in, detached when it is done; only an allowlist of commands is let through.
- `tabs`: to open the agent's own tabs, to know their address and title, and to close them when it is done.
- `tabGroups`: to keep the agent's tabs in a group with a name, so that the user can tell them from their own.
- `nativeMessaging`: the connection to the app on the same computer. The extension talks to nothing else.
- `scripting`: to show in the page that an agent is working there, and to hide that while a picture is taken. It runs in the
  extension's isolated context.
- `storage`: the user's yes or no, a random id for this browser profile, and which tabs are the agent's.
- `<all_urls>`: the user decides which sites a task is about, so it can't be known in advance. Pages are read only in tabs an agent
  is working in.
- `history`, `bookmarks`, `downloads` (optional, off, asked for only on the user's click in the menu): for an earlier app of ours that
  the extension still serves. Not used by MOSS.

**Remote code:** none. Everything it runs is in the package.

**Data it handles** (the store's form): Website content: yes. Web history: yes (the address and title of the tabs an agent works in; the
browser's history only with the optional permission). User activity: yes (for the earlier app: that a button was pressed or a form was sent
on a tab the user was asked to act on). Personally identifiable information, authentication information, financial, health, location,
personal communications: only as part of the content of a page the user asks an agent to work on, so "Website content" covers them.
Not sold; not used for anything but the single purpose; not used for creditworthiness or lending.

**For the reviewer**

1. Add the extension. A page opens: "Connect it in MOSS".
2. Install MOSS from its releases page (https://github.com/waifucave/moss/releases). In MOSS go to Settings, then OpenSky, and turn on
   "Connect Chrome". It says that the extension is being reviewed, and opens its store page: you have the extension already, so go back to
   its own page. It says "Connected".
3. In MOSS write: "Open example.com in my Chrome and tell me what it says." A tab opens in the background, in a group named OpenSky.
4. While it works the toolbar button is STOP.

## Edge Add-ons

**Name** (from the package): OpenSky for Edge

**Short description** (from the package): the same as above.

**Description:** the text above, with "OpenSky for Edge" for the name and "Connect Edge" for the switch, and without the line about the
trademark. It starts with what it depends on, as this store asks: "Needs the MOSS app on this computer (Mac, Windows or Linux)."

**Privacy policy:** `PRIVACY-EDGE.md`. **Notes for certification:** "For the reviewer" above, with "Connect Edge".
