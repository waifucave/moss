# mac-socket-volume (a spike, CI only)

Question: can MOSS's engine put a bot's Unix-socket folder on a volume of its own on macOS, with no prompt and no root, so a rename or a hard link cannot
carry someone else's socket (or the folder holding it) into it, and `mv`'s fallback copy makes a dead node?

`spike.sh` runs on the `macos-15` and `macos-26` runners (`.github/workflows/mac-socket-volume-spike.yml`, a push to `lane/sf-mac-socket-volume-spike`)
and prints one `SPIKE <key> <value>` line per fact. Dummy data only; it is never run on a person's Mac (it attaches disk images).

- `sock.py`: a Unix stream socket server and client (a few KB through it).
- `info.py`: what `hdiutil info -plist` says about each attached image and the detach rule built on it.
- `seatbelt.ts`: MOSS's own Seatbelt profile for a bot's command, rendered by the product's builder, with chosen folders as write roots.
