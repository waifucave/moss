---
title: Delete your account
description: How to delete a WaifuCave account made with MOSS or MOSS Code, what is deleted and what stays.
---

MOSS and MOSS Code work without an account, and the phone apps have none. This page is for you if you signed in to a WaifuCave account on an environment, a computer MOSS runs on.

## Delete it

1. On an environment that is signed in, open MOSS and go to **Settings**.
2. Under your account, choose **Delete account** and answer the card.

Or type `moss account delete` in a terminal there. It says what goes and asks you to type DELETE.

## What is deleted

- your sign-in, with your email address;
- the list of your devices, with their names and public keys and a mark of the sign-in each one used;
- your phones' push addresses;
- your environments' webhook keys, and webhook calls still waiting for them;
- what MOSS Cloud counted for you.

The device list goes at once. The rest follows by itself, and is tried again until it is done. It can't be undone.

## What stays

- One date: when the account with that number was deleted, so that nothing can be written to it again.
- Everything on your own devices: your conversations, bots, memory, settings and files, and your providers' keys. Delete them there, with **Erase everything** in Settings.

Your other devices sign out the next time they reach WaifuCave.

## Without an environment

If you no longer have an environment that is signed in, ask us to delete the account.

{{contact}}
