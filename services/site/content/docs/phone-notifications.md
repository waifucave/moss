---
title: Phone notifications
description: Get a reply, a finished task or a request for your attention when the app is closed.
---

> The phone apps are in development. Notifications need a build and service configured for Apple or Google push.

## Turn notifications on

1. Sign in to your WaifuCave account on the environment that runs your bots or sessions. Keep that environment awake, online and running MOSS.
2. [Pair the phone app](/docs/phones/) with that environment. No phone sign-in is needed. Allow notifications when the phone asks.
3. In **Settings → Notifications**, turn on **Phone notifications** for that environment. Choose replies, agent finishes, questions and approvals, or routine results. In MOSS you can also turn off alerts for a particular bot. MOSS Code lists active and recent coding sessions so you can mute one there. If you don't want to answer approvals on the phone, turn off **Answer approvals on your phone**: they then wait for you in the desktop app.

A coding agent can also tell you something by itself while you are away, such as that a long task is done.

If you see **Notifications need a set-up step**, check the sign-in, the phone’s notification permission and the pairing. Open the phone app to reconnect. Builds without push configured can still pair and chat.

MOSS gets bot replies. MOSS Code gets coding sessions and agents. A reply you are watching in the app on a connected device stays quiet. Tap an alert to switch to the right environment and open the conversation or session. A force-stopped Android app needs to be opened again before messages can arrive.

## Who sees what

Your phone sends its push address over the encrypted pairing link and signs its registration for each environment. Each pairing has its own preview key. The environment encrypts the text, including the conversation or session to open, before sending it.

The WaifuCave service learns that a notification was sent, when and to which target. It sees the account, app, push address, count and encrypted data. Apple or Google handles delivery. Neither the service nor the delivery provider receives readable message text. Your phone decrypts it locally. Anyone who can see your lock screen may see the preview, depending on your system settings.

On iPhone, before the first unlock after a restart or if the key is unavailable, the alert may show only **MOSS** and an update count. Android discards an alert it cannot open.

## Stop alerts

Turn off **Phone notifications** to stop sending alerts from an environment. Removing the pairing deletes its preview key. An alert already on its way may still show the neutral count on iPhone. If the environment is offline, remove the phone there too when it is back online.
