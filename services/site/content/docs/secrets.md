---
title: Keys and passwords
description: Save a secret through a private entry card, let a bot use it by name and remove it when you’re done.
---

> **Not released yet.** This page describes the apps in development.

Use the private entry card in MOSS on macOS, Windows, Linux, iPhone or Android. **Never paste a key or password into a chat message.** A message goes to the model.

## Save a secret

1. Ask MOSS to request a secret. Give it a name and a purpose, such as *“Ask me privately for a key named weather for the forecast service.”*
2. Check the name and purpose on the card. Type the value into the private field and press **Save**. If the card says **Replace**, saving changes the value under that name.
3. Ask the bot to use the name, for example *“Use weather to check the forecast.”*

The card sends the value to the environment’s keychain or encrypted credential store. The value stays out of the conversation and the model never receives it from the card. On iPhone and Android, type it on the phone. The app sends it over the paired connection and keeps no copy on the phone.

## Where the secret goes

MOSS, your first bot, can use a saved name for a provider sign-in, a secret setting, a command or an HTTPS request. The command or destination service receives the value when it needs it. When a card asks first, check the command or address on it before you allow that use. Your [approval level](/docs/approvals/) decides whether one does. MOSS masks the saved value in the output it returns to the bot. Your other bots and coding agents can’t use saved names.

## List or remove secrets

Ask *“Which secrets have I saved?”* You get names, purposes and the last use on this environment. The bot cannot read the values back.

Ask *“Remove the saved secret named weather”* and review the card. Removing the saved name leaves credentials already set up separately with a service in place.
