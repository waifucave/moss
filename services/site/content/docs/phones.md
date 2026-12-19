---
title: The phone apps
description: MOSS and MOSS Code for iPhone and Android are being built. This page says what they are being built to do, what a paired phone may do on your environment, and what to do if you lose one.
---

> **Being built.** The phone apps are not out yet, and the desktop release doesn't wait for them. This page describes what they are being built to do; things may change before they ship.

## Two apps

Each desktop app gets a phone app of its own, on iPhone and on Android:

- **MOSS** on the phone is your list of bots, with a few pinned at the top as large faces, and their conversations.
- **MOSS Code** on the phone is your coding sessions: what each one is doing, its history, and starting a new one.

The iPhone apps are built with Apple's own components and the Android apps with Android's, over one shared core that holds the link, pairing, keys and card answers for all four.

## Pairing

Each phone app pairs with your environment on its own, so a phone with both apps counts as two devices. You pair the way you [pair two environments](/docs/pairing/): scan the code your environment shows, then check that the same four words show on both screens. The code is also a link: you can point the phone's own Camera at it and tap the banner, which opens the right app. The app asks first ("Pair this phone with an environment?") and starts nothing until you tap Go on, then shows the same four-word check. The environment's pairing screen asks which app the phone is for, MOSS or MOSS Code, and an app that is shown the other one's code tells you to open the other.

The phone and the environment then talk over one encrypted link. When they can't connect directly, a relay carries the traffic, still encrypted end to end. [What leaves your environment](/docs/privacy/#paired-devices) says what a relay can see.

## What a paired phone can do

A paired phone is a remote control for your environment. From it you can:

- read your bots, their conversations and your coding sessions, and send them messages;
- answer cards, the same cards the desktop shows (your answer is signed with a key that only that phone holds). A card is answered on the phone only once the phone has shown all of it: a card longer than the screen waits until you scroll to its end;
- interrupt or stop what a bot or a session is doing, and pause your bots;
- start a coding session in any folder on the environment: starting one raises the same cards as on the desktop, and you answer them on the phone;
- make a bot, with a name and a model;
- send a file to a bot or a session, up to 50 MiB a file and 10 files a message;
- see activity, routines and usage;
- lower an environment's approval level, so it asks more (a phone can't raise one: do that on the environment), choose which environment is the main one, and rename or remove your devices (choosing the main environment and removing a device each raise a card);
- watch a bot's browser;
- lend a bot its own browser: while MOSS is open on an iPhone, a bot can attach to the phone (`attach_environment`) and open its browser tabs there. See [One folder tree](/docs/environments/).

It can't delete or edit a bot, pair a new device, install plugins or change MOSS's other settings.

**Anyone holding your paired, unlocked phone can do all of this.** Keep the phone locked.

## Watching and controlling an environment

A paired phone can also watch an environment's screen and drive it, with touches and the keyboard. On a Mac, the program that shares the screen is **MOSS Screen**, and you allow it two things in MOSS's Settings, where the row **Screen viewing** has an **Allow…** button: Screen Recording, to view the screen, and Accessibility, to control it. Until Screen Recording is allowed the phone says so instead of showing the screen. Without Accessibility the phone can still watch, and says that control needs it.

On a Mac, macOS may ask again about once a month to keep allowing screen viewing; until someone clicks Allow at that Mac, viewing from the phone stops and says why.

The environment can also be a Windows or a Linux one. What it needs:

- **Windows:** nothing. There is nothing to allow, and the row **Screen viewing** in Settings says so. Windows' own protected windows can't be controlled: the windows of programs run as administrator, the prompt that asks to allow a program, and the lock and sign-in screens.
- **Linux on X11:** nothing; the row says there is nothing to allow.
- **Linux on Wayland:** the desktop's own dialog, which asks someone at that environment to allow it. **Allow…** in Settings asks ahead of time; where the desktop keeps the choice, a later watch from your phone needs no one there. Until then the phone says it is waiting for someone at the environment. A desktop built on wlroots, such as Sway or Hyprland, can be watched but not controlled.

On a Windows or Linux environment, holding ⌘ on a hardware keyboard sends Ctrl, so ⌘C copies there. On Linux, an environment with no H.264 encoder shows still pictures instead of video. Nobody has to be signed in at a Mac or a Windows environment's screen for it to be listed, but on Linux someone has to be signed in to a desktop.

## Notifications

**Not in this release yet:** the push service isn't running. When it is, this is how it works. When something needs you, the phone gets a push that says only how many things are waiting: *You have 3 updates*. It never carries what they are. The app then connects to your environment itself to fetch them, so the push service never sees your bots' words.

## If you lose a phone

Remove it from any of your environments: in MOSS's Settings, under **Devices**, press **Remove** beside the phone, then answer the card. The environment ends the phone's pairing and cuts its link, and the phone can't reach that environment again until it is paired anew.
