---
title: Privacy
description: What the MOSS phone and desktop apps keep, what leaves your devices, who gets it and how to delete it.
---

{{draft}}

This is for MOSS and MOSS Code: the apps for iPhone, iPad and Android, and the desktop apps on your own environments, the computers MOSS runs on. The longer list, connection by connection, is in [What leaves your environment](/docs/privacy/).

## In short

- Your conversations, bots and files are on your own environments. MOSS has no server that stores them.
- What you write to a bot goes to the AI company you chose on your environment.
- You need no account. There are no ads, and nothing follows you across apps or websites.
- The phone apps send no usage or crash reports to us. An environment sends counts only if you turn that on.

## Who is responsible

{{responsible}}

## What the phone apps do with your data

**Messages, voice and files.** What you write, say or attach goes from the phone to the environment you paired it with, over a connection that is encrypted end to end. The environment does the work and sends the answer back. Each phone app says so before your first message and asks you to agree.

**What stays on the phone.** The app keeps the keys of your pairings in the phone's protected storage, and small choices such as the language, your pinned bots and the conversation you had open last. The keys work on that phone only and don't go to iCloud. On Android nothing of the app is backed up. On an iPhone or iPad the small choices and the app's MOSS folder are in the device's own backup, if you make one. Files and pictures you open are kept for a while in the app's temporary storage. What a bot puts into the app's MOSS folder stays there until you or the bot deletes it. On Android, a message you haven't sent yet is kept until you send it or close the app. Conversations are read from your environment each time.

**The camera** reads the pairing code and takes pictures you want to send. **The microphone** is used when you dictate or talk. The phone itself writes down what you dictate. When you talk with a bot or a session, the sound goes to your environment and from there, for as long as the talk lasts, to the company you picked to talk through: {{talk-makers}}, with what it needs to answer you. **Photos and files** are read only when you pick them. **The local network** is used to reach your environment at home. The apps don't read your location or your contacts.

**Maps.** When an answer has a map, an iPhone or iPad loads it from Apple. An Android phone loads the streets from OpenStreetMap, once you ask for them. Both then see your IP address and the area you look at.

**Web pages** you open in the app's browser go to those sites, as in any browser.

**Notifications**, where a build has them and you turn them on, go from your environment through a WaifuCave service to Apple or Google and on to your phone. The text is encrypted for your phone: none of the three can read it. The service sees your account, which app, your phone's push address, how many things wait for you (the number on the app) and when something was sent. When something is over, a silent message takes its notification away.

**Reporting an answer**, where the app offers it, sends that answer, the words you add, and the app's name and version to the address the page names. It happens only when you press Send.

## Who else gets something

**The AI company you chose** gets what you write and what the bot reads to answer you: files, pages, command output and pictures. You choose the company on your environment, with your own key or sign-in, and its own terms and privacy policy hold for what it does with it. When a bot makes or changes a picture, what is asked for and any picture to change go to the company whose image model does it, which can be another one than the chat's. With a voice set up, the text a bot speaks goes to the company whose voice it is. A model that runs on your environment sends nothing to anyone.

**Counts, if you turn them on.** In **Settings → Telemetry** you can let an environment send counts to WaifuCave: which built-in tools ran, failures by their code, startup times and how fast models answer. Each has its own switch, and all are off until you turn them on. This version has no service to send them to, so nothing is sent. A report would hold no text, no names and no account. The service would see the IP address a report comes from while it arrives, and not keep it. [Every field](/docs/privacy/#report-fields) is listed.

**Between your devices**, when they can't connect directly, a relay passes the traffic on. That is one of n0's public relays, unless you chose your own. A relay can't read what your devices say. It sees their IP addresses, which of them are online and how much they send. A WaifuCave service helps your environments find each other. It holds their public keys and sealed address records. Public servers at Cloudflare and Google tell your devices their network address and the time, and see their IP address.

**Web searches** by a bot go from your environment to Exa, a search company, unless you turn them off. **Services you connect** get what your bots look up or write there, under your account.

**GitHub** delivers the desktop apps' updates and sees your IP address. **Apple or Google** delivers the phone apps when you get them from TestFlight, the App Store or Google Play, under their own policies.

**A WaifuCave account** is optional. It holds your sign-in, and the names and public keys of your devices.

We don't sell data, and we don't use it for advertising.

## How long, and how to delete it

- **On your environments**, your conversations, bots and files stay until you delete them. How fast each model answered is kept for 4 weeks, without any text. Delete a conversation or a bot in the app, or use **Erase everything** in Settings.
- **On the phone**, **Unpair** in the app's Settings removes the pairing, and deleting the app removes the rest.
- **An account** you made is deleted for good from your environment. [How to delete it](/delete-account/) says what goes and what stays.

## Children

MOSS is for people 13 and older.

## Your rights

You can ask what we hold about you, and have it corrected or deleted. Write to the address under **Who is responsible**. Without an account we hold nothing that names you.

You can also complain to the data protection authority of your country.

## Changes

When this policy changes, the new one stands here with its date.
