# homebrew-moss

The Homebrew tap for [MOSS](https://github.com/waifucave/moss): two casks, `moss` (the app for bots) and `moss-code` (MOSS Code, the coding agent; it also puts the `moss` command on your PATH).

The casks arrive with MOSS's first release. Until then this repository holds only this page.

Needs macOS 26 or later on Apple silicon. Once the casks are here:

```sh
brew install --cask waifucave/moss/moss
brew install --cask waifucave/moss/moss-code
```

Uninstall: `brew uninstall --cask moss` (or `moss-code`).
Remove its caches, preferences and logs too: `brew uninstall --zap --cask moss` (your bots and keys in `~/.moss` stay).

The apps, the source and the issue tracker live in [waifucave/moss](https://github.com/waifucave/moss).
