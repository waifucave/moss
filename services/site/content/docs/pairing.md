---
title: Pairing your devices
description: Pair your environments with a code, or a phone with a picture of it, then compare four words on both screens. No account needed. This page also covers the list of your devices, leaving, removing one and choosing the main environment.
---

> **Not released yet.** This page describes MOSS as it is being built for the first release.

Pair two of your environments once, and a bot can work on either of them: its files and commands run on the environment that holds them, under that environment's own approval level. You don't need an account to pair.

Your devices are one group. Pair a new one with any of them, confirm it once, and all of them have it. When two groups pair, they become one.

## Pair two environments

On both environments, open **Settings** and **Devices**, then find **Pair a device**. In MOSS, Settings is behind the person button (**You**) at the foot of the strip of bots. MOSS Code has the same page.

1. On the first environment, press **Show a code**. MOSS shows a code, a picture of it to scan with a phone's camera, and until when it works. A code works for up to 10 minutes.
2. On the second environment, type the code in **Code from another device** and press **Join**.
3. Compare the four words on the second environment with the card on the first. Confirm on the first environment only if the words match. Otherwise, cancel.

That's it: the two environments are paired. In a terminal it is `moss device pair` on the first, where you type the four words to confirm, and `moss device pair --join` on the second, which asks only for the code. A code that ran out says *The code stopped working*; show a new one to try again. **Cancel** stops a pairing you started.

On [iPhone and Android](/docs/phones/), scan the QR code, in the app or with the phone's own camera, and compare the four words. Confirm on the environment that showed the code: the phone asks you nothing, says which environment it joins and waits. **Cancel** there stops it. To enter it manually on your phone, choose **Copy pairing text** in the environment showing the QR code and paste the full text into **Enter a code**. The short code is for another environment. Pair once for both apps. The second app joins automatically when you open it on the same phone. Scanning the code of an environment your phone is paired with already doesn't add it twice: the phone finds it again and opens it.

## Your devices

**Devices** shows each device’s kind and whether it is online or when it was last seen. The one you are on says *This device*, and the [main environment](/docs/computers/#the-main-environment) says *Main*.

Your devices talk to each other over one encrypted link per pair, directly where they can and through a relay where they can't. [Relays](/docs/relays/) says how to choose one, and [What leaves your environment](/docs/privacy/#paired-devices) what each service involved can see.

## Changing the group

Each change asks you on a card first.

- **Remove**, beside another device, puts it out of the group. Your devices that are on cut their links to it at once, and one that is off does so as soon as it is back and hears of it: from the others, or from your account where it is signed in. Do this for a lost phone or an environment you no longer use.
- **Leave**, beside the device you are on, takes that one out.
- **Transfer main**, beside the main environment, makes another environment the main one. While you have other environments, the main one can leave or be removed only after that.

A device that is out can come back by being paired again. One you removed comes back as a new device: a phone makes itself a new key when you pair it, and a removed environment signs out, restarts MOSS once and then has one. It keeps its name and settings. Until it has restarted, a pairing says so; pair it again a moment later. Keys and sign-ins it already had can't be taken back from a lost device: change those at their providers.
