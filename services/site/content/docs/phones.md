---
title: The phone apps
description: Choose MOSS or MOSS Code on iPhone and Android, pair with your environments, work on any of them and change settings.
---

> **Not released yet.** Both phone apps are in development.

## Which app to open

- **MOSS** is for your bots. Choose **New bot**, say what it should do, or open an existing conversation to send a message or check a routine. A bot's settings, on **Instructions**, hold what it should do.
- **MOSS Code** is for coding sessions. Start a session in a folder on your environment or pick up an existing one.

Both apps run on iPhone and Android and share the same connection and pairing code. Your own environments do the work. Keep the environment you want to use awake, online and running MOSS. If all your environments are asleep, the phone cannot run a chat on its own.

## Pair a phone

1. On the environment, open MOSS → **Settings** → **Devices**. Under **Pair a device**, choose **Show a code**.
2. Open MOSS or MOSS Code on the phone. On the welcome screen, tap **Get started**, then **Scan a code**. Scan the QR code for the app you opened.
3. Compare the four words on the phone with the card on the environment. If they match, confirm once on the environment. The phone waits for that answer. Cancel if the words differ.

Pair once. Your devices are [one group](/docs/pairing/): the phone then has all of your environments, with no second scan. When you open the other app on the same phone, it joins automatically.

While **Connecting** is on screen, the app is reaching your environment. If it can’t connect, check that the environment is awake and running MOSS, then tap **Try again**. Use **Pair another environment** to add a different one.

The connection is encrypted end to end, even through a [relay](/docs/relays/).

Before your first message each app says where your messages go: to your environment, and from there to the AI company you chose on it. Tap **Agree and continue**. It asks once on each phone.

To look around first, tap **Try a demo** at the bottom of the welcome screen. It needs no environment, everything in it is made up, and nothing of it is kept.

## Your environments

**Settings** → **This phone** → **Environments** lists the environments the phone can connect to. Tap a name to connect through that one. MOSS Code shows the coding sessions of all of them, whichever one the phone is connected to. **Add an environment** scans the code of one that isn't paired with your other devices yet.

## Coding sessions on iPhone and Android

Open MOSS Code. The sessions list has your projects, your [chats](/docs/moss-code/#chats) and your folders with their sessions. Tap an environment name at the top to narrow the list, or **All** to show them together.

Open a session and tap **Session actions** at the top.

- **Rename** changes the title. **Pin** keeps the session near the top. Choose **Unpin** to undo it.
- **Archive** moves the session out of the active list. Choose **Archived** in the list menu to find it again.
- **Changes** shows what changed. **Files** lets you browse the session’s folder.
- **Move** takes the session [to another of your environments](/docs/sessions/#move-a-session-to-another-environment).
- **Side chats** opens the [side chats](/docs/moss-code/#side-chats) of the session, if it has any.

## Private chats

In MOSS Code on iPhone, tap the lock at the top of the page where you start a session. On Android, start a session, tap the folder or **Chat** above the message box and choose **Private chat**.

Save any files you need before choosing **Close and delete**. MOSS also deletes the chat and its files if the phone stays disconnected for one minute or the engine restarts. Your [model provider](/docs/privacy/#your-model-provider) still receives what you send.

## Phone notifications

[Choose which replies and requests reach your phone](/docs/phone-notifications/) when the app is closed.

## Settings and conversations

Open **Settings** and search for a setting by name. Each app shows the settings the engine lists for it. If several environments are available, check **Environment** before making a change. Some rows only show a value. Others tell you to make the change on the environment itself. You can change the [approval level](/docs/approvals/) from the phone. Choosing **Fully automatic** asks for confirmation on the phone.

- In MOSS, tap the face at the top of a conversation to [change the bot’s look](/docs/faces/). Press and hold it for the bot's settings.
- In MOSS Code on iPhone or Android, open **Settings** → **Shard** to [edit your shard](/docs/shard/).
- Send up to ten files in a message, up to 50 MiB each.
- In either app, open [files in replies](/docs/reply-files/) and answer [approval cards](/docs/where-cards-show/). Scroll to the end of a long card to answer it.

If a bot asks for a password or key, use its [private entry card](/docs/secrets/). Type the value on the phone and tap **Save**. It goes to the environment’s credential store. The app keeps no copy on your phone.

**Keep your phone locked.** Anyone with your unlocked phone can use its pairings.

## Use the built-in browser on your phone

Keep MOSS or MOSS Code open and connected on your iPhone, Android phone or tablet. Ask your bot or coding agent to attach to [that environment](/docs/computers/) and open a page. You’ll see the page as the agent works.

Touch the page to take over. You can scroll, type or sign in yourself. Tap **Give back** to let the agent continue, or **Done** to leave the page. If the link ends while you’re using the tab, it stays open for you until you leave.

Each tab has its own sign-ins. Some sites ignore automated clicks and typing. Tabs on the phone don’t save downloads. If Android doesn’t offer the browser, update Android System WebView and reopen the app.

## Watching and controlling an environment

A paired phone can also watch an environment's screen and drive it, with touches and the keyboard. In MOSS Code it is **Screen** under the environment you choose on **Environments**; in MOSS it is under **Environment**, behind the grid sign at the end of the bar (on an iPad, in the strip on the right). The phone goes to that environment and opens its screen; if it isn't paired with it yet, it offers to pair. On a Mac, the program that shares the screen is **MOSS Screen**, and you allow it two things in MOSS's Settings, where the row **Screen viewing** has an **Allow…** button: Screen Recording, to view the screen, and Accessibility, to control it. Until Screen Recording is allowed the phone says so instead of showing the screen. Without Accessibility the phone can still watch, and says that control needs it.

**Allow…** opens a small window beside System Settings that says what to switch on, one thing after the other, and closes when both are on. If macOS asks to quit MOSS Screen, press either button; the window stays.

On a Mac, macOS may ask again about once a month to keep allowing screen viewing; until someone clicks Allow at that Mac, viewing from the phone stops and says why.

The environment can also be a Windows or a Linux one. What it needs:

- **Windows:** nothing. There is nothing to allow, and the row **Screen viewing** in Settings says so. Windows' own protected windows can't be controlled: the windows of programs run as administrator, the prompt that asks to allow a program, and the lock and sign-in screens.
- **Linux on X11:** nothing; the row says there is nothing to allow.
- **Linux on Wayland:** the desktop's own dialog, which asks someone at that environment to allow it. **Allow…** in Settings asks ahead of time; where the desktop keeps the choice, a later watch from your phone needs no one there. Until then the phone says it is waiting for someone at the environment. A desktop built on wlroots, such as Sway or Hyprland, can be watched but not controlled.

**When no one is there.** Before you rely on it, look at the lines under the screen: they say what doesn't work at that environment while no one is at it. For example:

- After a restart someone has to sign in there first, unless the environment signs in by itself.
- An environment that is asleep can't be reached. Its setting for sleep decides that. A display that is only off comes on when you watch a Mac, and with your first touch on Windows.
- A Mac's lock screen can be seen, and you can type on it. Windows' lock screen can't.

**From outside your home** the picture comes straight from the environment when it can. When it has to go through a relay it has less detail, and the screen says so. A minute through a relay is at most about 4.5 MB.

**The buttons beside the screen.** **Clipboard** has **Copy**, which brings what is marked there onto the phone, and **Paste**, which sends what is on the phone: text and pictures, with the limits below. The phone's clipboard is read only when you paste. **Sound** lets you hear the environment on the phone; it is off each time you open a screen, stops when you unplug your headphones, and is heard even when the phone is on silent, because you turned it on. On a Mac with the current MOSS, **Sound** opens a list: **All sound**, **Only the app in front**, or one of the apps that play something right now. Your choice is for this screen, until you close it. If that app is closed there, you hear nothing until it is opened again or you choose something else. **More** has the other displays, **Direct touch**, and how the connection runs. A button is there only when that environment offers it: one with an older MOSS, or Linux with Wayland, has no **Clipboard**. The phone stays awake while you watch.

**From another environment** you can watch and control a screen in the same way: **Environment** in the strip on the right of MOSS, and the **Screen** tab of the side panel in MOSS Code. Between two Macs, what you copy there can be pasted here and the other way round while you control it: text and pictures, up to 8 MB. Through a relay it is text alone, up to 256 KB. Files, and formatting in text, don't go this way.

On a Windows or Linux environment, holding ⌘ on a hardware keyboard sends Ctrl, so ⌘C copies there. On Linux, an environment with no H.264 encoder shows still pictures instead of video. Nobody has to be signed in at a Mac or a Windows environment's screen for it to be listed, but on Linux someone has to be signed in to a desktop.

## A newer version of the phone app

On an iPhone or iPad, TestFlight or the App Store brings it. An Android app that you got from the website says so at the top of its **Settings** when the environment it is connected to runs a later version. Tap **Look for a newer version**: if there is one on the website, install it over the old one. Your pairings stay.

## If you lose a phone

On any of your environments, open MOSS → **Settings** → **Devices**. Press **Remove** beside the phone and answer the card. The phone is then out on all of your devices; one that is off cuts it off as soon as it is back and hears of it. To use the phone again, pair it again.

## The MOSS folder on your phone

Bots and agents attach to your phone to read and change files in its MOSS folder. They can transfer files there from any environment. Ask for it in your own words: "put the packing list on my phone", or "read the notes I saved in the MOSS folder on my phone". They see nothing else on the phone: no photos, and no other app's files.

- **On an iPhone** the folder is in Files, under **On My iPhone**. **On Android** it is a place of its own in the Files app.
- In MOSS on the phone, **Settings, This phone** shows how much is in it, and **Open in Files** goes there.
- It works while MOSS is open on the phone. When it is not, the bot tells you so and asks you to open it.
- Your environment’s approval level applies. Below **Fully automatic**, a bot asks before it deletes a file there.
