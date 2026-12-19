---
title: Pairing your devices
description: Pair your environments with a code, or a phone with a picture of it, then compare four words on both screens. No account needed. This page also covers the list of your devices and removing one.
---

> **Not released yet.** This page describes MOSS as it is being built for the first release.

Pair two of your environments once, and a bot can work on either of them: its files and commands run on the environment that holds them, under that environment's own approval level. You don't need an account to pair.

## Pair two environments

On both environments, open MOSS's Settings (press **You** at the bottom of the list of bots) and find **Devices**, then **Pair a device**.

1. On the first environment, press **Show a code**. MOSS shows a code, a picture of it to scan with a phone's camera, and until when it works. A code works for up to 10 minutes.
2. On the second environment, type the code in **Code from another device** and press **Join**.
3. A card now asks you to compare **four words** with the other device's screen. The words are on the card, not on the settings page. When the four words are the same on both screens, press the card's button. If they differ, don't: someone else may be in the middle.

That's it: the two environments are paired. A code that ran out says *The code stopped working*; show a new one to try again. **Cancel** stops a pairing you started.

The same steps will pair a phone once the [phone apps](/docs/phones/) are out (not in this release yet): the phone scans the picture, then you compare the four words.

## Your devices

**Devices** lists each paired device with its kind (*Environment*, *Phone*, *Tablet*, *Cloud environment*, *Browser*; phones and cloud environments are not in this release yet) and *online now* or when it was last seen. The environment you are on says *(this environment)*.

Your devices talk to each other over one encrypted link per pair, directly where they can and through a relay where they can't. [Relays](/docs/relays/) says how to choose one, and [What leaves your environment](/docs/privacy/#paired-devices) what each service involved can see.

## Removing a device

Press **Remove** beside it and answer the card. The environment ends that device's pairing and cuts its link at once; the device can't reach it again until it is paired anew. Do this for a lost phone or an environment you no longer use.
