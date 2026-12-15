# homebrew-moss

The Homebrew tap for [MOSS](https://github.com/waifucave/moss): two casks, `moss` (the app for bots) and `moss-code` (MOSS Code, the coding agent; it also puts the `moss` command on your PATH).

Casks are added here with each MOSS release. If the commands below say the cask is unknown, the first release is not out yet.

Needs macOS 26 or later on Apple silicon.

```sh
brew install --cask waifucave/moss/moss
brew install --cask waifucave/moss/moss-code
```

Uninstall: `brew uninstall --cask moss` (or `moss-code`).
Remove its caches, preferences and logs too: `brew uninstall --zap --cask moss` (your bots and keys in `~/.moss` stay).

The apps, the source and the issue tracker live in [waifucave/moss](https://github.com/waifucave/moss).
