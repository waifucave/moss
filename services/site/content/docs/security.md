---
title: Reporting a security problem
description: If you find a security problem in MOSS, report it privately through GitHub. This page says how, what to include and what happens next.
---

MOSS runs bots and agents with real access to your computer: your files, your commands, a browser, and a link to your other devices. Reports about any of that are welcome, and taken seriously.

## How to report

Please don't open a public issue, discussion or pull request for a security problem. Report it privately on GitHub instead: in the repository, open **Security**, then **Advisories**, then **Report a vulnerability**, or go straight to [the form](https://github.com/waifucave/moss/security/advisories/new).

It helps to include:

- your MOSS version, which `moss --version` prints, and your system and its version;
- which part is affected: the engine, the command line, an app, the link between your devices, a plugin;
- what someone could gain, and what access they would need to begin with;
- the steps that show it, or a proof of concept.

## What happens next

- You hear back within 5 days.
- Once the problem is reproduced, you get an assessment and a rough timeline for the fix.
- You are credited in the advisory and the release notes, unless you'd rather not be.
- Please give us reasonable time to ship a fix before you disclose it publicly. We'll tell you when the fix is out.

Fixes ship in a new release; only the latest release is supported, and the apps update themselves. The full policy is the repository's [SECURITY.md](https://github.com/waifucave/moss/blob/main/SECURITY.md).

## Known limits

**Linux: new repositories.** On macOS, a bot's command can't make a new repository or a file that runs later (a `.git`, `.husky`, `.envrc`, `.vscode`) anywhere it writes: the sandbox refuses the write. Linux's sandbox can't refuse a name that doesn't exist yet. It holds the ones that are there when the command starts, and when the command ends it moves aside anything it finds put in their place (the original isn't restored), but a command of a bot on your own computer can still make a new repository with hooks, which then run when you use git there. For a command from another of your computers, MOSS also checks the one folder it was given when the command ends, moves aside anything of that kind the command made, and tells the bot if the folder couldn't be fully checked. A proper fix needs to know who made each file, which Linux's sandbox can't tell today. It is planned after the first release.

**Windows: a running command can read a folder another session made after it started.** On Windows the sandbox for each command is drawn when the command starts, from the folders that exist then. So two folders can be read for the length of one command: (1) a coding session's command can read another coding session's outputs folder made after the command started; (2) a bot's command can read another session's folder of pictures and PDFs copied from another of your computers (`remote-reads/`) made after the command started. The next command can't read either. Bots are not affected by the first. No secret place (keys, credentials, browser data) is involved in either: they hold what that session produced or read. On macOS and Linux both are closed: a command is denied MOSS's home as a whole and is given only its own session's folders.

**A start-up place is held whether or not it exists, and MOSS makes nothing in your home to hold it.** Every run-later place (shell start files, tool and editor settings, the folders your tools are run from) is refused to a sandboxed command by name, present or not. On Linux the sandbox's supervisor makes every file, folder, link and rename itself and refuses a held name, and a rename or link of a staged tree onto a folder above one, while a plain `mkdir` of that folder still works; on a kernel without what that needs (`pidfd_getfd`) the older mode runs unchanged, with empty folders and files made first, and `moss-core doctor` says which mode is in force. On macOS the first folder missing above a held place is refused outright, so nothing below it can be made by `mkdir` or by renaming a tree into place; the one exception is that `~/.config`, `~/.local` and `~/.local/share` are made when they are missing, and every folder MOSS makes in a home is written to `made-in-home.jsonl` in the MOSS home. The consequence on a Mac: a tool whose own folder isn't there yet (`~/go`, `~/.cargo`, `~/.gradle`, `~/.m2`) can't make it from inside the sandbox; the command is refused and the bot asks to run that one command outside the sandbox, on a card. As a last check, a held name that exists after a command and didn't before it is moved to `<MOSS home>/quarantine/<time>/<its path under the home>` with a notice. A unix socket bound at a held name is the one creation the supervisor does not trap (`bind()` has no content to plant); no sandboxed command can make one anyway, because every fenced command, whoever runs it, has `socket(AF_UNIX)` refused by its seccomp filter, and the same check would move one aside. Two things behave differently in this mode, in plain words: on Linux you can now rename a folder like `~/.config` away or into place when nothing protected is inside it (before, it was frozen so a name above a protected one could not be swapped); and a dangling link's missing target no longer freezes the folder it would be in, because the target's own name is refused instead. On a Mac, when a command is refused because a folder above a protected place does not exist yet (for example `~/go` for `~/go/bin`), the command's output and the bot's access request both say so and give the one command that makes it: `mkdir -p ~/go`, run once in Terminal. A stated limit on a Mac: the missing-folder refusals are worked out once per command, so if you make a refused folder yourself while a command is running, the next missing level above a protected place is not refused until the next command; a command cannot make the refused folder itself. If the move to the quarantine fails (another disk), the name is renamed in place to `<name>.moss-quarantined-<time>`, which nothing runs, and the notice says where it went. If you made the name yourself during a command (an installer, a login), the notice says to move it back. What MOSS puts away is written to a record in its own folder: `moss-core doctor` lists each one (when, where it was, how big), `moss-core quarantine restore <id>` shows who made it and what the place is, asks you to type its name, and puts it back and `moss-core quarantine empty --days <n>` removes the ones older than the days you name. Both run only in your own terminal, take their paths from that record, and MOSS never empties anything on its own, on a timer or at a start.

**Linux: a folder too large to check.** Before a command runs, Linux's sandbox looks through the folders it may write for the files it must hold. When that look can't finish (a very deep or very large folder), the folder is read-only for that command rather than written unchecked, and the bot is told which folders weren't writable this time. A command can then fail to write where it usually could.

**Linux: a coding session's commands read MOSS's runtime folder as it was at the start.** A coding session's commands read the runtime's own folder in MOSS's home (its skills, plugins and settings) entry by entry, as it was when the session's sandbox was drawn, so a folder the runtime makes there during a session isn't readable by that session's commands until its next start (the file tools read it at once). This keeps every folder of MOSS's home on the way to the session's own places under the sandbox's read mask, so nothing a command makes there reaches the disk.

**Linux: Ubuntu and the sandbox for bots.** Ubuntu 24.04 and later restrict the user namespaces that bubblewrap, the sandbox MOSS runs a bot's commands in, needs (`kernel.apparmor_restrict_unprivileged_userns`). Without an AppArmor profile for bubblewrap, no bot's command can run there.

On Ubuntu 24.04, MOSS installs an AppArmor profile, /etc/apparmor.d/moss-bwrap, that lets bubblewrap (/usr/bin/bwrap) create the user namespaces MOSS's sandbox for bots needs, in the same restricted form Ubuntu itself ships from 25.04: bubblewrap may set up the namespace, and what runs inside it gets no capabilities. It changes how bubblewrap works for every program on this computer, and it is removed when the last MOSS package is removed.

What that means in practice:

- The profile is Ubuntu's own `bwrap-userns-restrict`, under MOSS's names. Everything bubblewrap starts is moved into a second profile that allows files, network and user namespaces but denies capabilities, however deep.
- MOSS installs it only where the restriction is on (that setting reads 1) and no other profile for bubblewrap exists, and removes it when either stops being true. From Ubuntu 25.04 Ubuntu ships its own: a release upgrade that brings it makes MOSS's packages remove theirs, so two never apply to one program (that would leave bubblewrap with no profile at all, and broken for every program). During an upgrade to Ubuntu 25.04 or later, sandboxed apps may fail until the upgrade finishes.
- MOSS checks the setting when a package is installed, upgraded or removed (dpkg runs the check again whenever a profile file appears or goes). If an administrator sets it to 0 by hand, MOSS's profile stays loaded (the sandbox keeps working) until the next such check removes it.
- A program inside the sandbox can still create a user namespace of its own, but can't use capabilities in it. A second bubblewrap is refused there, and so is anything else that builds a sandbox of its own from a user namespace: a browser started inside a bot's command needs `--no-sandbox` under this restriction, as on Ubuntu 25.04 and later. MOSS does not loosen the profile for it. (In MOSS's own checks a second bubblewrap was refused; no browser was run to completion.)
- The deb and the rpm install it. The AppImage has no install step and can't: on Ubuntu 24.04 and later, a bot's commands are refused until you add the profile yourself, or install the .deb.

To add it by hand (for the AppImage), save the text below as `moss-bwrap`. It does what the package's does: it lets bubblewrap make a user namespace and moves everything bubblewrap starts into a profile with no capabilities. Then run `sudo install -m 0644 moss-bwrap /etc/apparmor.d/moss-bwrap && sudo apparmor_parser -r /etc/apparmor.d/moss-bwrap`. To undo it, run `sudo apparmor_parser -R /etc/apparmor.d/moss-bwrap && sudo rm /etc/apparmor.d/moss-bwrap`. Restart MOSS afterwards, since it remembers a failed check.

```
# MOSS: lets the bubblewrap (/usr/bin/bwrap) MOSS's sandbox for bots runs make its user namespace where Ubuntu restricts them, in
# the restricted form Ubuntu ships itself from 25.04 (its bwrap-userns-restrict, apparmor 5.0.2, rewritten for abi 4.0 and under our
# names): bwrap may set the namespace up; what it starts is stacked into moss-unpriv-bwrap, which has no capabilities.
# Written by the moss and moss-code packages (after-install.sh) only where the restriction is on and no other profile for bwrap
# exists, removed with the last package; the packages remove it too when another profile for bwrap appears or the restriction is off. To remove it by hand: sudo apparmor_parser -R /etc/apparmor.d/moss-bwrap && sudo rm /etc/apparmor.d/moss-bwrap
abi <abi/4.0>,

include <tunables/global>

profile moss-bwrap /usr/bin/bwrap flags=(attach_disconnected,mediate_deleted) {
  allow capability,
  # not allow all, to allow for pix stack on systems that don't support rule priority.
  # 'm' everywhere, so children work under profile stacking.
  allow file rwlkm /{**,},
  allow network,
  allow unix,
  allow ptrace,
  allow signal,
  allow mqueue,
  allow io_uring,
  allow userns,
  allow mount,
  allow umount,
  allow pivot_root,
  allow dbus,

  # Everything bwrap starts is stacked against bwrap and moss-unpriv-bwrap (stacked, because of bwrap's no-new-privs).
  allow pix /** -> &moss-bwrap//&moss-unpriv-bwrap,

  # Site-specific additions and overrides. See local/README for details.
  include if exists <local/moss-bwrap>
}

# The profile that strips capabilities within the user namespace.
profile moss-unpriv-bwrap flags=(attach_disconnected,mediate_deleted) {
  allow file rwlkm /{**,},
  allow network,
  allow unix,
  allow ptrace,
  allow signal,
  allow mqueue,
  allow io_uring,
  allow userns,
  allow mount,
  allow umount,
  allow pivot_root,
  allow dbus,

  # What a stacked child starts stays under this profile: no capabilities, however deep.
  allow pix /** -> &moss-unpriv-bwrap,

  audit deny capability,

  include if exists <local/moss-unpriv-bwrap>
}
```

**Held files that are links.** Where a held file such as `~/.zshrc` or `.envrc` is a link (a home whose dotfiles are managed with stow, say), MOSS also holds what it points to: every link on the way and the file at the end, even one that doesn't exist yet, wherever they lie in a folder the bot writes. A link that points at a whole folder the bot works in is held by its own name only, so that folder stays writable. Not looked up: a held name inside a folder (`~/.config/git`), and links deeper than the top of a folder the bot writes. On Windows, junctions used this way are untested.
