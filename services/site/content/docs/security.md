---
title: Reporting a security problem
description: If you find a security problem in MOSS, report it privately through GitHub. This page says how, what to include and what happens next.
---

MOSS runs bots and agents with real access to your environment: your files, your commands, a browser, and a link to your other devices. Reports about any of that are welcome, and taken seriously.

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

**Linux: new repositories.** On macOS, a bot's command can't make a file that runs later (a `.husky`, `.envrc`, `.vscode`) anywhere it writes: the sandbox refuses the write. Linux's sandbox can't refuse a name that doesn't exist yet. It holds the ones that are there when the command starts, and when the command ends it moves aside anything it finds put in their place (the original isn't restored), but a command of a bot on your own computer can still make a file of that kind. A repository a command makes itself is the command's own: git works with no card, and what is in it runs when you use git there; the `hooks` and `config` of a repository that was already there are held below fully automatic. For a command from another of your environments, MOSS also checks the one folder it was given when the command ends, moves aside anything of that kind the command made, and tells the bot if the folder couldn't be fully checked. A proper fix needs to know who made each file, which Linux's sandbox can't tell today. It is planned after the first release.

**Windows: a running command can read a folder another session made after it started.** On Windows the sandbox for each command is drawn when the command starts, from the folders that exist then. So two folders can be read for the length of one command: (1) a coding session's command can read another coding session's outputs folder made after the command started; (2) a bot's command can read another session's folder of pictures and PDFs copied from another of your environments (`remote-reads/`) made after the command started. The next command can't read either. Bots are not affected by the first. No secret place (keys, credentials, browser data) is involved in either: they hold what that session produced or read. On macOS and Linux both are closed: a command is denied MOSS's home as a whole and is given only its own session's folders.

**Windows: folders made in your home while MOSS runs.** What now works: a folder you make at the top of your home while MOSS is running (a new folder or a cloned repository), and a tool's first package store or home (Cargo's, Maven's, Gradle's, NuGet's, Go's, pip's, rustup's, .NET's and the like), can be read by the next sandboxed command, with no restart. MOSS checks those few places when a command starts and asks the sandbox to grant what is new, the same way it granted what was there at the start. Before it does, every command already running is kept from the protected places inside the new folder, so a command that was running when it appeared reads it but not what MOSS holds there. A protected place inside it (`.cargo\credentials.toml`) stays unreadable, a link or a cloud placeholder is never followed, and a folder another account made (not you, an administrator or the system) is left unreadable. The first command after a very large new folder appears can wait while Windows marks everything in it, once. What still waits for a restart: a folder made anywhere else in your home that the sandbox grants child by child (inside an app's folder under `AppData\Local`, for example), a folder that was deleted and made again under the same name, and one the sandbox couldn't grant after three tries (the command says so). If you run a second MOSS home on the same Windows account, a new folder waits while the other one is running a command (its commands can't be kept from the protected places inside it), and becomes readable once that command ends.

**A start-up place is held whether or not it exists, and MOSS makes nothing in your home to hold it.** Every run-later place (shell start files, tool and editor settings, the folders your tools are run from) is refused to a sandboxed command by name, present or not. On Linux the sandbox's supervisor makes every file, folder, link and rename itself and refuses a held name, and a rename or link of a staged tree onto a folder above one, while a plain `mkdir` of that folder still works; on a kernel without what that needs (`pidfd_getfd`) the older mode runs unchanged, with empty folders and files made first, and `moss-core doctor` says which mode is in force. On macOS the first folder missing above a held place is refused outright, so nothing below it can be made by `mkdir` or by renaming a tree into place; the one exception is that `~/.config`, `~/.local` and `~/.local/share` are made when they are missing, and every folder MOSS makes in a home is written to `made-in-home.jsonl` in the MOSS home. The consequence on a Mac: a tool whose own folder isn't there yet (`~/go`, `~/.cargo`, `~/.gradle`, `~/.m2`) can't make it from inside the sandbox; the command is refused and the bot asks to run that one command outside the sandbox, on a card. As a last check, a held name that exists after a command and didn't before it is moved to `<MOSS home>/quarantine/<time>/<its path under the home>` with a notice. A unix socket bound at a held name is the one creation the supervisor does not trap (`bind()` has no content to plant); no sandboxed command can make one anyway, because every fenced command, whoever runs it, has `socket(AF_UNIX)` refused by its seccomp filter, and the same check would move one aside. Two things behave differently in this mode, in plain words: on Linux you can now rename a folder like `~/.config` away or into place when nothing protected is inside it (before, it was frozen so a name above a protected one could not be swapped); and a dangling link's missing target no longer freezes the folder it would be in, because the target's own name is refused instead. On a Mac, when a command is refused because a folder above a protected place does not exist yet (for example `~/go` for `~/go/bin`), the command's output and the bot's access request both say so and give the one command that makes it: `mkdir -p ~/go`, run once in Terminal. The same holds for the folders above a tool's settings or start file: on a Mac where dotnet has never run, a bot's first `dotnet restore` is refused until you run `mkdir -p ~/.nuget ~/.local/share/NuGet` once (or the bot runs that command outside the sandbox, on a card), and a version manager (`~/.nvm`, `~/.sdkman`, `~/.asdf`, `~/.rvm`, a conda install) can't be installed from inside the sandbox. A stated limit on a Mac: the missing-folder refusals are worked out once per command, so if you make a refused folder yourself while a command is running, the next missing level above a protected place is not refused until the next command; a command cannot make the refused folder itself. If the move to the quarantine fails (another disk), the name is renamed in place to `<name>.moss-quarantined-<time>`, which nothing runs, and the notice says where it went. If you made the name yourself during a command (an installer, a login), the notice says to move it back. What MOSS puts away is written to a record in its own folder: `moss-core doctor` lists each one (when, where it was, how big), `moss-core quarantine restore <id>` shows who made it and what the place is, asks you to type its name, and puts it back and `moss-core quarantine empty --days <n>` removes the ones older than the days you name. Both run only in your own terminal, take their paths from that record, and MOSS never empties anything on its own, on a timer or at a start.

**At "Ask before risky actions, edits allowed", file changes stop where the shell's folders stop.** A change to a file by a bot, or by a coding agent working for a bot, whether through MOSS's own file tools, the runtime's file tools in a coding session, or the folder tree's copy and move, goes through with no card only inside the folders that bot's shell may write with no card (the ordinary folders of your home, its own folders and temp). A change anywhere else comes to you on a card, and so does a file change another environment asks of this one. A folder a bot is granted with RequestAccess counts at once, for its shell and its file tools alike. A working folder you add to a running coding session counts from that session's next start; until then its edits there ask on a card. The exceptions are the tools MOSS does not judge as file changes: a plugin's tools run under the plugin's own fence, and a third-party MCP server's tools run with your rights, as the connector's card said when you added it.

**Windows: a tool's credential files where you moved the tool's folders.** When you moved a package manager's folders (a Gradle, Cargo or npm home, an npm or pip config file), the credential files beside them (`gradle.properties`, `credentials`, `credentials.toml`, `etc\npmrc`, the config your variable names) are held back from every sandboxed command by name, as the default places are. The limit: a credential file outside your home that you can't change the permissions of (an administrator's npm prefix such as `C:\npm\prefix\etc\npmrc`) can't carry MOSS's deny, so commands still run and can read it wherever Windows' own permissions let them; MOSS tells you once, by file, in its notices, and holding it back takes your own control of the file or a copy of it in your home. Every folder outside MOSS's home and the temp folder that a session is given, in your home or not (`D:\dev`), is recorded and taken back when the session ends, the engine stops, the level drops or MOSS next starts.

**The folders your shells run programs from.** A change by MOSS's own file tools (Write, Edit, and the like) to one of your PATH folders, or to a file directly in one, or to anything in a tool's own folder (rustup's, a JDK's, an SDK's), asks you every time, at every level, fully automatic included, and the card can't be answered "always". In a run you didn't start yourself (a routine, a bot's own turn, a subagent's or a task notification's request, another environment's call) nobody can answer it, so the change is refused. A bot's or coding session's commands can't write there at all. A download a bot or session saves with computer use is refused there. On macOS and Linux MOSS asks your login shell for these folders when it starts, and every ten minutes it looks (without running anything) at whether your shell's start files or the system's have changed: only then does it ask your shell again, so a folder or tool home you add to your profile is covered within ten minutes, without a restart, and nothing else makes it run your profile. Your shell sees `MOSS_ENV_PROBE=1` and can skip what it does only for you; if it fails or is slow, the last answer stands, and a folder once held stays held until MOSS restarts. Not covered: the coding agents MOSS Code runs besides its own. Each starts only after you OK it, as one that may act without asking, and nothing of MOSS's stands between its own file tools and these folders: Claude Code and Codex, because the rules MOSS writes into their settings (these folders included) apply only once their sandbox passes MOSS's checks, which neither has yet, so each loads your own approval settings; Gemini, which loads your own approval settings, and at read-only runs in its plan or default mode; OpenCode, which loads your own approval settings and has no read-only mode, so it doesn't start at read-only; and Cursor, whose own sandbox didn't hold in MOSS's checks, and any agent a plugin adds. Not covered either: an MCP server's or plugin's tool that writes files itself (it runs with your rights, and a tool you set to "Always allow" in Settings isn't asked about), and settings files inside a repository (a repository's `nuget.config`, `.cargo/config.toml`), which a build reads as they are. On macOS and Linux, a bot's commands at fully automatic can change the toolchains and packages you installed in your home (`~/.nvm/versions`, `~/.sdkman/candidates`, `~/.cargo/registry` and the like), so that what you run from them later is what the bot left; the files your shell loads from those managers at start (`~/.nvm/nvm.sh`, `sdkman-init.sh`, `asdf.sh`, `rvm`, `conda.sh`) are held, and a bot can't change them. A command that can write a folder can change how everything under it builds: a `Directory.Build.props`, a `nuget.config`, a `.cargo/config.toml` or a `.yarnrc.yml` it leaves in a parent folder applies to every folder below it.

**Credentials inside a tool's settings.** MOSS keeps bots and agents from reading the files where tools keep passwords and tokens (among them Maven's `settings.xml` and `settings-security.xml`, Gradle's `gradle.properties`, pip's configuration, Composer's and RubyGems' credentials, Docker's and kubectl's configuration, Terraform's, the GitHub CLI's, gcloud's and Azure's sign-ins). On macOS and Linux, NuGet's user configuration is kept from them only when it holds a password, an API key or a feed address with a user and password in it, because the .NET SDK writes one with none in it on every computer. Cargo's `~/.cargo/config.toml` stays readable (cargo needs it; a registry token in it is cargo's old, deprecated form). On macOS and Linux a sandboxed Maven or Gradle build stops when your `settings.xml` or `gradle.properties` exists, because it can't read it; a fix that gives builds their own settings is planned.

**Builds in the sandbox on Windows.** A bot's or coding session's commands on Windows build from the packages you already have: Go's module cache, Cargo's registry, NuGet's package folder, Maven's repository, Gradle's caches and pip's user site, each read-only (a build's own downloads go to the command's own folders). They have no network to fetch packages, so a build that needs one you don't have fails inside the sandbox; the bot asks to run that one build outside the sandbox, on a card.

**Linux: a folder too large to check.** Before a command runs, Linux's sandbox looks through the folders it may write for the files it must hold. When that look can't finish (a very deep or very large folder), the folder is read-only for that command rather than written unchecked, and the bot is told which folders weren't writable this time. A command can then fail to write where it usually could.

**Linux: a coding session's commands read MOSS's runtime folder as it was at the start.** A coding session's commands read the runtime's own folder in MOSS's home (its skills, plugins and settings) entry by entry, as it was when the session's sandbox was drawn, so a folder the runtime makes there during a session isn't readable by that session's commands until its next start (the file tools read it at once). This keeps every folder of MOSS's home on the way to the session's own places under the sandbox's read mask, so nothing a command makes there reaches the disk.

**Linux: a bubblewrap without its 2024 security update.** A bubblewrap without the 2024 security update (CVE-2024-42472's `--bind-fd`, which distributions also added to their older versions) can't give a command a folder safely by its handle, so a coding session started in your home folder can't use its own folders inside MOSS's folder from its shell there (its file tools still can). The session's model and you are told when this happens. Updating bubblewrap, or starting the session in a folder inside your home, avoids it.

**Linux: Ubuntu and the sandbox for bots.** Ubuntu 24.04 and later restrict the user namespaces that bubblewrap, the sandbox MOSS runs a bot's commands in, needs (`kernel.apparmor_restrict_unprivileged_userns`). Without an AppArmor profile for bubblewrap, no bot's command can run there.

On Ubuntu 24.04, MOSS installs an AppArmor profile, /etc/apparmor.d/moss-bwrap, that lets bubblewrap (/usr/bin/bwrap) create the user namespaces MOSS's sandbox for bots needs, in the same restricted form Ubuntu itself ships from 25.04: bubblewrap may set up the namespace, and what runs inside it gets no capabilities. It changes how bubblewrap works for every program on this computer, and it is removed when the last MOSS package is removed.

What that means in practice:

- The profile is Ubuntu's own `bwrap-userns-restrict`, under MOSS's names. Everything bubblewrap starts is moved into a second profile that allows files, network and user namespaces but denies capabilities, however deep.
- MOSS installs it only where the restriction is on (that setting reads 1) and no other profile for bubblewrap exists, and removes it when either stops being true. From Ubuntu 25.04 Ubuntu ships its own: a release upgrade that brings it makes MOSS's packages remove theirs, so two never apply to one program (that would leave bubblewrap with no profile at all, and broken for every program). During an upgrade to Ubuntu 25.04 or later, sandboxed apps may fail until the upgrade finishes.
- MOSS checks the setting when a package is installed, upgraded or removed (dpkg runs the check again whenever a profile file appears or goes). If an administrator sets it to 0 by hand, MOSS's profile stays loaded (the sandbox keeps working) until the next such check removes it.
- A program inside the sandbox can still create a user namespace of its own, but can't use capabilities in it. A second bubblewrap is refused there, and so is anything else that builds a sandbox of its own from a user namespace: a browser started inside a bot's command needs `--no-sandbox` under this restriction, as on Ubuntu 25.04 and later. MOSS does not loosen the profile for it. (In MOSS's own checks a second bubblewrap was refused; no browser was run to completion.)
- The deb and the rpm install it. The AppImage has no install step and can't: on Ubuntu 24.04 and later, a bot's commands are refused until you add the profile yourself, or install the .deb.
- The browser MOSS gives a bot where no app window is open (the headless one it downloads into its home) keeps Chromium's own sandbox, except on an AppImage on Ubuntu 24.04 and later: with the restriction on and no MOSS profile installed, nothing lets that browser make a user namespace, so it runs without Chromium's own sandbox there (MOSS writes one line to its log saying so). The .deb and .rpm install the profile, and the browser keeps its sandbox.

To add it by hand (for the AppImage), save the text below as `moss-bwrap`. It does what the package's does: it lets bubblewrap make a user namespace and moves everything bubblewrap starts into a profile with no capabilities. Then run `sudo install -m 0644 moss-bwrap /etc/apparmor.d/moss-bwrap && sudo apparmor_parser -r /etc/apparmor.d/moss-bwrap`. To undo it, run `sudo apparmor_parser -R /etc/apparmor.d/moss-bwrap && sudo rm /etc/apparmor.d/moss-bwrap`. No restart is needed: MOSS checks again within half a minute.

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

**Windows: programs started through COM.** A sandboxed command used to be able to ask Windows' COM service to start a program for it (`MMC20.Application` is one), and that program ran outside the command's sandbox and outlived the command. `moss-core sandbox setup` now adds one entry to the machine's COM launch restrictions that denies the sandbox accounts, and MOSS checks at every start that it is still there (a Windows update or a group policy can remove it) and refuses sandboxed commands until it is back. `sandbox remove` takes out that entry and nothing else. Setup stops, with the reason and no COM value written, when the machine has no value of its own for it or when a group policy sets one: MOSS never writes a policy value. What a bot loses: starting another program through COM. We measured this with `MMC20.Application`, which a sandboxed command could start before and cannot now; any other COM class that runs as its own program is refused the same way, which includes Office automation (Excel, Word or Outlook driven from PowerShell or a script) where Office is installed, though we could not test that on our test machines. Scheduled tasks, Internet Explorer's COM class and WMI queries were already refused to sandboxed commands and still are. COM inside the program itself (`Scripting.FileSystemObject`, `WScript.Shell`) and ordinary PowerShell, jobs and Git Bash keep working, and a refused attempt comes back as an error within seconds. MOSS also ends any program of a sandbox account that is still running after its command, before the account is given to anyone else. One door is still shared: a program that is not in the command's job has no limits on the clipboard or the desktop, which is why the job's limits are never the only guard.
