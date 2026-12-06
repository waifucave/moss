# A bot's socket disk on a Mac

On a Mac a bot's shell commands can make and use their own Unix sockets (a browser's, tmux's, a build tool's helper) with no card: MOSS keeps a small private disk image for each bot and attaches it when the bot's conversation opens, and a command's sockets live on it.

What the person sees:

- **Where:** the images are files in `<MOSS home>/socket-disks/` (`~/.moss/socket-disks/`), one per bot, and each is mounted (hidden from Finder) under `<MOSS home>/sockets/<bot>/` while MOSS runs.
- **How big:** 32 MB of address space each, sparse, so a bot that makes a few sockets takes well under 10 MB on disk.
- **When they go away:** a bot's image is deleted when the bot is deleted, every image is deleted when MOSS is erased or uninstalled, and all of them are detached when MOSS stops (the images stay for the next start).
- **If a disk cannot be made or attached** (no space, a slow or failing `hdiutil`, more than 32 bots), the bot's commands run exactly as they do with the feature off, and a socket-needing command uses the approval card as before; one line is written to the log.
- **Off switch:** `MOSS_SOCKET_DISK=0` in the engine's environment turns it off (`1` is the default).
